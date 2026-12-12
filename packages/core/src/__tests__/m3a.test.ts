import { describe, expect, it } from 'vitest';
import {
  applyIcsImport,
  buildDevicePayload,
  computeRateLimitBackoffMs,
  createEmptyState,
  createEmptySyncMeta,
  createTag,
  createTask,
  CURRENT_SCHEMA_VERSION,
  exportCsv,
  exportIcs,
  exportMarkdown,
  initializeRemoteVault,
  inspectRemoteVault,
  isPeerStale,
  joinRemoteVault,
  mergeDevicePayloads,
  moveTask,
  parsePropfindXml,
  parseRetryAfterMs,
  previewIcsImport,
  pruneExpiredTombstones,
  purgeTask,
  rebaseSyncResult,
  receiveHlc,
  recordStateDelta,
  rekeyRemoteVault,
  removeRemotePeer,
  restoreConflictLoser,
  sealDeviceEnvelope,
  softDeleteTask,
  syncOnce,
  tickHlc,
  toggleTaskDone,
  unlockVaultWithPassphrase,
  updateTask,
  updateViewConfig,
  utf8Encode,
  type AppState,
  type CryptoPort,
  type HttpPort,
  type HttpRequest,
  type HttpResponse,
  type SymmetricKeyHandle,
  type SyncMetadata,
  type WebDavEndpoint,
} from '../index';

interface SubtleLike {
  digest(alg: string, data: Uint8Array): Promise<ArrayBuffer>;
  importKey(fmt: string, keyData: Uint8Array, alg: string | { name: string }, extractable: boolean, usages: string[]): Promise<unknown>;
  deriveKey(alg: unknown, baseKey: unknown, derivedAlg: unknown, extractable: boolean, usages: string[]): Promise<unknown>;
  exportKey(fmt: string, key: unknown): Promise<ArrayBuffer>;
  encrypt(alg: unknown, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  decrypt(alg: unknown, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

declare const crypto: { getRandomValues(b: Uint8Array): Uint8Array; subtle: SubtleLike };

function makeRuntimeCrypto(): CryptoPort {
  const subtle = crypto.subtle;
  return {
    randomBytes(length: number) {
      const buf = new Uint8Array(length);
      crypto.getRandomValues(buf);
      return buf;
    },
    async sha256Hex(data: Uint8Array) {
      const digest = await subtle.digest('SHA-256', new Uint8Array(data));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    },
    async deriveAesGcmKey(passphrase: Uint8Array, salt: Uint8Array, iterations: number) {
      const base = await subtle.importKey('raw', new Uint8Array(passphrase), 'PBKDF2', false, ['deriveKey']);
      const derived = await subtle.deriveKey(
        { name: 'PBKDF2', salt: new Uint8Array(salt), iterations, hash: 'SHA-256' },
        base,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt'],
      );
      return derived as SymmetricKeyHandle;
    },
    async exportKeyRaw(key: SymmetricKeyHandle) {
      return new Uint8Array(await subtle.exportKey('raw', key));
    },
    async importKeyRaw(raw: Uint8Array) {
      const imported = await subtle.importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, true, [
        'encrypt',
        'decrypt',
      ]);
      return imported as SymmetricKeyHandle;
    },
    async encryptAesGcm(key, iv, plaintext, aad) {
      const out = await subtle.encrypt(
        { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
        key,
        new Uint8Array(plaintext),
      );
      return new Uint8Array(out);
    },
    async decryptAesGcm(key, iv, ciphertext, aad) {
      try {
        const out = await subtle.decrypt(
          { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: new Uint8Array(aad) },
          key,
          new Uint8Array(ciphertext),
        );
        return new Uint8Array(out);
      } catch {
        return null;
      }
    },
  };
}

class MemoryWebDav implements HttpPort {
  dirs = new Set<string>(['/dav', '/dav/vault']);
  files = new Map<string, { body: string; etag: string; modified: string }>();
  requests: Array<{ method: string; path: string }> = [];
  nextEtag = 1;
  ignoreIfNoneMatch = false;
  forceStatus: { status: number; headers?: Record<string, string> } | null = null;
  expectedAuth: string | null = null;

  private normPath(rawUrl: string): string {
    const stripped = rawUrl.replace(/^[a-z]+:\/\/[^/]*/i, '').split(/[?#]/, 1)[0] ?? '/';
    const p = decodeURIComponent(stripped).replace(/\/+$/, '');
    return p || '/';
  }

  async request(req: HttpRequest): Promise<HttpResponse> {
    const path = this.normPath(req.url);
    this.requests.push({ method: req.method, path });
    if (this.forceStatus) {
      const res = { status: this.forceStatus.status, headers: this.forceStatus.headers ?? {}, body: '' };
      this.forceStatus = null;
      return res;
    }
    if (this.expectedAuth && req.headers?.Authorization !== this.expectedAuth) {
      return { status: 401, headers: {}, body: 'Unauthorized' };
    }
    if (req.method === 'MKCOL') {
      if (this.dirs.has(path)) return { status: 405, headers: {}, body: '' };
      this.dirs.add(path);
      return { status: 201, headers: {}, body: '' };
    }
    if (req.method === 'GET') {
      const f = this.files.get(path);
      if (!f) return { status: 404, headers: {}, body: '' };
      return { status: 200, headers: { etag: f.etag, 'last-modified': f.modified }, body: f.body };
    }
    if (req.method === 'PUT') {
      if (!this.ignoreIfNoneMatch && req.headers?.['If-None-Match'] === '*' && this.files.has(path)) {
        return { status: 412, headers: {}, body: '' };
      }
      const etag = `W/"e-${this.nextEtag++}"`; // intentionally weak ETag (ADR-0008 target)
      const modified = 'Thu, 10 Dec 2026 12:00:00 GMT';
      this.files.set(path, { body: req.body ?? '', etag, modified });
      return { status: 201, headers: { etag, 'last-modified': modified }, body: '' };
    }
    if (req.method === 'DELETE') {
      if (!this.files.delete(path)) return { status: 404, headers: {}, body: '' };
      return { status: 204, headers: {}, body: '' };
    }
    if (req.method === 'PROPFIND') {
      if (!this.dirs.has(path)) return { status: 404, headers: {}, body: '' };
      const depth = req.headers?.Depth ?? '1';
      const prefix = path === '/' ? '/' : `${path}/`;
      const xmlRows: string[] = [
        `<d:response><d:href>${encodeURI(prefix)}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
      ];
      if (depth !== '0') {
        for (const d of this.dirs) {
          if (d === path || !d.startsWith(prefix)) continue;
          const rest = d.slice(prefix.length);
          if (rest.includes('/')) continue;
          xmlRows.push(
            `<d:response><d:href>${encodeURI(d + '/')}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>`,
          );
        }
        for (const [fp, meta] of this.files) {
          if (!fp.startsWith(prefix)) continue;
          const rest = fp.slice(prefix.length);
          if (rest.includes('/')) continue;
          const len = utf8Encode(meta.body).length;
          xmlRows.push(
            `<d:response><d:href>${encodeURI(fp)}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop><d:resourcetype/><d:getetag>${meta.etag.replace(/"/g, '&quot;')}</d:getetag><d:getlastmodified>${meta.modified}</d:getlastmodified><d:getcontentlength>${len}</d:getcontentlength></d:prop></d:propstat><d:propstat><d:status>HTTP/1.1 404 Not Found</d:status><d:prop><d:getcontenttype/></d:prop></d:propstat></d:response>`,
          );
        }
      }
      return { status: 207, headers: {}, body: `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${xmlRows.join('')}</d:multistatus>` };
    }
    return { status: 405, headers: {}, body: '' };
  }
}

function makeIdGen(prefix = 'id') {
  let n = 1;
  return () => `${prefix}-${n++}`;
}

function stepDelta(
  prev: AppState,
  next: AppState,
  meta: SyncMetadata,
  deviceId: string,
  nowMs: number,
): { state: AppState; meta: SyncMetadata } {
  return { state: next, meta: recordStateDelta(prev, next, meta, deviceId, nowMs).meta };
}

const ENDPOINT: WebDavEndpoint = {
  baseUrl: 'https://dav.example.com/dav/vault/',
  username: 'alice',
  password: 'app-password',
};
const cryptoPort = makeRuntimeCrypto();
const NOW_ISO = '2026-12-10T12:00:00.000Z';
const TODAY = '2026-12-10';
const NOW_MS = Date.parse(NOW_ISO);

async function prepareVault() {
  const dav = new MemoryWebDav();
  const deps = {
    http: dav, crypto: cryptoPort, nextId: makeIdGen('vault'),
    nowIso: () => NOW_ISO, nowMs: () => NOW_MS, pbkdf2Iterations: 10_000,
  };
  const state = createTask(createEmptyState(), { title: '原待办' }, NOW_ISO, TODAY, () => 't').state;
  const phone = await initializeRemoteVault({
    endpoint: ENDPOINT, deviceId: 'phone', deviceLabel: 'Phone', passphrase: null,
    localState: state, localMeta: null, deps,
  });
  if (!phone.ok) throw new Error(phone.message);
  const join = {
    endpoint: ENDPOINT, manifest: phone.binding.manifest, key: null, localMeta: null,
    deviceId: 'desk', deviceLabel: 'Desktop', resolution: 'merge' as const, localState: createEmptyState(), deps,
  };
  const sync = {
    binding: phone.binding, password: ENDPOINT.password, key: null, localDirty: false,
    localState: phone.state, localMeta: phone.meta, lastPublishedHlc: phone.lastPublishedHlc,
    deviceLabel: 'Phone', peerCache: phone.peerCache, deps,
  };
  dav.requests = [];
  return { dav, join, sync };
}

describe('HLC monotonicity & WebDAV PROPFIND XML parsing', () => {
  it('stays strictly monotonic even when local clock moves backward', () => {
    const c1 = tickHlc('', 5000, 'android-1');
    const c2 = tickHlc(c1, 4000, 'android-1');
    const c3 = receiveHlc(c2, tickHlc('', 9000, 'web-1'), 4000, 'android-1');
    expect(c2 > c1).toBe(true);
    expect(c3 > c2).toBe(true);
  });

  it('ignores self href and 404 propstats while parsing mixed XML namespace prefixes', () => {
    const xml = `
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:href>/dav/%E5%BE%85%E5%8A%9E/devices/</D:href>
          <D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop><D:resourcetype><D:collection /></D:resourcetype></D:prop></D:propstat>
        </D:response>
        <D:response>
          <D:href>https://example.com/dav/%E5%BE%85%E5%8A%9E/devices/device-a1.json</D:href>
          <D:propstat>
            <D:status>HTTP/1.1 200 OK</D:status>
            <D:prop><D:getetag>&quot;abc&quot;</D:getetag><D:getcontentlength>420</D:getcontentlength></D:prop>
          </D:propstat>
          <D:propstat>
            <D:status>HTTP/1.1 404 Not Found</D:status>
            <D:prop><D:getetag>wrong</D:getetag></D:prop>
          </D:propstat>
        </D:response>
      </D:multistatus>`;
    const rows = parsePropfindXml(xml, 'https://example.com/dav/待办/devices/');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'device-a1.json', etag: '"abc"', contentLength: 420, isCollection: false });
  });
});

describe('Field-group HLC merge, vectorClock conflict filtering, cycle break, and tombstones', () => {
  it('auto-merges disjoint field groups offline, flags only true concurrent edits, ignores sequential overwrites, and restores loser', () => {
    const id = makeIdGen('t');
    const empty = createEmptyState();
    const created = createTask(empty, { title: '买牛奶', status: 'active' }, NOW_ISO, TODAY, id);
    const taskId = created.task!.id;
    const baseA = stepDelta(empty, created.state, createEmptySyncMeta(), 'devA', NOW_MS);
    const payloadBaseA = buildDevicePayload(baseA.state, baseA.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION);

    // devB receives baseA
    const joinedB = mergeDevicePayloads({
      localState: createEmptyState(),
      localMeta: createEmptySyncMeta(),
      localDeviceId: 'devB',
      peers: [payloadBaseA],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 100,
      nextId: makeIdGen('cb'),
    });

    // Offline disjoint edits: Phone ticks done, Web adds a note.
    const aDone = stepDelta(
      baseA.state,
      toggleTaskDone(baseA.state, taskId, '2026-12-10T12:01:00.000Z').state,
      baseA.meta,
      'devA',
      NOW_MS + 60_000,
    );
    const bNote = stepDelta(
      joinedB.state,
      updateTask(joinedB.state, taskId, { note: '全脂 1L' }, '2026-12-10T12:02:00.000Z', TODAY),
      joinedB.meta,
      'devB',
      NOW_MS + 120_000,
    );

    const pA = buildDevicePayload(aDone.state, aDone.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION);
    const pB = buildDevicePayload(bNote.state, bNote.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION);

    const mAB = mergeDevicePayloads({
      localState: aDone.state,
      localMeta: aDone.meta,
      localDeviceId: 'devA',
      peers: [pB],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 180_000,
      nextId: makeIdGen('c1'),
    });
    const mBA = mergeDevicePayloads({
      localState: bNote.state,
      localMeta: bNote.meta,
      localDeviceId: 'devB',
      peers: [pA],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 180_000,
      nextId: makeIdGen('c2'),
    });
    expect(mAB.conflicts).toHaveLength(0);
    expect(mBA.conflicts).toHaveLength(0);
    expect(mAB.state.tasks[taskId]!.status).toBe('done');
    expect(mAB.state.tasks[taskId]!.note).toBe('全脂 1L');
    expect(mAB.state.tasks[taskId]!.rev).toBe(aDone.state.tasks[taskId]!.rev + 1);
    expect(mBA.state.tasks[taskId]!.status).toBe('done');
    expect(mBA.state.tasks[taskId]!.note).toBe('全脂 1L');

    // Sequential edit by devB after seeing devA must NOT emit a ConflictRecord on devA.
    const bSeq = stepDelta(
      mBA.state,
      updateTask(mBA.state, taskId, { title: '买燕麦奶' }, '2026-12-10T12:04:00.000Z', TODAY),
      mBA.meta,
      'devB',
      NOW_MS + 240_000,
    );
    const mSeq = mergeDevicePayloads({
      localState: mAB.state,
      localMeta: mAB.meta,
      localDeviceId: 'devA',
      peers: [buildDevicePayload(bSeq.state, bSeq.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 250_000,
      nextId: makeIdGen('c3'),
    });
    expect(mSeq.conflicts).toHaveLength(0);
    expect(mSeq.state.tasks[taskId]!.title).toBe('买燕麦奶');

    // True concurrent title edit on devA and devB -> deterministic winner + ConflictRecord + restore loser.
    const aConc = stepDelta(
      mSeq.state,
      updateTask(mSeq.state, taskId, { title: '买鲜奶' }, '2026-12-10T12:05:00.000Z', TODAY),
      mSeq.meta,
      'devA',
      NOW_MS + 300_000,
    );
    const bConc = stepDelta(
      bSeq.state,
      updateTask(bSeq.state, taskId, { title: '买豆奶' }, '2026-12-10T12:06:00.000Z', TODAY),
      bSeq.meta,
      'devB',
      NOW_MS + 360_000,
    );
    const mConc = mergeDevicePayloads({
      localState: aConc.state,
      localMeta: aConc.meta,
      localDeviceId: 'devA',
      peers: [buildDevicePayload(bConc.state, bConc.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 370_000,
      nextId: makeIdGen('c4'),
    });
    expect(mConc.state.tasks[taskId]!.title).toBe('买豆奶');
    expect(mConc.conflicts).toHaveLength(1);
    expect(mConc.conflicts[0]).toMatchObject({ fieldGroup: 'title', reason: 'concurrent-edit', loserValue: '买鲜奶' });

    const recolored = updateTask(mConc.state, taskId, { iconColor: '#55aabb' }, NOW_ISO, TODAY);
    const restored = restoreConflictLoser(recolored, mConc.conflicts[0]!, '2026-12-10T12:07:00.000Z');
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.state.tasks[taskId]!.title).toBe('买鲜奶');
      expect(restored.state.tasks[taskId]!.iconColor).toBe('#55AABB');
    }
  });

  it('syncs color-only changes and resets without disturbing concurrent notes or display settings', () => {
    const empty = createEmptyState();
    const tid = 'color-task';
    const created = createTask(empty, { title: 'Project', isList: true }, NOW_ISO, TODAY, () => tid);
    const base = stepDelta(empty, updateViewConfig(created.state, { theme: 'dark' }), createEmptySyncMeta(), 'devA', NOW_MS);
    const colorA = stepDelta(base.state, updateViewConfig(
      updateTask(base.state, tid, { iconColor: '#345baa' }, NOW_ISO, TODAY),
      { themeColor: '#cdcaca' },
    ), base.meta, 'devA', NOW_MS + 1_000);
    const noteB = stepDelta(base.state, updateViewConfig(
      updateTask(base.state, tid, { note: 'Offline note' }, NOW_ISO, TODAY),
      { showCompleted: false },
    ), base.meta, 'devB', NOW_MS + 2_000);

    const received = mergeDevicePayloads({
      localState: noteB.state,
      localMeta: noteB.meta,
      localDeviceId: 'devB',
      peers: [buildDevicePayload(colorA.state, colorA.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 3_000,
      nextId: makeIdGen('color-conflict'),
    });
    expect(received.conflicts).toEqual([]);
    expect(received.state.tasks[tid]).toMatchObject({ title: 'Project', iconColor: '#345BAA', note: 'Offline note' });
    expect(received.state.viewConfig).toMatchObject({ theme: 'dark', themeColor: '#CDCACA', showCompleted: false });

    const cleared = stepDelta(received.state, updateTask(received.state, tid, { iconColor: null }, NOW_ISO, TODAY), received.meta, 'devB', NOW_MS + 4_000);
    const roundTrip = mergeDevicePayloads({
      localState: colorA.state,
      localMeta: colorA.meta,
      localDeviceId: 'devA',
      peers: [buildDevicePayload(cleared.state, cleared.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 5_000,
      nextId: makeIdGen('reset-conflict'),
    });
    expect(roundTrip.conflicts).toEqual([]);
    expect(roundTrip.state.tasks[tid]).toMatchObject({ title: 'Project', iconColor: null, note: 'Offline note' });

    const renamed = stepDelta(colorA.state, updateTask(colorA.state, tid, { title: 'Renamed' }, NOW_ISO, TODAY), colorA.meta, 'devA', NOW_MS + 3_500);
    const concurrent = mergeDevicePayloads({
      localState: renamed.state,
      localMeta: renamed.meta,
      localDeviceId: 'devA',
      peers: [buildDevicePayload(cleared.state, cleared.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 5_000,
      nextId: makeIdGen('title-conflict'),
    });
    expect(concurrent.state.tasks[tid]).toMatchObject({ title: 'Project', iconColor: null });
    expect(concurrent.conflicts).toHaveLength(1);
    expect(concurrent.conflicts[0]?.fieldGroup).toBe('title');
    const restored = restoreConflictLoser(concurrent.state, concurrent.conflicts[0]!, NOW_ISO);
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.state.tasks[tid]).toMatchObject({ title: 'Renamed', iconColor: '#345BAA' });
  });

  it('converges identically across all merge orders when breaking concurrent reparenting cycles and preserves independent desktop/mobile nav slots', () => {
    const id = makeIdGen('n');
    let s = createEmptyState();
    const rA = createTask(s, { title: 'A', status: 'active' }, NOW_ISO, TODAY, id);
    s = rA.state;
    const rB = createTask(s, { title: 'B', status: 'active' }, NOW_ISO, TODAY, id);
    s = rB.state;
    const idA = rA.task!.id;
    const idB = rB.task!.id;
    const base = stepDelta(createEmptyState(), s, createEmptySyncMeta(), 'devA', NOW_MS);
    const basePayload = buildDevicePayload(base.state, base.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION);
    const onB = mergeDevicePayloads({
      localState: createEmptyState(),
      localMeta: createEmptySyncMeta(),
      localDeviceId: 'devB',
      peers: [basePayload],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 10,
      nextId: makeIdGen('x'),
    });

    // devA moves B under A (older); devB moves A under B (newer)
    const mvA = moveTask(base.state, idB, idA, {}, '2026-12-10T12:01:00.000Z');
    const mvB = moveTask(onB.state, idA, idB, {}, '2026-12-10T12:02:00.000Z');
    expect(mvA.ok && mvB.ok).toBe(true);
    const dA = stepDelta(base.state, mvA.ok ? mvA.state : base.state, base.meta, 'devA', NOW_MS + 10_000);
    const dB = stepDelta(onB.state, mvB.ok ? mvB.state : onB.state, onB.meta, 'devB', NOW_MS + 20_000);

    // Also update desktop nav on devB and mobile nav on devA independently.
    const dA2 = stepDelta(
      dA.state,
      updateViewConfig(dA.state, { nav: { ...dA.state.viewConfig.nav, mobile: dA.state.viewConfig.nav.mobile.slice(-1) } }),
      dA.meta,
      'devA',
      NOW_MS + 25_000,
    );
    const dB2 = stepDelta(
      dB.state,
      updateViewConfig(dB.state, { nav: { ...dB.state.viewConfig.nav, desktop: dB.state.viewConfig.nav.desktop.slice(-1) } }),
      dB.meta,
      'devB',
      NOW_MS + 26_000,
    );

    const pA = buildDevicePayload(dA2.state, dA2.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION);
    const pB = buildDevicePayload(dB2.state, dB2.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION);
    const fromA = mergeDevicePayloads({
      localState: dA2.state,
      localMeta: dA2.meta,
      localDeviceId: 'devA',
      peers: [pB],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 30_000,
      nextId: makeIdGen('cy1'),
    });
    const fromB = mergeDevicePayloads({
      localState: dB2.state,
      localMeta: dB2.meta,
      localDeviceId: 'devB',
      peers: [pA],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 30_000,
      nextId: makeIdGen('cy2'),
    });

    // Older move (B -> A) is deterministically detached to root on both devices.
    expect(fromA.state.tasks[idB]!.parentId).toBeNull();
    expect(fromA.state.tasks[idA]!.parentId).toBe(idB);
    expect(fromB.state.tasks[idB]!.parentId).toBeNull();
    expect(fromB.state.tasks[idA]!.parentId).toBe(idB);
    expect(fromA.conflicts.some((c) => c.reason === 'cycle-broken')).toBe(true);
    expect(fromA.state.viewConfig.nav.mobile).toHaveLength(1);
    expect(fromA.state.viewConfig.nav.desktop).toHaveLength(1);
    expect(fromB.state.viewConfig.nav.mobile).toHaveLength(1);
    expect(fromB.state.viewConfig.nav.desktop).toHaveLength(1);
  });

  it('prevents tombstone resurrection, enforces 90-day all-peer GC barrier, and suffixes concurrent duplicate tag names', () => {
    const id = makeIdGen('k');
    const created = createTask(createEmptyState(), { title: '机密', status: 'active' }, NOW_ISO, TODAY, id);
    const tid = created.task!.id;
    const baseA = stepDelta(createEmptyState(), created.state, createEmptySyncMeta(), 'devA', NOW_MS);
    const peerBase = buildDevicePayload(baseA.state, baseA.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION);
    const soft = softDeleteTask(baseA.state, tid, NOW_ISO);
    const purged = purgeTask(soft, tid);
    const deadA = stepDelta(baseA.state, purged, baseA.meta, 'devA', NOW_MS + 1_000);

    // devB edits the purged task offline with a much newer timestamp -> tombstone still dominates.
    const editedB = stepDelta(
      baseA.state,
      updateTask(baseA.state, tid, { title: '试图复活' }, '2026-12-11T00:00:00.000Z', TODAY),
      baseA.meta,
      'devB',
      NOW_MS + 40_000_000,
    );
    const merged = mergeDevicePayloads({
      localState: editedB.state,
      localMeta: editedB.meta,
      localDeviceId: 'devB',
      peers: [buildDevicePayload(deadA.state, deadA.meta, 'devA', 'Phone', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 41_000_000,
      nextId: makeIdGen('tm'),
    });
    expect(merged.state.tasks[tid]).toBeUndefined();
    expect(merged.meta.tombstones.tasks[tid]).toBeTruthy();

    // Tombstone NOT pruned while a peer is older than the tombstone even after 120 days.
    const futureMs = NOW_MS + 120 * 86_400_000;
    const held = pruneExpiredTombstones(merged.meta, 'devB', [{ deviceId: 'devA', syncedAt: NOW_ISO }], futureMs, 90);
    expect(held.prunedCount).toBe(0);
    // Pruned once every active peer has synced past the tombstone.
    const peerFreshIso = new Date(NOW_MS + 10_000).toISOString();
    const cleaned = pruneExpiredTombstones(merged.meta, 'devB', [{ deviceId: 'devA', syncedAt: peerFreshIso }], futureMs, 90);
    expect(cleaned.prunedCount).toBe(1);
    expect(cleaned.meta.tombstones.tasks[tid]).toBeUndefined();

    // Concurrent duplicate tag names with distinct UUIDs get deterministic suffix + conflict record.
    const tagA = createTag(createEmptyState(), '工作', null, NOW_ISO, () => 'tag-1');
    const tagB = createTag(createEmptyState(), '工作', null, NOW_ISO, () => 'tag-2');
    const mTagA = stepDelta(createEmptyState(), tagA.state, createEmptySyncMeta(), 'devA', NOW_MS + 10);
    const mTagB = stepDelta(createEmptyState(), tagB.state, createEmptySyncMeta(), 'devB', NOW_MS + 20);
    const mergedTags = mergeDevicePayloads({
      localState: mTagA.state,
      localMeta: mTagA.meta,
      localDeviceId: 'devA',
      peers: [buildDevicePayload(mTagB.state, mTagB.meta, 'devB', 'Web', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nowIso: NOW_ISO,
      nowMs: NOW_MS + 30,
      nextId: makeIdGen('tc'),
    });
    expect(mergedTags.state.tags['tag-1']!.name).toBe('工作');
    expect(mergedTags.state.tags['tag-2']!.name).toBe('工作 (冲突)');
    expect(mergedTags.conflicts.some((c) => c.reason === 'duplicate-tag-name')).toBe(true);
    expect(peerBase.deviceId).toBe('devA');
  });

  it('rebases edits made during a pull, even with clock skew, without reviving a purged row', () => {
    const empty = createEmptyState();
    const one = createTask(empty, { title: 'before' }, NOW_ISO, TODAY, () => 't').state;
    const before = createTask(one, { title: 'doomed' }, NOW_ISO, TODAY, () => 'gone').state;
    const base = stepDelta(empty, before, createEmptySyncMeta(), 'phone', NOW_MS);
    const remote = stepDelta(before, updateTask(before, 't', { title: 'peer', note: 'remote note' }, NOW_ISO, TODAY),
      base.meta, 'desk', NOW_MS + 60_000);
    const pending = mergeDevicePayloads({
      localState: before, localMeta: base.meta, localDeviceId: 'phone', nowIso: NOW_ISO, nowMs: NOW_MS,
      peers: [buildDevicePayload(remote.state, remote.meta, 'desk', 'Desktop', NOW_ISO, CURRENT_SCHEMA_VERSION)],
      nextId: makeIdGen(),
    });
    const latest = purgeTask(softDeleteTask(updateTask(before, 't', { title: 'local' }, NOW_ISO, TODAY), 'gone', NOW_ISO), 'gone');
    const delta = recordStateDelta(before, latest, base.meta, 'phone', NOW_MS + 10, true);
    const result = rebaseSyncResult(before, latest, delta.meta, pending, 'phone', NOW_ISO, makeIdGen());
    expect(result.state.tasks.t).toMatchObject({ title: 'local', note: 'remote note' });
    expect(result.state.tasks.gone).toBeUndefined();
    expect(result.meta.tombstones.tasks.gone).toBeTruthy();
    expect(result.conflicts[0]).toMatchObject({ fieldGroup: 'title', loserValue: 'peer' });
    expect(base.meta.taskClocks.gone).toBeTruthy();
    expect(base.meta.tombstones.tasks.gone).toBeUndefined();
  });

  it('merges independent view slots but never exports private subscription URLs', () => {
    const empty = createEmptyState();
    const a = stepDelta(empty, updateViewConfig(empty, {
      boardHideEmpty: true,
      icsSubscriptions: [{ id: 'feed', url: 'https://calendar.example/private', name: 'private', targetStatus: 'active',
        lastError: null, lastCount: 0, lastSyncedAt: null, enabled: true, parentId: null }],
    }), createEmptySyncMeta(), 'a', NOW_MS);
    const b = stepDelta(empty, updateViewConfig(empty, { trashRetentionDays: 90 }), createEmptySyncMeta(), 'b', NOW_MS);
    const payload = buildDevicePayload(a.state, a.meta, 'a', 'A', NOW_ISO, CURRENT_SCHEMA_VERSION);
    expect(payload.viewConfig.icsSubscriptions).toEqual([]);
    delete payload.viewClocks.boardHideEmpty; // Older v1 snapshot: value present without its own clock.
    const result = mergeDevicePayloads({
      localState: b.state, localMeta: b.meta, localDeviceId: 'b', peers: [payload],
      nowIso: NOW_ISO, nowMs: NOW_MS, nextId: makeIdGen(),
    });
    expect(result.state.viewConfig).toMatchObject({ boardHideEmpty: true, trashRetentionDays: 90 });
  });

  it('does not allow an old conflict record to recreate a deleted custom page', () => {
    const restored = restoreConflictLoser(createEmptyState(), {
      id: 'c', entityKind: 'custom-page', entityId: 'gone', entityTitle: 'gone', fieldGroup: 'customPage',
      createdAt: NOW_ISO, winnerClock: '', loserClock: '', loserDeviceId: 'a', reason: 'concurrent-edit',
      winnerValue: null, loserValue: { id: 'gone', title: 'gone', icon: 'view', sections: [] },
    }, NOW_ISO);
    expect(restored.ok).toBe(false);
  });
});

describe('WebDAV per-device-v1 orchestrator, E2EE, fail-closed integrity, and rekey', () => {
  it('rejects non-empty uninitialized folders, syncs across encrypted devices with 1-request idle checks, fails closed on wrong password or corrupted peer, and rekeys cleanly', async () => {
    const dav = new MemoryWebDav();
    let clockMs = NOW_MS;
    const deps = {
      http: dav,
      crypto: cryptoPort,
      nowIso: () => new Date(clockMs).toISOString(),
      nowMs: () => clockMs,
      nextId: makeIdGen('v'),
      pbkdf2Iterations: 10_000, // fast deterministic derivation strictly inside unit test
    };

    // Non-empty directory lacking vault.json -> fail-closed.
    dav.files.set('/dav/vault/unrelated.txt', { body: 'hi', etag: '"1"', modified: '' });
    const badInspect = await inspectRemoteVault(ENDPOINT, deps);
    expect(badInspect).toMatchObject({ ok: false, code: 'NON_EMPTY_UNINITIALIZED' });
    dav.files.clear();

    // Empty directory -> initialize with E2EE.
    const phoneCreated = createTask(createEmptyState(), { title: '手机任务', status: 'active', iconColor: '#ab2453' }, NOW_ISO, TODAY, () => 'task-p1');
    const initRes = await initializeRemoteVault({
      endpoint: ENDPOINT,
      localState: updateViewConfig(phoneCreated.state, { themeColor: '#cf7291' }),
      localMeta: null,
      deviceId: 'android-main',
      deviceLabel: 'Pixel 私密设备',
      passphrase: 'secret-passphrase',
      deps,
    });
    expect(initRes.ok).toBe(true);
    if (!initRes.ok) return;

    // Ciphertext must not leak readable task title or deviceLabel.
    const rawDeviceFile = dav.files.get('/dav/vault/devices/device-android-main.json')!.body;
    expect(rawDeviceFile).not.toContain('手机任务');
    expect(rawDeviceFile).not.toContain('Pixel 私密设备');

    // Wrong passphrase rejected before joining.
    const inspected = await inspectRemoteVault(ENDPOINT, deps);
    expect(inspected.ok && inspected.kind === 'vault').toBe(true);
    if (!inspected.ok || inspected.kind !== 'vault') return;
    const wrong = await unlockVaultWithPassphrase(inspected.manifest, 'wrong', cryptoPort);
    expect(wrong).toMatchObject({ ok: false, code: 'WRONG_PASSPHRASE' });

    const unlocked = await unlockVaultWithPassphrase(inspected.manifest, 'secret-passphrase', cryptoPort);
    expect(unlocked.ok).toBe(true);
    if (!unlocked.ok) return;

    // Web joins with its own task via merge.
    clockMs += 5_000;
    const webCreated = createTask(createEmptyState(), { title: '网页任务', status: 'active' }, deps.nowIso(), TODAY, () => 'task-w1');
    const joinRes = await joinRemoteVault({
      endpoint: ENDPOINT,
      manifest: inspected.manifest,
      key: unlocked.key,
      localState: webCreated.state,
      localMeta: null,
      deviceId: 'web-desk',
      deviceLabel: 'Desktop Web',
      resolution: 'merge',
      deps,
    });
    expect(joinRes.ok).toBe(true);
    if (!joinRes.ok) return;
    expect(Object.keys(joinRes.state.tasks).sort()).toEqual(['task-p1', 'task-w1']);
    expect(joinRes.state.tasks['task-p1']?.iconColor).toBe('#AB2453');
    expect(joinRes.state.viewConfig.themeColor).toBe('#CF7291');

    // Phone pulls Web's snapshot.
    clockMs += 5_000;
    const phonePull = await syncOnce({
      binding: initRes.binding,
      password: ENDPOINT.password,
      key: initRes.key,
      localState: initRes.state,
      localMeta: initRes.meta,
      localDirty: false,
      lastPublishedHlc: initRes.lastPublishedHlc,
      deviceLabel: 'Pixel 私密设备',
      peerCache: initRes.peerCache,
      deps,
    });
    expect(phonePull.ok).toBe(true);
    if (!phonePull.ok) return;
    expect(Object.keys(phonePull.state.tasks).sort()).toEqual(['task-p1', 'task-w1']);

    // Idle sync check must issue strictly ONE PROPFIND request.
    dav.requests = [];
    const idle = await syncOnce({
      binding: initRes.binding,
      password: ENDPOINT.password,
      key: initRes.key,
      localState: phonePull.state,
      localMeta: phonePull.meta,
      localDirty: false,
      lastPublishedHlc: phonePull.lastPublishedHlc,
      deviceLabel: 'Pixel 私密设备',
      peerCache: phonePull.peerCache,
      deps,
    });
    expect(idle.ok).toBe(true);
    expect(dav.requests).toEqual([{ method: 'PROPFIND', path: '/dav/vault/devices' }]);

    // Corrupt peer snapshot -> entire sync aborts fail-closed naming the peer.
    const savedWeb = dav.files.get('/dav/vault/devices/device-web-desk.json')!;
    dav.files.set('/dav/vault/devices/device-web-desk.json', { body: '{"truncated":', etag: 'W/"bad"', modified: '' });
    const corrupt = await syncOnce({
      binding: initRes.binding,
      password: ENDPOINT.password,
      key: initRes.key,
      localState: phonePull.state,
      localMeta: phonePull.meta,
      localDirty: false,
      lastPublishedHlc: phonePull.lastPublishedHlc,
      deviceLabel: 'Pixel 私密设备',
      peerCache: phonePull.peerCache,
      deps,
    });
    expect(corrupt).toMatchObject({ ok: false, code: 'INVALID_ENVELOPE', peerDeviceId: 'web-desk' });
    dav.files.set('/dav/vault/devices/device-web-desk.json', savedWeb);

    // Rate limit 429 parses Retry-After header and surfaces RATE_LIMITED.
    dav.forceStatus = { status: 429, headers: { 'Retry-After': '45' } };
    const limited = await syncOnce({
      binding: initRes.binding,
      password: ENDPOINT.password,
      key: initRes.key,
      localState: phonePull.state,
      localMeta: phonePull.meta,
      localDirty: false,
      lastPublishedHlc: phonePull.lastPublishedHlc,
      deviceLabel: 'Pixel 私密设备',
      peerCache: phonePull.peerCache,
      deps,
    });
    expect(limited).toMatchObject({ ok: false, code: 'RATE_LIMITED', retryAfterMs: 45_000 });
    expect(parseRetryAfterMs('12', clockMs)).toBe(12_000);
    expect(computeRateLimitBackoffMs(1)).toBe(30_000);
    expect(computeRateLimitBackoffMs(4)).toBe(300_000);
    expect(isPeerStale('2026-10-01T00:00:00.000Z', NOW_MS)).toBe(true);

    // Rekey to plaintext rotates vaultId and deletes old peer snapshot so stale device fails closed.
    const rekeyed = await rekeyRemoteVault({
      binding: initRes.binding,
      password: ENDPOINT.password,
      currentKey: initRes.key,
      newPassphrase: null,
      localState: phonePull.state,
      localMeta: phonePull.meta,
      deviceLabel: 'Pixel 私密设备',
      deps,
    });
    expect(rekeyed.ok).toBe(true);
    if (!rekeyed.ok) return;
    expect(rekeyed.binding.manifest.vaultId).not.toBe(initRes.binding.manifest.vaultId);
    expect(dav.files.has('/dav/vault/devices/device-web-desk.json')).toBe(false);

    const webStale = await syncOnce({
      binding: joinRes.binding,
      password: ENDPOINT.password,
      key: joinRes.key,
      localState: joinRes.state,
      localMeta: joinRes.meta,
      localDirty: false,
      lastPublishedHlc: joinRes.lastPublishedHlc,
      deviceLabel: 'Desktop Web',
      peerCache: joinRes.peerCache,
      verifyManifest: true,
      deps,
    });
    expect(webStale).toMatchObject({ ok: false, code: 'VAULT_MISMATCH' });

    // Force-remove a damaged dead peer snapshot succeeds cleanly.
    dav.files.set('/dav/vault/devices/device-dead.json', { body: 'broken', etag: '"d"', modified: '' });
    const removed = await removeRemotePeer({
      binding: rekeyed.binding,
      password: ENDPOINT.password,
      key: null,
      peerDeviceId: 'dead',
      localState: rekeyed.state,
      localMeta: rekeyed.meta,
      deviceLabel: 'Pixel 私密设备',
      peerCache: {},
      forceCorrupt: true,
      deps,
    });
    expect(removed.ok).toBe(true);
    expect(dav.files.has('/dav/vault/devices/device-dead.json')).toBe(false);
  });

  it('detects concurrent vault initialization on weak servers ignoring If-None-Match', async () => {
    const dav = new MemoryWebDav();
    dav.ignoreIfNoneMatch = true;
    const origRequest = dav.request.bind(dav);
    dav.request = async (req) => {
      const res = await origRequest(req);
      if (req.method === 'PUT' && req.url.endsWith('/vault.json')) {
        const other = JSON.parse(req.body ?? '{}') as Record<string, unknown>;
        other.vaultId = 'winner-other-device';
        dav.files.set('/dav/vault/vault.json', { body: JSON.stringify(other), etag: '"x"', modified: '' });
      }
      return res;
    };
    const res = await initializeRemoteVault({
      endpoint: ENDPOINT,
      localState: createEmptyState(),
      localMeta: null,
      deviceId: 'loser',
      deviceLabel: 'Loser',
      passphrase: null,
      deps: { http: dav, crypto: cryptoPort, nowIso: () => NOW_ISO, nowMs: () => NOW_MS, nextId: makeIdGen('ci') },
    });
    expect(res).toMatchObject({ ok: false, code: 'CONCURRENT_INIT' });
  });

  it('restores from the only remote snapshot even when it belongs to the same local device', async () => {
    const { join } = await prepareVault();
    const restored = await joinRemoteVault({ ...join, deviceId: 'phone', resolution: 'remote-overwrite' });
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.state.tasks.t?.title).toBe('原待办');
    expect(restored.peerCache.phone).toBeUndefined();
  });

  it('stops republishing once two peers have converged', async () => {
    const { join, sync, dav } = await prepareVault();
    const desktop = await joinRemoteVault({ ...join, localState: updateViewConfig(join.localState, { theme: 'dark' }) });
    if (!desktop.ok) throw new Error(desktop.message);
    const first = await syncOnce(sync);
    if (!first.ok) throw new Error(first.message);
    expect(first.state.viewConfig.theme).toBe('dark');
    dav.requests = [];
    const second = await syncOnce({
      ...sync, binding: desktop.binding, localMeta: desktop.meta, localState: desktop.state,
      lastPublishedHlc: desktop.lastPublishedHlc, peerCache: desktop.peerCache,
    });
    expect(second).toMatchObject({ ok: true, pushed: false });
    expect(dav.requests.some((r) => r.method === 'PUT')).toBe(false);
  });

  it('holds an expired tombstone while another snapshot still contains the task despite a later syncedAt', async () => {
    const { join, sync } = await prepareVault();
    const future = NOW_MS + 120 * 86_400_000;
    const deps = { ...join.deps, nowMs: () => future, nowIso: () => new Date(future).toISOString() };
    const desktop = await joinRemoteVault({ ...join, deps });
    if (!desktop.ok) throw new Error(desktop.message);
    const deleted = purgeTask(softDeleteTask(sync.localState, 't', NOW_ISO), 't');
    const tombstone = recordStateDelta(sync.localState, deleted, sync.localMeta, 'phone', NOW_MS + 1);
    const result = await syncOnce({ ...sync, localState: deleted, localMeta: tombstone.meta, localDirty: true, deps });
    if (!result.ok) throw new Error(result.message);
    expect(result.meta.tombstones.tasks.t).toBe(tombstone.meta.tombstones.tasks.t);
    const pulled = await syncOnce({
      ...sync, binding: desktop.binding, localMeta: desktop.meta, localState: desktop.state,
      peerCache: desktop.peerCache, lastPublishedHlc: desktop.lastPublishedHlc, deps,
    });
    if (!pulled.ok) throw new Error(pulled.message);
    expect(pulled.state.tasks.t).toBeUndefined();
  });

  it('refuses stale automatic writes, key changes and cleanup after a vault replacement', async () => {
    const { sync, dav } = await prepareVault();
    dav.files.get('/dav/vault/vault.json')!.body = JSON.stringify({ ...sync.binding.manifest, vaultId: 'other' });
    const stale = { ok: false, code: 'VAULT_MISMATCH' };
    expect(await syncOnce({ ...sync, localDirty: true })).toMatchObject(stale);
    expect(await rekeyRemoteVault({ ...sync, currentKey: null, newPassphrase: null })).toMatchObject(stale);
    expect(await removeRemotePeer({ ...sync, peerDeviceId: 'dead', forceCorrupt: true })).toMatchObject(stale);
    expect(dav.requests.some((r) => r.method === 'PUT' || r.method === 'DELETE')).toBe(false);
  });

  it('rejects incomplete or denied multistatus responses instead of initializing an empty vault', async () => {
    const { dav, sync } = await prepareVault();
    for (const body of ['<multistatus><response>',
      '<multistatus><response><href>/dav/vault/</href><status>HTTP/1.1 403 Forbidden</status></response></multistatus>']) {
      dav.request = async () => ({ status: 207, body, headers: {} });
      expect(await inspectRemoteVault(ENDPOINT, sync.deps)).toMatchObject({ ok: false, code: 'HTTP_ERROR' });
    }
  });

  it('does not treat a 207 PUT as success or a repaired peer as a corrupt file', async () => {
    const { join, sync, dav } = await prepareVault();
    const peer = await joinRemoteVault(join);
    if (!peer.ok) throw new Error(peer.message);
    expect((await removeRemotePeer({ ...sync, peerDeviceId: 'desk', forceCorrupt: true })).ok).toBe(false);
    expect((await removeRemotePeer({ ...sync, peerDeviceId: 'phone' })).ok).toBe(false);
    const request = dav.request.bind(dav);
    dav.request = async (req) => req.method === 'PUT'
      ? { status: 207, headers: {}, body: '<multistatus/>' } : request(req);
    expect(await removeRemotePeer({ ...sync, peerDeviceId: 'desk' })).toMatchObject({ ok: false, code: 'HTTP_ERROR' });
    expect(dav.files.has('/dav/vault/devices/device-desk.json')).toBe(true);
    expect(dav.files.has('/dav/vault/devices/device-phone.json')).toBe(true);
  });

  it('preserves the newer peer snapshot if the retiring device writes during our PUT', async () => {
    const { dav, join, sync } = await prepareVault();
    const peer = await joinRemoteVault(join);
    if (!peer.ok) throw new Error(peer.message);
    const edited = updateTask(peer.state, 't', { note: 'late edit' }, NOW_ISO, TODAY);
    const delta = recordStateDelta(peer.state, edited, peer.meta, 'desk', NOW_MS + 1);
    const body = await sealDeviceEnvelope({
      manifest: peer.binding.manifest, key: null, deviceId: 'desk', exportedAt: NOW_ISO, crypto: cryptoPort,
      payload: buildDevicePayload(edited, delta.meta, 'desk', 'Desktop', NOW_ISO, CURRENT_SCHEMA_VERSION),
    });
    const file = '/dav/vault/devices/device-desk.json';
    const request = dav.request.bind(dav);
    dav.request = async (req) => {
      const response = await request(req);
      if (req.method === 'PUT') dav.files.get(file)!.body = body;
      return response;
    };
    expect((await removeRemotePeer({ ...sync, peerDeviceId: 'desk' })).ok).toBe(false);
    expect(dav.files.get(file)?.body).toBe(body);
  });

  it('blocks a checksummed but malformed timestamp rather than substituting the current time for GC', async () => {
    const { dav, sync } = await prepareVault();
    const payload = buildDevicePayload(sync.localState, sync.localMeta, 'desk', 'Desk', '', CURRENT_SCHEMA_VERSION);
    const body = await sealDeviceEnvelope({
      manifest: sync.binding.manifest, key: null, deviceId: 'desk', payload, exportedAt: NOW_ISO, crypto: cryptoPort,
    });
    dav.files.set('/dav/vault/devices/device-desk.json', { body, etag: '"broken"', modified: '' });
    expect(await syncOnce({ ...sync, localDirty: true })).toMatchObject({ ok: false, code: 'INVALID_ENVELOPE' });
    expect(dav.requests.some((r) => r.method === 'PUT')).toBe(false);
  });
});

describe('RFC 5545 .ics import/export, .csv export, and .md export', () => {
  it('imports VTODO/VEVENT with line unfolding, RELATED-TO hierarchy, dedup on (UID, RECURRENCE-ID), warns on dateless VEVENT, and exports round-trip formats', () => {
    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VTODO',
      'UID:parent-1',
      'SUMMARY:发布 ',
      ' M3a 版本',
      'PRIORITY:4',
      'CATEGORIES:版本,工程',
      'DUE;VALUE=DATE:20261220',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:child-1',
      'RELATED-TO:parent-1',
      'SUMMARY:编写同步单测',
      'STATUS:COMPLETED',
      'END:VTODO',
      'BEGIN:VEVENT',
      'UID:ev-allday',
      'SUMMARY:线下评审',
      'DTSTART;VALUE=DATE:20261215',
      'DTEND;VALUE=DATE:20261217',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:ev-nodate',
      'SUMMARY:无日期异常日程',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const id = makeIdGen('ics');
    const preview1 = previewIcsImport(sampleIcs, createEmptyState());
    expect(preview1).toMatchObject({ totalFound: 4, toCreate: 4, toUpdate: 0, linkedChildren: 1 });
    expect(preview1.warnings).toHaveLength(1);
    expect(preview1.warnings[0]!.summary).toBe('无日期异常日程');

    const imported = applyIcsImport(createEmptyState(), sampleIcs, NOW_ISO, id);
    const parent = Object.values(imported.state.tasks).find((t) => t.externalIcsUid === 'parent-1')!;
    const child = Object.values(imported.state.tasks).find((t) => t.externalIcsUid === 'child-1')!;
    const ev = Object.values(imported.state.tasks).find((t) => t.externalIcsUid === 'ev-allday')!;
    const nodate = Object.values(imported.state.tasks).find((t) => t.externalIcsUid === 'ev-nodate')!;
    expect(parent.title).toBe('发布 M3a 版本');
    expect(parent.priority).toBe('high');
    expect(child.parentId).toBe(parent.id);
    expect(child.status).toBe('done');
    expect(ev.scheduledAt).toBe('2026-12-15');
    expect(ev.scheduledEndAt).toBe('2026-12-16'); // exclusive DTEND adjusted -1 day
    expect(nodate.scheduledAt).toBeNull(); // never fabricated

    // Re-importing updates rather than duplicating.
    const preview2 = previewIcsImport(sampleIcs, imported.state);
    expect(preview2).toMatchObject({ toCreate: 0, toUpdate: 4 });
    const reimported = applyIcsImport(imported.state, sampleIcs, NOW_ISO, id);
    expect(Object.keys(reimported.state.tasks)).toHaveLength(4);

    // Export ICS (VTODO / VEVENT), CSV, and Markdown cleanly.
    const vtodoIcs = exportIcs(imported.state, 'vtodo', NOW_ISO);
    expect(vtodoIcs).toContain('RELATED-TO;RELTYPE=PARENT:parent-1');
    const veventIcs = exportIcs(imported.state, 'vevent', NOW_ISO);
    expect(veventIcs).toContain('DTEND;VALUE=DATE:20261217');
    expect(veventIcs).not.toContain('无日期异常日程');

    const csv = exportCsv(imported.state);
    expect(csv.startsWith('\uFEFFid,parentId,path,title')).toBe(true);
    expect(csv).toContain('编写同步单测');

    const md = exportMarkdown(imported.state);
    expect(md).toContain('- [ ] 发布 M3a 版本');
    expect(md).toContain('  - [x] 编写同步单测');
  });
});
