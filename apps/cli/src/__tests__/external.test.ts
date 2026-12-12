import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  addDaysYmd,
  buildDevicePayload,
  createBaselineHlc,
  createEmptyState,
  createEmptySyncMeta,
  createTag,
  createTask,
  createVaultManifest,
  CURRENT_SCHEMA_VERSION,
  ensureSyncMetadata,
  exportSnapshot,
  formatLocalYmd,
  sealDeviceEnvelope,
  softDeleteTask,
  TASK_FIELD_GROUPS,
  toggleTaskDone,
  type AppState,
  type CryptoPort,
  type SymmetricKeyHandle,
} from '../../../../packages/core/src/index';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const CLI_BUNDLE = resolve(ROOT, 'apps/cli/dist/cli.mjs');
const MCP_BUNDLE = resolve(ROOT, 'apps/mcp/dist/mcp.mjs');

const tempDirs: string[] = [];
const activeProcesses = new Set<ChildProcessWithoutNullStreams>();
const closeables: Array<() => Promise<void>> = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'siutracker-m4-test-'));
  tempDirs.push(dir);
  return dir;
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const { promise, resolve: done } = Promise.withResolvers<void>();
  child.once('exit', () => done());
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    done();
  }, 2000);
  await promise;
  clearTimeout(timer);
}

afterEach(async () => {
  while (closeables.length > 0) {
    const fn = closeables.pop()!;
    await fn().catch(() => undefined);
  }
  for (const child of [...activeProcesses]) {
    await stopChild(child);
    activeProcesses.delete(child);
  }
});

afterAll(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function runNodeCli(
  args: string[],
  stdinText?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const { promise, resolve: done, reject } = Promise.withResolvers<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>();
  const child = spawn(process.execPath, [CLI_BUNDLE, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  activeProcesses.add(child);
  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  child.stdout.on('data', (c: Buffer) => outChunks.push(c));
  child.stderr.on('data', (c: Buffer) => errChunks.push(c));
  child.on('error', (err) => {
    activeProcesses.delete(child);
    reject(err);
  });
  child.on('close', (code) => {
    activeProcesses.delete(child);
    done({
      code,
      stdout: Buffer.concat(outChunks).toString('utf8'),
      stderr: Buffer.concat(errChunks).toString('utf8'),
    });
  });
  if (stdinText !== undefined) {
    child.stdin.write(stdinText, 'utf8');
  }
  child.stdin.end();
  return promise;
}

function buildSampleBackup(): { state: AppState; json: string; todayYmd: string } {
  const todayYmd = formatLocalYmd(new Date());
  const yesterday = addDaysYmd(todayYmd, -1);
  const tomorrow = addDaysYmd(todayYmd, 1);
  const nowIso = '2026-12-10T10:00:00.000Z';

  let state = createEmptyState();
  state = createTag(state, '工作', '#2a6558', nowIso, () => 'tag-work').state;
  state = createTask(state, { title: '发布准备', status: 'active', isList: true, tagIds: ['tag-work'] }, nowIso, todayYmd, () => 't-root').state;
  state = createTask(
    state,
    { title: '写更新说明', parentId: 't-root', status: 'active' },
    nowIso,
    todayYmd,
    () => 't-child',
  ).state;
  state = createTask(state, { title: '整理反馈邮件', status: 'inbox' }, nowIso, todayYmd, () => 't-inbox').state;
  state = createTask(
    state,
    { title: '修复关键崩溃', status: 'active', priority: 'urgent', isFocused: true },
    nowIso,
    todayYmd,
    () => 't-urgent',
  ).state;
  state = createTask(
    state,
    { title: '补交报销单', status: 'active', dueAt: yesterday },
    nowIso,
    todayYmd,
    () => 't-overdue',
  ).state;
  state = createTask(
    state,
    { title: '明早评审', status: 'active', scheduledAt: tomorrow },
    nowIso,
    todayYmd,
    () => 't-upcoming',
  ).state;
  const doneTask = createTask(state, { title: '已完成归档', status: 'active' }, nowIso, todayYmd, () => 't-done').state;
  state = toggleTaskDone(doneTask, 't-done', nowIso, todayYmd).state;
  const delTask = createTask(
    state,
    { title: '废弃机密草稿', status: 'active', note: 'TOP_SECRET_DELETED' },
    nowIso,
    todayYmd,
    () => 't-deleted',
  ).state;
  state = softDeleteTask(delTask, 't-deleted', nowIso);

  return { state, json: exportSnapshot(state, nowIso), todayYmd };
}

async function spawnServe(args: string[]): Promise<{
  child: ChildProcessWithoutNullStreams;
  startup: { ok: boolean; url: string; mode: string; tokenGenerated: boolean; token?: string };
}> {
  const child = spawn(process.execPath, [CLI_BUNDLE, 'serve', ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  activeProcesses.add(child);
  child.stdin.end();

  const { promise, resolve: done, reject } = Promise.withResolvers<{
    ok: boolean;
    url: string;
    mode: string;
    tokenGenerated: boolean;
    token?: string;
  }>();
  let buf = '';
  let errBuf = '';
  const onStdout = (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const nl = buf.indexOf('\n');
    if (nl !== -1) {
      const firstLine = buf.slice(0, nl).trim();
      child.stdout.off('data', onStdout);
      try {
        done(JSON.parse(firstLine));
      } catch (err) {
        reject(err);
      }
    }
  };
  child.stdout.on('data', onStdout);
  child.stderr.on('data', (chunk: Buffer) => {
    errBuf += chunk.toString('utf8');
  });
  child.once('exit', (code) => {
    activeProcesses.delete(child);
    if (!buf.includes('\n')) {
      reject(new Error(`serve exited early (${code}): ${errBuf}`));
    }
  });

  const startup = await promise;
  return { child, startup };
}

class McpClient {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly framing: 'ndjson' | 'content-length';
  private rawBuffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private readonly queue: unknown[] = [];
  private readonly waiters: Array<(msg: unknown) => void> = [];
  private stderrText = '';

  constructor(args: string[], framing: 'ndjson' | 'content-length') {
    this.framing = framing;
    this.child = spawn(process.execPath, [MCP_BUNDLE, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    activeProcesses.add(this.child);
    this.child.stderr.on('data', (c: Buffer) => {
      this.stderrText += c.toString('utf8');
    });
    this.child.stdout.on('data', (c: Buffer) => {
      this.rawBuffer = Buffer.concat([this.rawBuffer, c]);
      this.drain();
    });
    this.child.once('exit', () => {
      activeProcesses.delete(this.child);
    });
  }

  private pushMessage(msg: unknown): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(msg);
    else this.queue.push(msg);
  }

  private drain(): void {
    if (this.framing === 'content-length') {
      while (this.rawBuffer.length > 0) {
        const sep = this.rawBuffer.indexOf('\r\n\r\n');
        if (sep === -1) break;
        const header = this.rawBuffer.subarray(0, sep).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) break;
        const len = Number.parseInt(m[1]!, 10);
        const start = sep + 4;
        if (this.rawBuffer.length < start + len) break;
        const body = this.rawBuffer.subarray(start, start + len).toString('utf8');
        this.rawBuffer = this.rawBuffer.subarray(start + len);
        this.pushMessage(JSON.parse(body));
      }
      return;
    }

    while (true) {
      const nl = this.rawBuffer.indexOf(0x0a);
      if (nl === -1) break;
      const line = this.rawBuffer.subarray(0, nl).toString('utf8').trim();
      this.rawBuffer = this.rawBuffer.subarray(nl + 1);
      if (!line) continue;
      this.pushMessage(JSON.parse(line));
    }
  }

  send(payload: unknown): void {
    const json = JSON.stringify(payload);
    if (this.framing === 'content-length') {
      const len = Buffer.byteLength(json, 'utf8');
      this.child.stdin.write(`Content-Length: ${len}\r\n\r\n${json}`, 'utf8');
    } else {
      this.child.stdin.write(`${json}\n`, 'utf8');
    }
  }

  sendRaw(raw: string): void {
    this.child.stdin.write(raw, 'utf8');
  }

  nextMessage(timeoutMs = 5000): Promise<unknown> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    const { promise, resolve: done, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      const idx = this.waiters.indexOf(onMsg);
      if (idx !== -1) this.waiters.splice(idx, 1);
      reject(new Error(`Timed out waiting for MCP message. stderr=${this.stderrText}`));
    }, timeoutMs);
    const onMsg = (msg: unknown) => {
      clearTimeout(timer);
      done(msg);
    };
    this.waiters.push(onMsg);
    return promise;
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    await stopChild(this.child);
  }
}

type NodeCryptoKey = webcrypto.CryptoKey;

const testCryptoPort: CryptoPort = {
  randomBytes(length: number): Uint8Array {
    const buf = new Uint8Array(length);
    webcrypto.getRandomValues(buf);
    return buf;
  },
  async sha256Hex(data: Uint8Array): Promise<string> {
    const digest = await webcrypto.subtle.digest('SHA-256', new Uint8Array(data));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  },
  async deriveAesGcmKey(passphrase: Uint8Array, salt: Uint8Array, iterations: number): Promise<SymmetricKeyHandle> {
    const base = await webcrypto.subtle.importKey('raw', new Uint8Array(passphrase), 'PBKDF2', false, ['deriveKey']);
    const derived = await webcrypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: new Uint8Array(salt), iterations, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );
    return derived as unknown as SymmetricKeyHandle;
  },
  async exportKeyRaw(key: SymmetricKeyHandle): Promise<Uint8Array> {
    const raw = await webcrypto.subtle.exportKey('raw', key as unknown as NodeCryptoKey);
    return new Uint8Array(raw);
  },
  async importKeyRaw(raw: Uint8Array): Promise<SymmetricKeyHandle> {
    const imported = await webcrypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, true, [
      'encrypt',
      'decrypt',
    ]);
    return imported as unknown as SymmetricKeyHandle;
  },
  async encryptAesGcm(key, iv, plaintext, aad): Promise<Uint8Array> {
    const out = await webcrypto.subtle.encrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
      key as unknown as NodeCryptoKey,
      new Uint8Array(plaintext),
    );
    return new Uint8Array(out);
  },
  async decryptAesGcm(key, iv, ciphertext, aad): Promise<Uint8Array | null> {
    try {
      const out = await webcrypto.subtle.decrypt(
        { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
        key as unknown as NodeCryptoKey,
        new Uint8Array(ciphertext),
      );
      return new Uint8Array(out);
    } catch {
      return null;
    }
  },
};

function readNodeRequestBody(req: IncomingMessage): Promise<string> {
  const { promise, resolve: done } = Promise.withResolvers<string>();
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
  return promise;
}

async function startMockWebDavServer(options: { expectedAuth?: string } = {}) {
  const dirs = new Set<string>(['/vault', '/vault/devices']);
  const files = new Map<string, { body: string; etag: string; modified: string }>();
  const requests: Array<{ method: string; path: string }> = [];
  let nextEtag = 1;

  const normPath = (rawUrl: string): string => {
    const clean = (rawUrl.split(/[?#]/, 1)[0] ?? '/').replace(/\/+$/, '');
    return decodeURIComponent(clean) || '/';
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const method = (req.method ?? 'GET').toUpperCase();
      const path = normPath(req.url ?? '/');
      requests.push({ method, path });
      const bodyText = await readNodeRequestBody(req);

      if (options.expectedAuth && req.headers.authorization !== options.expectedAuth) {
        res.statusCode = 401;
        res.end('Unauthorized');
        return;
      }

      if (method === 'MKCOL') {
        if (dirs.has(path)) {
          res.statusCode = 405;
          res.end();
          return;
        }
        dirs.add(path);
        res.statusCode = 201;
        res.end();
        return;
      }

      if (method === 'GET') {
        const entry = files.get(path);
        if (!entry) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('ETag', entry.etag);
        res.setHeader('Last-Modified', entry.modified);
        res.end(entry.body);
        return;
      }

      if (method === 'PUT') {
        const etag = `"e-${nextEtag++}"`;
        const modified = 'Thu, 10 Dec 2026 12:00:00 GMT';
        files.set(path, { body: bodyText, etag, modified });
        res.statusCode = 201;
        res.setHeader('ETag', etag);
        res.setHeader('Last-Modified', modified);
        res.end();
        return;
      }

      if (method === 'DELETE') {
        if (!files.delete(path)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 204;
        res.end();
        return;
      }

      if (method === 'PROPFIND') {
        if (!dirs.has(path)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const depth = req.headers.depth ?? '1';
        const prefix = path === '/' ? '/' : `${path}/`;
        const rows: string[] = [
          `<d:response><d:href>${encodeURI(prefix)}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
        ];
        if (depth !== '0') {
          for (const d of dirs) {
            if (d === path || !d.startsWith(prefix)) continue;
            const rest = d.slice(prefix.length);
            if (rest.includes('/')) continue;
            rows.push(
              `<d:response><d:href>${encodeURI(d + '/')}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
            );
          }
          for (const [fp, meta] of files) {
            if (!fp.startsWith(prefix)) continue;
            const rest = fp.slice(prefix.length);
            if (rest.includes('/')) continue;
            const len = Buffer.byteLength(meta.body, 'utf8');
            rows.push(
              `<d:response><d:href>${encodeURI(fp)}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype/><d:getetag>${meta.etag.replace(/"/g, '&quot;')}</d:getetag><d:getlastmodified>${meta.modified}</d:getlastmodified><d:getcontentlength>${len}</d:getcontentlength></d:prop></d:propstat></d:response>`,
            );
          }
        }
        res.statusCode = 207;
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${rows.join('')}</d:multistatus>`);
        return;
      }

      res.statusCode = 405;
      res.end();
    })();
  });

  const { promise, resolve: done } = Promise.withResolvers<number>();
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock WebDAV');
    done(addr.port);
  });
  const port = await promise;
  const close = () => {
    const { promise: closePromise, resolve: closeDone } = Promise.withResolvers<void>();
    server.close(() => closeDone());
    server.closeAllConnections();
    return closePromise;
  };
  closeables.push(close);

  return {
    url: `http://127.0.0.1:${port}/vault`,
    dirs,
    files,
    requests,
    close,
  };
}

describe('M4 CLI bundle (read commands, propose, read-only default, stale protection, atomic write)', () => {
  it('executes all read commands and includes dateless urgent tasks in overdue-upcoming', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(backupPath, json, 'utf8');

    const listRes = await runNodeCli(['--file', backupPath, 'list', '--parent-id', 'null']);
    expect(listRes.code).toBe(0);
    const listData = JSON.parse(listRes.stdout) as { ok: boolean; data: { tasks: Array<{ id: string }> } };
    expect(listData.ok).toBe(true);
    const rootIds = listData.data.tasks.map((t) => t.id);
    expect(rootIds).toContain('t-root');
    expect(rootIds).not.toContain('t-child');
    expect(rootIds).not.toContain('t-deleted');

    const getRes = await runNodeCli(['--file', backupPath, 'get', 't-child']);
    expect(getRes.code).toBe(0);
    const getData = JSON.parse(getRes.stdout) as {
      ok: boolean;
      data: { task: { id: string; title: string }; breadcrumb: Array<{ id: string }> };
    };
    expect(getData.data.task.title).toBe('写更新说明');
    expect(getData.data.breadcrumb.map((b) => b.id)).toEqual(['t-root']);

    const tagsRes = await runNodeCli(['--file', backupPath, 'tags']);
    expect(tagsRes.code).toBe(0);
    const tagsData = JSON.parse(tagsRes.stdout) as { ok: boolean; data: { tags: Array<{ name: string }> } };
    expect(tagsData.data.tags.map((t) => t.name)).toEqual(['工作']);

    const searchRes = await runNodeCli(['--file', backupPath, 'search', '反馈']);
    expect(searchRes.code).toBe(0);
    const searchData = JSON.parse(searchRes.stdout) as { ok: boolean; data: { tasks: Array<{ id: string }> } };
    expect(searchData.data.tasks.map((t) => t.id)).toEqual(['t-inbox']);

    const fiRes = await runNodeCli(['--file', backupPath, 'focus-inbox']);
    expect(fiRes.code).toBe(0);
    const fiData = JSON.parse(fiRes.stdout) as {
      ok: boolean;
      data: { focus: Array<{ id: string }>; inbox: Array<{ id: string }> };
    };
    expect(fiData.data.focus.map((t) => t.id)).toContain('t-urgent');
    expect(fiData.data.inbox.map((t) => t.id)).toContain('t-inbox');

    const ouRes = await runNodeCli(['--file', backupPath, 'overdue-upcoming', '--days', '3']);
    expect(ouRes.code).toBe(0);
    const ouData = JSON.parse(ouRes.stdout) as {
      ok: boolean;
      data: {
        overdue: Array<{ id: string }>;
        upcoming: Array<{ id: string }>;
        highPriorityDateless: Array<{ id: string }>;
      };
    };
    expect(ouData.data.overdue.map((t) => t.id)).toContain('t-overdue');
    expect(ouData.data.upcoming.map((t) => t.id)).toContain('t-upcoming');
    expect(ouData.data.highPriorityDateless.map((t) => t.id)).toContain('t-urgent');
  });

  it('refuses apply by default, allows dry-run, rejects stale base-file, and writes atomically with --allow-write', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(backupPath, json, 'utf8');

    const ops = JSON.stringify([
      { op: 'update_task', taskId: 't-root', patch: { title: '发布准备（已提案）', priority: 'high' } },
      { op: 'create_task', title: '核对发布清单', status: 'active' },
    ]);

    const propRes = await runNodeCli(['--file', backupPath, 'propose', '--ops', '-', '--summary', '更新发布'], ops);
    expect(propRes.code).toBe(0);
    const propJson = JSON.parse(propRes.stdout) as { ok: boolean; data: { diffs: unknown[]; base: unknown } };
    expect(propJson.ok).toBe(true);
    expect(propJson.data.diffs).toHaveLength(2);
    const baseFile = join(dir, 'propose-out.json');
    await writeFile(baseFile, propRes.stdout, 'utf8');

    const refusedRes = await runNodeCli(['--file', backupPath, 'apply', '--ops', ops]);
    expect(refusedRes.code).toBe(1);
    const refusedErr = JSON.parse(refusedRes.stderr) as { ok: boolean; code: string };
    expect(refusedErr.ok).toBe(false);
    expect(refusedErr.code).toBe('WRITE_DISABLED');
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    const dryRes = await runNodeCli(['--file', backupPath, 'apply', '--ops', ops, '--dry-run']);
    expect(dryRes.code).toBe(0);
    const dryData = JSON.parse(dryRes.stdout) as { ok: boolean; data: { dryRun: boolean; applied: boolean } };
    expect(dryData.data.dryRun).toBe(true);
    expect(dryData.data.applied).toBe(false);
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    const staleBaseFile = join(dir, 'stale-base.json');
    await writeFile(staleBaseFile, JSON.stringify({ taskRevs: { 't-root': 99 }, tagRevs: {} }), 'utf8');
    const staleRes = await runNodeCli([
      '--file',
      backupPath,
      'apply',
      '--allow-write',
      '--ops',
      ops,
      '--base-file',
      staleBaseFile,
    ]);
    expect(staleRes.code).toBe(1);
    const staleErr = JSON.parse(staleRes.stderr) as { ok: boolean; code: string };
    expect(staleErr.code).toBe('STALE');
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    const applyRes = await runNodeCli([
      '--file',
      backupPath,
      'apply',
      '--allow-write',
      '--ops',
      ops,
      '--base-file',
      baseFile,
    ]);
    expect(applyRes.code).toBe(0);
    const applyData = JSON.parse(applyRes.stdout) as { ok: boolean; data: { applied: boolean; dryRun: boolean } };
    expect(applyData.data.applied).toBe(true);
    expect(applyData.data.dryRun).toBe(false);

    // Atomic write leaves no leftover .tmp-* files.
    const entries = await readdir(dir);
    expect(entries.some((name) => name.includes('.tmp-'))).toBe(false);

    // Round-trip read reflects updated & created tasks.
    const getUpdated = await runNodeCli(['--file', backupPath, 'get', 't-root']);
    expect(getUpdated.code).toBe(0);
    const getUpdatedData = JSON.parse(getUpdated.stdout) as {
      data: { task: { title: string; priority: string; rev: number } };
    };
    expect(getUpdatedData.data.task.title).toBe('发布准备（已提案）');
    expect(getUpdatedData.data.task.priority).toBe('high');
    expect(getUpdatedData.data.task.rev).toBe(2);

    const searchCreated = await runNodeCli(['--file', backupPath, 'search', '核对发布清单']);
    expect(searchCreated.code).toBe(0);
    const searchCreatedData = JSON.parse(searchCreated.stdout) as { data: { tasks: Array<{ title: string }> } };
    expect(searchCreatedData.data.tasks).toHaveLength(1);
  });

  it('does not consume --dry-run as option data or treat malformed preview controls as a write', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(path, json);
    const operations = [{ op: 'create_task', title: '只预览' }];
    const args = ['--file', path, '--allow-write'];
    const malformed = await runNodeCli([...args, 'apply', '--ops', JSON.stringify(operations), '--summary', '--dry-run']);
    expect(JSON.parse(malformed.stderr).code).toBe('INVALID_ARGS');
    const invalid = await runNodeCli([...args, 'apply', '--ops', JSON.stringify({ operations, dryRun: 'true' })]);
    expect(JSON.parse(invalid.stderr).code).toBe('INVALID_ARGS');
    const preview = await runNodeCli([...args, 'tool', 'apply_changes', '--dry-run', '--args', JSON.stringify({ operations })]);
    expect(JSON.parse(preview.stdout).data).toMatchObject({ dryRun: true, applied: false });
    expect(await readFile(path, 'utf8')).toBe(json);
  });

  it('refuses unauthorized writes before loading, and refuses to overwrite a locked backup', async () => {
    const path = join(await makeTempDir(), 'backup.json');
    const args = ['--file', path, 'apply', '--ops', '[{"op":"create_task","title":"new"}]'];
    const ro = await runNodeCli(args);
    expect(JSON.parse(ro.stderr).code).toBe('WRITE_DISABLED');
    const { json } = buildSampleBackup();
    await writeFile(path, json);
    await writeFile(path + '.lock', 'another writer');
    const conflict = await runNodeCli([...args, '--allow-write']);
    expect(JSON.parse(conflict.stderr).code).toBe('STALE');
    expect(await readFile(path, 'utf8')).toBe(json);
    expect(await readFile(path + '.lock', 'utf8')).toBe('another writer');
  });
});

describe('M4 local HTTP API (loopback, Bearer auth, CORS, read-only default, stale 409)', () => {
  it('rejects non-loopback host and wildcard CORS at startup', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    await writeFile(backupPath, buildSampleBackup().json, 'utf8');

    const badHost = await runNodeCli(['--file', backupPath, 'serve', '--host', '0.0.0.0', '--port', '0']);
    expect(badHost.code).toBe(1);
    expect(JSON.parse(badHost.stderr).message).toContain('non-loopback');

    const badCors = await runNodeCli(['--file', backupPath, 'serve', '--port', '0', '--cors-origin', '*']);
    expect(badCors.code).toBe(1);
    expect(JSON.parse(badCors.stderr).message).toContain('wildcard');
  });

  it('enforces Bearer token, omits CORS by default, rejects >1MiB, and maps 403/409/200', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(backupPath, json, 'utf8');

    const ro = await spawnServe(['--file', backupPath, '--port', '0']);
    expect(ro.startup.ok).toBe(true);
    expect(ro.startup.mode).toBe('read-only');
    expect(ro.startup.tokenGenerated).toBe(true);
    expect(ro.startup.token?.length).toBeGreaterThanOrEqual(32);

    const healthRes = await fetch(`${ro.startup.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(await healthRes.json()).toEqual({ ok: true, mode: 'read-only' });

    const noAuth = await fetch(`${ro.startup.url}/v1/tasks`);
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${ro.startup.url}/v1/tasks`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(badAuth.status).toBe(401);

    const authHeaders = {
      Authorization: `Bearer ${ro.startup.token}`,
      'Content-Type': 'application/json',
    };

    const toolsRes = await fetch(`${ro.startup.url}/v1/tools`, { headers: authHeaders });
    expect(toolsRes.status).toBe(200);

    const tasksRes = await fetch(`${ro.startup.url}/v1/tasks?status=inbox`, { headers: authHeaders });
    expect(tasksRes.status).toBe(200);
    const tasksJson = (await tasksRes.json()) as { data: { tasks: Array<{ id: string }> } };
    expect(tasksJson.data.tasks.map((t) => t.id)).toEqual(['t-inbox']);

    const roApply = await fetch(`${ro.startup.url}/v1/apply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ operations: [{ op: 'create_task', title: 'Blocked' }] }),
    });
    expect(roApply.status).toBe(403);
    expect(((await roApply.json()) as { code: string }).code).toBe('WRITE_DISABLED');

    const oversized = await fetch(`${ro.startup.url}/v1/propose`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ operations: [{ op: 'create_task', title: 'x'.repeat(1_100_000) }] }),
    });
    expect(oversized.status).toBe(413);

    await stopChild(ro.child);

    // Read-write server with explicit CORS origin and custom token.
    const rw = await spawnServe([
      '--file',
      backupPath,
      '--port',
      '0',
      '--allow-write',
      '--token',
      'custom-secret-token',
      '--cors-origin',
      'http://localhost:5173',
    ]);
    expect(rw.startup.mode).toBe('read-write');
    expect(rw.startup.tokenGenerated).toBe(false);
    expect(rw.startup.token).toBeUndefined();

    const preflight = await fetch(`${rw.startup.url}/v1/apply`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

    const rwHeaders = {
      Authorization: 'Bearer custom-secret-token',
      'Content-Type': 'application/json',
    };

    for (const route of ['/v1/apply?dryRun=true', '/v1/tools/apply_changes?dryRun=true']) {
      const ambiguous = await fetch(rw.startup.url + route, {
        method: 'POST', headers: rwHeaders,
        body: JSON.stringify({ operations: [{ op: 'create_task', title: '只预览' }] }),
      });
      expect(ambiguous.status).toBe(400);
    }
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    const staleRes = await fetch(`${rw.startup.url}/v1/apply`, {
      method: 'POST',
      headers: rwHeaders,
      body: JSON.stringify({
        operations: [{ op: 'update_task', taskId: 't-root', patch: { title: 'Stale write' } }],
        expectedBase: { taskRevs: { 't-root': 99 }, tagRevs: {} },
      }),
    });
    expect(staleRes.status).toBe(409);

    const applyRes = await fetch(`${rw.startup.url}/v1/apply`, {
      method: 'POST',
      headers: rwHeaders,
      body: JSON.stringify({
        operations: [{ op: 'update_task', taskId: 't-root', patch: { title: 'HTTP 已修改' } }],
        expectedBase: { taskRevs: { 't-root': 1 }, tagRevs: {} },
      }),
    });
    expect(applyRes.status).toBe(200);
    expect(applyRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

    const afterGet = await fetch(`${rw.startup.url}/v1/tasks/t-root`, { headers: rwHeaders });
    expect(afterGet.status).toBe(200);
    expect(((await afterGet.json()) as { data: { task: { title: string } } }).data.task.title).toBe('HTTP 已修改');

    await stopChild(rw.child);
  });
});

describe('M4 MCP stdio server (NDJSON & Content-Length framing, read-only default & --allow-write)', () => {
  it('handles initialize, tools/list, tools/call, read-only refusal, dryRun, and errors over NDJSON', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(backupPath, json, 'utf8');

    const client = new McpClient(['--file', backupPath], 'ndjson');
    closeables.push(() => client.close());

    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    const initResp = (await client.nextMessage()) as { id: number; result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(initResp.id).toBe(1);
    expect(initResp.result.protocolVersion).toBe('2025-03-26');
    expect(initResp.result.serverInfo.name).toBe('siutracker-mcp');

    // Notification must not emit a response.
    client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    client.send({ jsonrpc: '2.0', id: 2, method: 'ping' });
    const pingResp = (await client.nextMessage()) as { id: number; result: Record<string, never> };
    expect(pingResp).toEqual({ jsonrpc: '2.0', id: 2, result: {} });

    client.send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const listToolsResp = (await client.nextMessage()) as {
      id: number;
      result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> };
    };
    expect(listToolsResp.result.tools.find((t) => t.name === 'list_tasks')?.annotations.readOnlyHint).toBe(true);
    expect(listToolsResp.result.tools.find((t) => t.name === 'apply_changes')?.annotations.readOnlyHint).toBe(false);

    client.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_tasks', arguments: { status: 'inbox' } } });
    const listTasksResp = (await client.nextMessage()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(listTasksResp.result.isError).toBe(false);
    const listPayload = JSON.parse(listTasksResp.result.content[0]!.text) as { ok: boolean; data: { tasks: Array<{ id: string }> } };
    expect(listPayload.data.tasks.map((t) => t.id)).toEqual(['t-inbox']);

    client.send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'apply_changes', arguments: { operations: [{ op: 'create_task', title: 'Should fail' }] } },
    });
    const refusedResp = (await client.nextMessage()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(refusedResp.result.isError).toBe(true);
    expect(JSON.parse(refusedResp.result.content[0]!.text).code).toBe('WRITE_DISABLED');
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    client.send({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'apply_changes',
        arguments: { dryRun: true, operations: [{ op: 'create_task', title: 'Dry run only' }] },
      },
    });
    const dryResp = (await client.nextMessage()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(dryResp.result.isError).toBe(false);
    expect(JSON.parse(dryResp.result.content[0]!.text).data.dryRun).toBe(true);
    expect(await readFile(backupPath, 'utf8')).toBe(json);

    client.send({ jsonrpc: '2.0', id: 7, method: 'unknown/method' });
    const unknownResp = (await client.nextMessage()) as { error: { code: number } };
    expect(unknownResp.error.code).toBe(-32601);

    client.sendRaw('{bad-json\n');
    const parseErrResp = (await client.nextMessage()) as { error: { code: number } };
    expect(parseErrResp.error.code).toBe(-32700);

    await client.close();
  });

  it('does not write on calls without request IDs, invalid envelopes, or forced dry-run sessions', async () => {
    const path = join(await makeTempDir(), 'backup.json');
    const { json } = buildSampleBackup();
    await writeFile(path, json);
    const args = ['--file', path, '--allow-write'];
    const params = { name: 'apply_changes', arguments: { operations: [{ op: 'create_task', title: '仅预览' }] } };
    const client = new McpClient(args, 'ndjson');
    closeables.push(() => client.close());
    client.send({ jsonrpc: '2.0', method: 'tools/call', params });
    client.send({ jsonrpc: '1.0', method: 'tools/call', id: 3, params });
    expect(await client.nextMessage()).toMatchObject({ error: { code: -32600 } });
    client.send({ jsonrpc: '2.0', id: 4, method: 'ping' });
    expect(await client.nextMessage()).toMatchObject({ id: 4, result: {} });
    const preview = new McpClient([...args, '--dry-run'], 'ndjson');
    closeables.push(() => preview.close());
    preview.send({ jsonrpc: '2.0', method: 'tools/call', id: 5, params });
    const response = await preview.nextMessage() as { result: { content: { text: string }[] } };
    expect(JSON.parse(response.result.content[0]!.text).data).toMatchObject({ dryRun: true, applied: false });
    expect(await readFile(path, 'utf8')).toBe(json);
  });

  it('rejects ambiguous Content-Length instead of interpreting the body as a different frame', async () => {
    const path = join(await makeTempDir(), 'backup.json');
    const client = new McpClient(['--file', path], 'content-length');
    closeables.push(() => client.close());
    client.sendRaw('Content-Length: 12junk\r\n\r\n');
    expect(await client.nextMessage()).toMatchObject({ error: { code: -32700 } });
  });

  it('supports Content-Length framing (UTF-8 multi-byte) and mutates when launched with --allow-write', async () => {
    const dir = await makeTempDir();
    const backupPath = join(dir, 'backup.json');
    await writeFile(backupPath, buildSampleBackup().json, 'utf8');

    const client = new McpClient(['--file', backupPath, '--allow-write'], 'content-length');
    closeables.push(() => client.close());

    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    const initResp = (await client.nextMessage()) as { id: number };
    expect(initResp.id).toBe(1);

    client.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'apply_changes',
        arguments: {
          summary: '新增中文待办',
          operations: [{ op: 'create_task', title: '通过 MCP 新增的中文待办', status: 'active' }],
        },
      },
    });
    const applyResp = (await client.nextMessage()) as {
      id: number;
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(applyResp.id).toBe(2);
    expect(applyResp.result.isError).toBe(false);
    expect(JSON.parse(applyResp.result.content[0]!.text).data.applied).toBe(true);

    client.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_tasks', arguments: { query: 'MCP' } } });
    const searchResp = (await client.nextMessage()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    const searchPayload = JSON.parse(searchResp.result.content[0]!.text) as { data: { tasks: Array<{ title: string }> } };
    expect(searchPayload.data.tasks.map((t) => t.title)).toEqual(['通过 MCP 新增的中文待办']);

    await client.close();
  });
});

describe('M4 WebDAV datasource (strict read-only queries, HLC write precedence, E2EE & zero secret leakage)', () => {
  it('reads merged peer tasks with strictly PROPFIND/GET and publishes HLC-stamped writes cleanly', async () => {
    const davSecretPass = 'webdav-super-secret-password';
    const expectedAuth = `Basic ${Buffer.from(`alice:${davSecretPass}`, 'utf8').toString('base64')}`;
    const dav = await startMockWebDavServer({ expectedAuth });

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const todayYmd = formatLocalYmd(new Date(nowMs));
    const manifest = {
      formatVersion: 1 as const,
      vaultId: 'vault-plain-1',
      protocol: 'per-device-v1' as const,
      createdAt: nowIso,
      encryption: { mode: 'none' as const },
    };
    dav.files.set('/vault/vault.json', {
      body: JSON.stringify(manifest),
      etag: '"v-1"',
      modified: 'Thu, 10 Dec 2026 12:00:00 GMT',
    });

    let peerState = createEmptyState();
    peerState = createTask(
      peerState,
      { title: '来自网页端待办', status: 'active' },
      nowIso,
      todayYmd,
      () => 't-peer-1',
    ).state;
    const peerMeta = ensureSyncMetadata(peerState, createEmptySyncMeta(), 'web-1', nowMs);
    peerMeta.hlc = createBaselineHlc(nowMs + 5_000, 'web-1'); // slightly future clock skew on peer!
    const clocks = (peerMeta.taskClocks['t-peer-1'] ??= {});
    for (const g of TASK_FIELD_GROUPS) {
      clocks[g] = peerMeta.hlc;
    }
    const peerPayload = buildDevicePayload(peerState, peerMeta, 'web-1', 'Web Browser', nowIso, CURRENT_SCHEMA_VERSION);
    const peerEnvelope = await sealDeviceEnvelope({
      manifest,
      deviceId: 'web-1',
      exportedAt: nowIso,
      payload: peerPayload,
      key: null,
      crypto: testCryptoPort,
    });
    dav.files.set('/vault/devices/device-web-1.json', {
      body: peerEnvelope,
      etag: '"p-1"',
      modified: 'Thu, 10 Dec 2026 12:00:00 GMT',
    });

    const listRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'alice',
      '--webdav-pass',
      davSecretPass,
      'list',
    ]);
    expect(listRes.code).toBe(0);
    const listData = JSON.parse(listRes.stdout) as { data: { tasks: Array<{ id: string; title: string }> } };
    expect(listData.data.tasks.map((t) => t.id)).toEqual(['t-peer-1']);
    expect(listData.data.tasks[0]!.title).toBe('来自网页端待办');

    // Strictly PROPFIND and GET only (zero MKCOL / PUT / DELETE).
    const writeMethods = dav.requests.filter((r) => r.method !== 'PROPFIND' && r.method !== 'GET');
    expect(writeMethods).toEqual([]);

    // Now write via --allow-write and verify HLC advances past peer's skewed clock.
    const ops = JSON.stringify([
      { op: 'update_task', taskId: 't-peer-1', patch: { title: 'CLI 已合并修改' } },
      { op: 'create_task', title: 'CLI 新建云端待办', status: 'active' },
    ]);
    const previewArgs = ['--webdav-url', dav.url, '--webdav-user', 'alice', '--webdav-pass', davSecretPass];
    const preview = await runNodeCli([...previewArgs, 'propose', '--ops', ops]);
    const base = JSON.parse(preview.stdout).data.base;
    const basePath = join(await makeTempDir(), 'preview.json');
    await writeFile(basePath, JSON.stringify(base));
    const writeRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'alice',
      '--webdav-pass',
      davSecretPass,
      '--webdav-device-id',
      'cli-test',
      '--allow-write',
      'apply',
      '--ops',
      ops,
      '--base-file',
      basePath,
    ]);
    expect(writeRes.code).toBe(0);
    expect(dav.files.has('/vault/devices/device-cli-test.json')).toBe(true);

    // Subsequent read-only query merges both peers and retains CLI write over peer's older HLC.
    const verifyRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'alice',
      '--webdav-pass',
      davSecretPass,
      'list',
    ]);
    expect(verifyRes.code).toBe(0);
    const mergedTasks = (JSON.parse(verifyRes.stdout) as { data: { tasks: Array<{ id: string; title: string }> } }).data
      .tasks;
    expect(mergedTasks.find((t) => t.id === 't-peer-1')?.title).toBe('CLI 已合并修改');
    expect(mergedTasks.some((t) => t.title === 'CLI 新建云端待办')).toBe(true);

    // Fresh remote reads both have local rev=1, but the reviewed target has changed.
    const writes = dav.requests.filter((r) => r.method === 'PUT').length;
    const stale = await runNodeCli([...previewArgs, 'apply', '--allow-write', '--ops', ops, '--base-file', basePath]);
    expect(JSON.parse(stale.stderr).code).toBe('STALE');
    expect(dav.requests.filter((r) => r.method === 'PUT')).toHaveLength(writes);
  });

  it('unlocks encrypted WebDAV vault and never leaks WebDAV password or passphrase on error', async () => {
    const davPass = 'dav-secret-pass-987';
    const vaultPassphrase = 'e2ee-secret-passphrase-654';
    const wrongPassphrase = 'wrong-secret-passphrase-111';
    const dav = await startMockWebDavServer({
      expectedAuth: `Basic ${Buffer.from(`bob:${davPass}`, 'utf8').toString('base64')}`,
    });

    const nowIso = '2026-12-10T10:00:00.000Z';
    const todayYmd = '2026-12-10';
    const { manifest, key } = await createVaultManifest({
      vaultId: 'vault-enc-1',
      createdAt: nowIso,
      passphrase: vaultPassphrase,
      crypto: testCryptoPort,
      iterations: 10_000,
    });
    dav.files.set('/vault/vault.json', {
      body: JSON.stringify(manifest),
      etag: '"v-enc"',
      modified: 'Thu, 10 Dec 2026 12:00:00 GMT',
    });

    const state = createTask(createEmptyState(), { title: '加密待办条目', status: 'active' }, nowIso, todayYmd, () => 't-enc').state;
    const meta = ensureSyncMetadata(state, createEmptySyncMeta(), 'web-enc', Date.parse(nowIso));
    const payload = buildDevicePayload(state, meta, 'web-enc', 'Encrypted Web', nowIso, CURRENT_SCHEMA_VERSION);
    dav.files.set('/vault/devices/device-web-enc.json', {
      body: await sealDeviceEnvelope({
        manifest,
        deviceId: 'web-enc',
        exportedAt: nowIso,
        payload,
        key,
        crypto: testCryptoPort,
      }),
      etag: '"p-enc"',
      modified: 'Thu, 10 Dec 2026 12:00:00 GMT',
    });

    const missingRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'bob',
      '--webdav-pass',
      davPass,
      'list',
    ]);
    expect(missingRes.code).toBe(1);
    expect(missingRes.stderr).not.toContain(davPass);

    const wrongRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'bob',
      '--webdav-pass',
      davPass,
      '--webdav-passphrase',
      wrongPassphrase,
      'list',
    ]);
    expect(wrongRes.code).toBe(1);
    expect(wrongRes.stderr).not.toContain(davPass);
    expect(wrongRes.stderr).not.toContain(wrongPassphrase);

    const okRes = await runNodeCli([
      '--webdav-url',
      dav.url,
      '--webdav-user',
      'bob',
      '--webdav-pass',
      davPass,
      '--webdav-passphrase',
      vaultPassphrase,
      'list',
    ]);
    expect(okRes.code).toBe(0);
    const data = JSON.parse(okRes.stdout) as { data: { tasks: Array<{ title: string }> } };
    expect(data.data.tasks.map((t) => t.title)).toEqual(['加密待办条目']);
  });
});
