import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import {
  base64Encode,
  cloneSyncMeta,
  executeAiTool,
  exportSnapshot,
  formatLocalIso,
  formatLocalYmd,
  inspectRemoteVault,
  maxHlc,
  normalizeBaseUrl,
  parseSnapshotToState,
  readRemoteVaultSnapshot,
  receiveHlc,
  recordStateDelta,
  sanitizeDeviceId,
  syncOnce,
  unlockVaultWithPassphrase,
  utf8Encode,
  validateAiToolCall,
  type AiToolContext,
  type AiToolExecutionResult,
  type AppState,
  type ConflictRecord,
  type CryptoPort,
  type HlcString,
  type HttpPort,
  type HttpRequest,
  type HttpResponse,
  type PeerCacheEntry,
  type SymmetricKeyHandle,
  type SyncBinding,
  type SyncMetadata,
  type VaultManifest,
  type WebDavEndpoint,
  type WebDavSyncDeps,
} from '@siutracker/core';

export type DatasourceConfig =
  | {
      kind: 'file';
      filePath: string;
    }
  | {
      kind: 'webdav';
      url: string;
      username: string;
      password: string;
      passphrase?: string;
      deviceId: string;
    };

export interface ParsedDatasourceFlags {
  config: DatasourceConfig | null;
  allowWrite: boolean;
  rest: string[];
}

export type LoadedDatasourceSnapshot =
  | {
      kind: 'file';
      state: AppState;
      sourceText: string;
    }
  | {
      kind: 'webdav';
      state: AppState;
      meta: SyncMetadata;
      manifest: VaultManifest;
      key: SymmetricKeyHandle | null;
      peerCache: Record<string, PeerCacheEntry>;
      peerCount: number;
      conflicts: ConflictRecord[];
    };

export interface ExternalDatasource {
  readonly kind: 'file' | 'webdav';
  load(): Promise<LoadedDatasourceSnapshot>;
  save(nextState: AppState, loaded: LoadedDatasourceSnapshot, nowIso?: string): Promise<void>;
}

type NodeCryptoKey = webcrypto.CryptoKey;

export const nodeCryptoPort: CryptoPort = {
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

export const nodeHttpPort: HttpPort = {
  async request(req: HttpRequest): Promise<HttpResponse> {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
      ...(req.body !== undefined ? { body: req.body } : {}),
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const body = await res.text();
    return { status: res.status, headers, body };
  },
};

function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function readFlagValue(argv: string[], index: number, flagName: string): { value: string; nextIndex: number } {
  const arg = argv[index]!;
  const eqIdx = arg.indexOf('=');
  if (eqIdx !== -1) {
    return { value: arg.slice(eqIdx + 1), nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new Error(`Missing value for ${flagName}.`);
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseDatasourceFlags(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedDatasourceFlags {
  let cliFile: string | undefined;
  let cliWebdavUrl: string | undefined;
  let cliWebdavUser: string | undefined;
  let cliWebdavPass: string | undefined;
  let cliWebdavPassphrase: string | undefined;
  let cliWebdavDeviceId: string | undefined;
  let allowWrite = false;
  const rest: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === '--allow-write') {
      allowWrite = true;
      continue;
    }
    if (arg.startsWith('--file') || arg.startsWith('--webdav-')) {
      const flag = arg.split('=', 1)[0]!;
      if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}.`);
      seen.add(flag);
    }
    if (arg === '--file' || arg.startsWith('--file=')) {
      const read = readFlagValue(argv, i, '--file');
      cliFile = read.value;
      i = read.nextIndex;
      continue;
    }
    if (arg === '--webdav-url' || arg.startsWith('--webdav-url=')) {
      const read = readFlagValue(argv, i, '--webdav-url');
      cliWebdavUrl = read.value;
      i = read.nextIndex;
      continue;
    }
    if (arg === '--webdav-user' || arg.startsWith('--webdav-user=')) {
      const read = readFlagValue(argv, i, '--webdav-user');
      cliWebdavUser = read.value;
      i = read.nextIndex;
      continue;
    }
    if (arg === '--webdav-pass' || arg.startsWith('--webdav-pass=')) {
      const read = readFlagValue(argv, i, '--webdav-pass');
      cliWebdavPass = read.value;
      i = read.nextIndex;
      continue;
    }
    if (arg === '--webdav-passphrase' || arg.startsWith('--webdav-passphrase=')) {
      const read = readFlagValue(argv, i, '--webdav-passphrase');
      cliWebdavPassphrase = read.value;
      i = read.nextIndex;
      continue;
    }
    if (arg === '--webdav-device-id' || arg.startsWith('--webdav-device-id=')) {
      const read = readFlagValue(argv, i, '--webdav-device-id');
      cliWebdavDeviceId = read.value;
      i = read.nextIndex;
      continue;
    }
    rest.push(arg);
  }

  if (cliFile !== undefined && cliWebdavUrl !== undefined) {
    throw new Error('Cannot specify both --file and --webdav-url.');
  }
  if (cliFile !== undefined && !cliFile.trim()) {
    throw new Error('--file path cannot be empty.');
  }
  if (cliWebdavUrl !== undefined && !cliWebdavUrl.trim()) {
    throw new Error('--webdav-url cannot be empty.');
  }

  const envFile = env.SIUTRACKER_FILE?.trim() || undefined;
  const envWebdavUrl = env.SIUTRACKER_WEBDAV_URL?.trim() || undefined;

  if (cliFile === undefined && cliWebdavUrl === undefined && envFile && envWebdavUrl) {
    throw new Error('Both SIUTRACKER_FILE and SIUTRACKER_WEBDAV_URL are set; choose one via --file or --webdav-url.');
  }
  const filePath = cliFile?.trim() ?? (cliWebdavUrl === undefined ? envFile : undefined);
  if (filePath) {
    if (cliWebdavUser !== undefined || cliWebdavPass !== undefined || cliWebdavPassphrase !== undefined || cliWebdavDeviceId !== undefined) {
      throw new Error('WebDAV options cannot be used with a file datasource.');
    }
    return { config: { kind: 'file', filePath }, allowWrite, rest };
  }

  const url = cliWebdavUrl?.trim() ?? envWebdavUrl;
  if (url) {
    const rawDeviceId = (cliWebdavDeviceId ?? env.SIUTRACKER_WEBDAV_DEVICE_ID)?.trim() || `cli-${hostname()}`;
    return {
      config: {
        kind: 'webdav',
        url,
        username: cliWebdavUser ?? env.SIUTRACKER_WEBDAV_USER ?? '',
        password: cliWebdavPass ?? env.SIUTRACKER_WEBDAV_PASS ?? '',
        passphrase: cliWebdavPassphrase ?? env.SIUTRACKER_WEBDAV_PASSPHRASE,
        deviceId: sanitizeDeviceId(rawDeviceId),
      },
      allowWrite,
      rest,
    };
  }

  return { config: null, allowWrite, rest };
}

export function createFileDatasource(filePath: string): ExternalDatasource {
  const resolvedPath = resolve(filePath);
  return {
    kind: 'file',
    async load(): Promise<LoadedDatasourceSnapshot> {
      let raw: string;
      try {
        raw = await readFile(resolvedPath, 'utf8');
      } catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
        if (code === 'ENOENT') {
          throw new Error(`Backup file not found: ${resolvedPath}`, { cause: err });
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to read backup file (${resolvedPath}): ${detail}`, { cause: err });
      }

      const cleaned = raw.replace(/^\uFEFF/, '');
      const parsed = parseSnapshotToState(cleaned);
      if (!parsed.ok) {
        throw new Error(`Invalid SiuTracker JSON backup (${parsed.reason}): ${parsed.message}`);
      }
      return { kind: 'file', state: parsed.state, sourceText: raw };
    },
    async save(nextState: AppState, loaded: LoadedDatasourceSnapshot, nowIso?: string): Promise<void> {
      if (loaded.kind !== 'file') throw new Error('Mismatched datasource snapshot kind for file save.');
      // Serialize the compare-and-replace across CLI, MCP and server processes.
      const lockPath = `${resolvedPath}.lock`;
      try {
        await writeFile(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new StaleDatasourceError('Backup is locked. Retry after the other writer finishes; check the .lock owner if this persists.', { cause: err });
        }
        throw err;
      }
      const tmpPath = `${resolvedPath}.tmp-${process.pid}-${randomUUID()}`;
      try {
        if (await readFile(resolvedPath, 'utf8') !== loaded.sourceText) {
          throw new StaleDatasourceError('Backup changed since loading. Re-read and retry.');
        }
        const exported = exportSnapshot(nextState, nowIso ?? new Date().toISOString());
        await writeFile(tmpPath, exported, { flag: 'wx', mode: 0o600 });
        await rename(tmpPath, resolvedPath);
      } catch (err) {
        if (err instanceof StaleDatasourceError) throw err;
        await unlink(tmpPath).catch(() => undefined);
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to atomically write backup file (${resolvedPath}): ${detail}`, { cause: err });
      } finally {
        await unlink(lockPath);
      }
    },
  };
}

function collectMaxMetaHlc(meta: SyncMetadata): HlcString {
  let best: HlcString = meta.hlc;
  for (const c of Object.values(meta.vectorClock)) best = maxHlc(best, c);
  for (const map of Object.values(meta.taskClocks)) {
    for (const c of Object.values(map)) {
      if (c) best = maxHlc(best, c);
    }
  }
  for (const map of Object.values(meta.tagClocks)) {
    for (const c of Object.values(map)) {
      if (c) best = maxHlc(best, c);
    }
  }
  for (const c of Object.values(meta.viewClocks)) {
    if (c) best = maxHlc(best, c);
  }
  for (const c of Object.values(meta.customPageClocks)) {
    if (c) best = maxHlc(best, c);
  }
  for (const c of Object.values(meta.tombstones.tasks)) best = maxHlc(best, c);
  for (const c of Object.values(meta.tombstones.tags)) best = maxHlc(best, c);
  for (const c of Object.values(meta.tombstones.customPages)) best = maxHlc(best, c);
  return best;
}

function buildBasicAuthHeaders(endpoint: Pick<WebDavEndpoint, 'username' | 'password'>): Record<string, string> {
  if (!endpoint.username && !endpoint.password) return {};
  const token = base64Encode(utf8Encode(`${endpoint.username}:${endpoint.password}`));
  return { Authorization: `Basic ${token}` };
}

export function createWebDavDatasource(options: {
  url: string;
  username?: string;
  password?: string;
  passphrase?: string;
  deviceId?: string;
  http?: HttpPort;
  crypto?: CryptoPort;
}): ExternalDatasource {
  const baseUrl = normalizeBaseUrl(options.url);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error('Invalid WebDAV URL.');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Unsupported WebDAV URL protocol: ${parsedUrl.protocol}`);
  }

  if (parsedUrl.username || parsedUrl.password || /[?#\\]/.test(baseUrl)) {
    throw new Error('WebDAV URL must not contain credentials, queries or fragments. Use the WebDAV user/password options.');
  }
  const endpoint: WebDavEndpoint = {
    baseUrl,
    username: options.username ?? '',
    password: options.password ?? '',
  };
  const secrets = [endpoint.password, options.passphrase, buildBasicAuthHeaders(endpoint).Authorization];
  const deviceId = sanitizeDeviceId(options.deviceId?.trim() || `cli-${hostname()}`);
  const http = options.http ?? nodeHttpPort;
  const crypto = options.crypto ?? nodeCryptoPort;

  const makeDeps = (): WebDavSyncDeps => ({
    http,
    crypto,
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    nextId: () => randomUUID(),
  });

  return {
    kind: 'webdav',
    async load(): Promise<LoadedDatasourceSnapshot> {
      const deps = makeDeps();
      try {
        // Strictly read-only inspection (PROPFIND + GET vault.json + PROPFIND devices/).
        const inspected = await inspectRemoteVault(endpoint, deps);
        if (!inspected.ok) {
          throw new Error(redactSecrets(inspected.message, secrets));
        }
        if (inspected.kind === 'empty') {
          throw new Error('Remote WebDAV directory is empty and has not been initialized as a SiuTracker vault.');
        }

        const { manifest } = inspected;
        let key: SymmetricKeyHandle | null = null;
        if (manifest.encryption.mode === 'aes-gcm-v1') {
          const passphrase = options.passphrase ?? '';
          if (!passphrase) {
            throw new Error(
              'Remote WebDAV vault is encrypted; provide --webdav-passphrase or SIUTRACKER_WEBDAV_PASSPHRASE.',
            );
          }
          const unlocked = await unlockVaultWithPassphrase(manifest, passphrase, crypto);
          if (!unlocked.ok) {
            throw new Error(redactSecrets(unlocked.message, secrets));
          }
          key = unlocked.key;
        }

        const snapshot = await readRemoteVaultSnapshot({
          endpoint,
          manifest,
          key,
          readerDeviceId: deviceId,
          deps,
        });
        if (!snapshot.ok) {
          throw new Error(redactSecrets(snapshot.message, secrets));
        }

        return {
          kind: 'webdav',
          state: snapshot.state,
          meta: snapshot.meta,
          manifest,
          key,
          peerCache: snapshot.peerCache,
          peerCount: snapshot.peerCount,
          conflicts: snapshot.conflicts,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // eslint-disable-next-line preserve-caught-error -- drop raw cause so unredacted WebDAV credentials are never retained
        throw new Error(redactSecrets(msg, secrets));
      }
    },
    async save(nextState: AppState, loaded: LoadedDatasourceSnapshot): Promise<void> {
      if (loaded.kind !== 'webdav') {
        throw new Error('Mismatched datasource snapshot kind for WebDAV save.');
      }
      const deps = makeDeps();
      try {
        const nowMs = deps.nowMs();
        const baseMeta = cloneSyncMeta(loaded.meta);
        const highest = collectMaxMetaHlc(baseMeta);
        if (highest && highest > baseMeta.hlc) {
          baseMeta.hlc = receiveHlc(baseMeta.hlc, highest, nowMs, deviceId);
        }

        const delta = recordStateDelta(loaded.state, nextState, baseMeta, deviceId, nowMs);
        if (!delta.dirty) return;

        const binding: SyncBinding = {
          baseUrl: endpoint.baseUrl,
          username: endpoint.username,
          deviceId,
          manifest: loaded.manifest,
        };

        const runSync = () =>
          syncOnce({
            binding,
            password: endpoint.password,
            key: loaded.key,
            localState: nextState,
            localMeta: delta.meta,
            localDirty: true,
            lastPublishedHlc: '',
            deviceLabel: deviceId,
            peerCache: loaded.peerCache,
            verifyManifest: false,
            deps,
          });

        let res = await runSync();
        if (!res.ok && res.code === 'NOT_FOUND' && loaded.peerCount === 0) {
          const mkRes = await http.request({
            method: 'MKCOL',
            url: `${endpoint.baseUrl}/devices/`,
            headers: buildBasicAuthHeaders(endpoint),
          });
          if (mkRes.status === 200 || mkRes.status === 201 || mkRes.status === 204 || mkRes.status === 405) {
            res = await runSync();
          }
        }
        if (!res.ok) {
          throw new Error(redactSecrets(res.message, secrets));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // eslint-disable-next-line preserve-caught-error -- drop raw cause so unredacted WebDAV credentials are never retained
        throw new Error(redactSecrets(msg, secrets));
      }
    },
  };
}

export function createDatasource(config: DatasourceConfig): ExternalDatasource {
  if (config.kind === 'file') {
    return createFileDatasource(config.filePath);
  }
  return createWebDavDatasource({
    url: config.url,
    username: config.username,
    password: config.password,
    passphrase: config.passphrase,
    deviceId: config.deviceId,
  });
}

export function requireDatasource(config: DatasourceConfig | null): ExternalDatasource {
  if (!config) {
    throw new Error(
      'Missing datasource configuration. Provide --file <path> (SIUTRACKER_FILE) or --webdav-url <url> (SIUTRACKER_WEBDAV_URL).',
    );
  }
  return createDatasource(config);
}

export function createToolContext(allowWrite: boolean): AiToolContext {
  const now = new Date();
  return {
    nowIso: now.toISOString(),
    todayYmd: formatLocalYmd(now),
    nowLocalIso: formatLocalIso(now),
    nextId: () => randomUUID(),
    allowWrite,
  };
}

class StaleDatasourceError extends Error {}

/** All hosts authorize before I/O and report success only after persistence. */
export async function runExternalTool(
  datasource: ExternalDatasource, name: string, args: unknown, allowWrite: boolean,
): Promise<AiToolExecutionResult> {
  const invalid = validateAiToolCall(name, args === undefined ? {} : args, allowWrite);
  if (invalid) return invalid;
  const loaded = await datasource.load();
  const ctx = createToolContext(allowWrite);
  if (loaded.kind === 'webdav') {
    // Each fresh merge starts from an empty state, so local rev alone cannot
    // distinguish two versions of the same remote object. Bind the base to
    // this vault and the clocks of just the observed entities.
    ctx.versionForBase = (base) => {
      const hash = createHash('sha256').update(loaded.manifest.vaultId);
      for (const id of Object.keys(base.taskRevs).sort()) {
        hash.update(JSON.stringify(['task', id, Object.entries(loaded.meta.taskClocks[id] ?? {}).sort()]));
      }
      for (const id of Object.keys(base.tagRevs).sort()) {
        hash.update(JSON.stringify(['tag', id, Object.entries(loaded.meta.tagClocks[id] ?? {}).sort()]));
      }
      return hash.digest('hex');
    };
  }
  const result = executeAiTool(loaded.state, name, args, ctx);
  if (result.ok && result.mutated && result.nextState) {
    try {
      await datasource.save(result.nextState, loaded, ctx.nowIso);
    } catch (err) {
      if (!(err instanceof StaleDatasourceError)) throw err;
      return { ok: false, code: 'STALE', message: err.message };
    }
  }
  return result;
}

export function withSerializedExecution(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    const { promise: nextTail, resolve: release } = Promise.withResolvers<void>();
    tail = nextTail;
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}
