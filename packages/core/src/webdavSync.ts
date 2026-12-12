import { hlcWallMs, sanitizeDeviceId } from './hlc';
import type { CryptoPort, HttpPort, HttpResponse, IdGenerator, SymmetricKeyHandle } from './ports';
import {
  base64Encode,
  createVaultManifest,
  openDeviceEnvelope,
  parseVaultManifest,
  sealDeviceEnvelope,
  utf8Encode,
  verifyVaultKey,
} from './syncCrypto';
import {
  buildDevicePayload,
  createEmptySyncMeta,
  deepEqual,
  ensureSyncMetadata,
  mergeDevicePayloads,
  pruneExpiredTombstones,
} from './syncMerge';
import { createEmptyState } from './tree';
import {
  CURRENT_SCHEMA_VERSION,
  type AppState,
  type BindInspectionResult,
  type ConflictRecord,
  type DevicePayload,
  type FirstBindResolution,
  type HlcString,
  type PeerCacheEntry,
  type RemoteFileMeta,
  type SyncBinding,
  type SyncError,
  type SyncMetadata,
  type VaultManifest,
  type WebDavEndpoint,
} from './types';
import { parsePropfindXml } from './webdavXml';

const VAULT_FILE = 'vault.json';
const DEVICES_DIR = 'devices';
const DEVICE_FILE_RE = /^device-([A-Za-z0-9_-]+)\.json$/;
const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/>' +
  '</d:prop></d:propfind>';

export const SYNC_WRITE_DEBOUNCE_MS = 8_000;
export const SYNC_FOREGROUND_COOLDOWN_MS = 60_000;
export const STALE_PEER_DAYS = 30;
export const TOMBSTONE_RETENTION_DAYS = 90;
const BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000] as const;

export interface WebDavSyncDeps {
  http: HttpPort;
  crypto: CryptoPort;
  nowIso: () => string;
  nowMs: () => number;
  nextId: IdGenerator;
  /** Optional override for PBKDF2 iterations (defaults to PBKDF2_ITERATIONS = 600,000). */
  pbkdf2Iterations?: number;
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function deviceFileName(deviceId: string): string {
  return `device-${sanitizeDeviceId(deviceId)}.json`;
}

export function parseDeviceIdFromFileName(name: string): string | null {
  const m = DEVICE_FILE_RE.exec(name);
  return m ? m[1]! : null;
}

function buildAuthHeaders(endpoint: Pick<WebDavEndpoint, 'username' | 'password'>): Record<string, string> {
  if (!endpoint.username && !endpoint.password) return {};
  const token = base64Encode(utf8Encode(`${endpoint.username}:${endpoint.password}`));
  return { Authorization: `Basic ${token}` };
}

function getHeader(headers: Record<string, string>, name: string): string | null {
  const needle = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === needle) return v;
  }
  return null;
}

/** Parses an HTTP `Retry-After` value (integer seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(raw: string | null, nowMs: number): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(1_000, Number(trimmed) * 1_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(1_000, dateMs - nowMs);
  }
  return undefined;
}

export function computeRateLimitBackoffMs(consecutiveHits: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(3_600_000, Math.max(5_000, Math.ceil(retryAfterMs)));
  }
  const idx = Math.max(0, Math.min(BACKOFF_STEPS_MS.length - 1, consecutiveHits - 1));
  return BACKOFF_STEPS_MS[idx]!;
}

export function isPeerStale(lastSyncedAt: string, nowMs: number, thresholdDays = STALE_PEER_DAYS): boolean {
  const parsed = Date.parse(lastSyncedAt);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed > thresholdDays * 86_400_000;
}

function mapHttpError(res: HttpResponse, nowMs: number, context: string): SyncError {
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      code: 'AUTH_FAILED',
      status: res.status,
      message: `${context}：WebDAV 认证失败（HTTP ${res.status}），请检查账号与应用密码。`,
    };
  }
  if (res.status === 429 || res.status === 503) {
    const retryAfterMs = parseRetryAfterMs(getHeader(res.headers, 'retry-after'), nowMs);
    return {
      ok: false,
      code: 'RATE_LIMITED',
      status: res.status,
      retryAfterMs,
      message: `${context}：服务端限流或暂时不可用（HTTP ${res.status}），已暂停自动同步。`,
    };
  }
  if (res.status === 404) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      status: 404,
      message: `${context}：远端路径不存在（HTTP 404）。`,
    };
  }
  return {
    ok: false,
    code: 'HTTP_ERROR',
    status: res.status,
    message: `${context}：远端返回异常状态 HTTP ${res.status}。`,
  };
}

async function safeRequest(
  http: HttpPort,
  method: 'GET' | 'PUT' | 'DELETE' | 'MKCOL' | 'PROPFIND',
  url: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ ok: true; res: HttpResponse } | SyncError> {
  try {
    const res = await http.request({ method, url, headers, body });
    return { ok: true, res };
  } catch {
    return {
      ok: false,
      code: 'NETWORK',
      message: '无法连接 WebDAV 服务器；在浏览器直连时也可能是服务端未放行 CORS。',
    };
  }
}

async function propfindDir(
  endpoint: WebDavEndpoint,
  dirUrl: string,
  deps: WebDavSyncDeps,
  depth: '0' | '1' = '1',
): Promise<{ ok: true; entries: RemoteFileMeta[] } | SyncError> {
  const url = dirUrl.endsWith('/') ? dirUrl : `${dirUrl}/`;
  const req = await safeRequest(
    deps.http,
    'PROPFIND',
    url,
    {
      ...buildAuthHeaders(endpoint),
      Depth: depth,
      'Content-Type': 'application/xml; charset=utf-8',
    },
    PROPFIND_BODY,
  );
  if (!req.ok) return req;
  if (req.res.status === 207) {
    try {
      return { ok: true, entries: parsePropfindXml(req.res.body, url) };
    } catch {
      return { ok: false, code: 'HTTP_ERROR', status: 207, message: 'WebDAV 目录响应不完整或包含失败项，已暂停同步。' };
    }
  }
  return mapHttpError(req.res, deps.nowMs(), '列举远端目录失败');
}

async function ensureCollection(
  endpoint: WebDavEndpoint,
  dirUrl: string,
  deps: WebDavSyncDeps,
): Promise<{ ok: true } | SyncError> {
  const url = dirUrl.endsWith('/') ? dirUrl : `${dirUrl}/`;
  const req = await safeRequest(deps.http, 'MKCOL', url, buildAuthHeaders(endpoint));
  if (!req.ok) return req;
  if (req.res.status === 200 || req.res.status === 201 || req.res.status === 204 || req.res.status === 405) {
    return { ok: true };
  }
  if (req.res.status === 301 || req.res.status === 302 || req.res.status === 409) {
    const probe = await propfindDir(endpoint, url, deps, '0');
    return probe.ok ? { ok: true } : probe;
  }
  return mapHttpError(req.res, deps.nowMs(), '创建远端目录失败');
}

async function fetchManifest(
  endpoint: WebDavEndpoint,
  deps: WebDavSyncDeps,
): Promise<{ ok: true; manifest: VaultManifest } | SyncError> {
  const url = `${normalizeBaseUrl(endpoint.baseUrl)}/${VAULT_FILE}`;
  const req = await safeRequest(deps.http, 'GET', url, buildAuthHeaders(endpoint));
  if (!req.ok) return req;
  if (req.res.status === 200) {
    return parseVaultManifest(req.res.body);
  }
  return mapHttpError(req.res, deps.nowMs(), '读取 vault.json 失败');
}

async function verifyRemoteManifest(endpoint: WebDavEndpoint, expected: VaultManifest, deps: WebDavSyncDeps): Promise<SyncError | null> {
  const current = await fetchManifest(endpoint, deps);
  if (!current.ok) return current;
  if (current.manifest.vaultId !== expected.vaultId || !deepEqual(current.manifest.encryption, expected.encryption)) {
    return { ok: false, code: 'VAULT_MISMATCH', message: '远端仓库或加密设置已变更，请断开后重新绑定。' };
  }
  return null;
}

function completedWrite(res: HttpResponse): boolean {
  // A 202 is not durable; a 207 can contain failed writes. Login pages
  // returned by a redirecting proxy are not a successful DAV update either.
  return res.status === 201 || res.status === 204 ||
    (res.status === 200 && !/text\/html/i.test(getHeader(res.headers, 'content-type') ?? ''));
}

function sameRemoteFingerprint(file: RemoteFileMeta, cached: PeerCacheEntry | undefined): boolean {
  if (!cached) return false;
  if (file.etag !== cached.etag || file.lastModified !== cached.lastModified || file.contentLength !== cached.contentLength) {
    return false;
  }
  return file.etag !== null || (file.lastModified !== null && file.contentLength !== null);
}

function filterDeviceFiles(entries: readonly RemoteFileMeta[]): Array<{ file: RemoteFileMeta; deviceId: string }> {
  const list: Array<{ file: RemoteFileMeta; deviceId: string }> = [];
  for (const file of entries) {
    if (file.isCollection) continue;
    const deviceId = parseDeviceIdFromFileName(file.name);
    if (deviceId) list.push({ file, deviceId });
  }
  return list;
}

async function fetchAndOpenPeers(
  endpoint: WebDavEndpoint,
  manifest: VaultManifest,
  key: SymmetricKeyHandle | null,
  targets: ReadonlyArray<{ file: RemoteFileMeta; deviceId: string }>,
  existingCache: Readonly<Record<string, PeerCacheEntry>>,
  deps: WebDavSyncDeps,
  retainBodies = false,
): Promise<{
  ok: true;
  payloads: DevicePayload[];
  updatedCache: Record<string, PeerCacheEntry>;
  bodies: Map<string, string>;
} | SyncError> {
  const bodies = new Map<string, string>();
  const base = normalizeBaseUrl(endpoint.baseUrl);
  const payloads: DevicePayload[] = [];
  const updatedCache: Record<string, PeerCacheEntry> = {};

  for (const { file, deviceId } of targets) {
    if (Object.hasOwn(Object.prototype, deviceId)) {
      return { ok: false, code: 'INVALID_ENVELOPE', message: '设备编号无效。' };
    }
    const url = `${base}/${DEVICES_DIR}/${file.name}`;
    const req = await safeRequest(deps.http, 'GET', url, buildAuthHeaders(endpoint));
    if (!req.ok) return { ...req, peerDeviceId: deviceId };
    if (req.res.status !== 200 || /text\/html/i.test(getHeader(req.res.headers, 'content-type') ?? '')) {
      return { ...mapHttpError(req.res, deps.nowMs(), `读取设备 ${deviceId} 快照失败`), peerDeviceId: deviceId };
    }
    const opened = await openDeviceEnvelope({
      rawText: req.res.body,
      manifest,
      expectedDeviceId: deviceId,
      key,
      crypto: deps.crypto,
    });
    if (!opened.ok) {
      const knownLabel = existingCache[deviceId]?.deviceLabel;
      const hint = knownLabel && knownLabel !== deviceId ? `（${knownLabel}）` : '';
      return { ...opened, message: `${opened.message}${hint}` };
    }
    const etag = getHeader(req.res.headers, 'etag') ?? file.etag;
    const lastModified = getHeader(req.res.headers, 'last-modified') ?? file.lastModified;
    if (retainBodies) bodies.set(deviceId, req.res.body);
    payloads.push(opened.payload);
    updatedCache[deviceId] = {
      deviceId,
      fileName: file.name,
      etag,
      lastModified,
      contentLength: file.contentLength,
      deviceLabel: opened.payload.deviceLabel,
      lastSyncedAt: opened.payload.syncedAt,
    };
  }

  return { ok: true, payloads, updatedCache, bodies };
}

async function prepareSelfSnapshot(
  manifest: VaultManifest,
  key: SymmetricKeyHandle | null,
  deviceId: string,
  deviceLabel: string,
  state: AppState,
  meta: SyncMetadata,
  deps: WebDavSyncDeps,
): Promise<{ syncedAt: string; body: string }> {
  const syncedAt = deps.nowIso();
  const payload = buildDevicePayload(state, meta, deviceId, deviceLabel, syncedAt, CURRENT_SCHEMA_VERSION);
  const body = await sealDeviceEnvelope({
    manifest,
    deviceId: sanitizeDeviceId(deviceId),
    exportedAt: syncedAt,
    payload,
    key,
    crypto: deps.crypto,
  });
  return { syncedAt, body };
}

async function publishSelfSnapshot(
  endpoint: WebDavEndpoint,
  deviceId: string,
  snapshot: { syncedAt: string; body: string },
  deps: WebDavSyncDeps,
): Promise<{ ok: true; syncedAt: string } | SyncError> {
  const { syncedAt, body } = snapshot;
  const url = `${normalizeBaseUrl(endpoint.baseUrl)}/${DEVICES_DIR}/${deviceFileName(deviceId)}`;
  const req = await safeRequest(
    deps.http,
    'PUT',
    url,
    {
      ...buildAuthHeaders(endpoint),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body,
  );
  if (!req.ok) return req;
  if (completedWrite(req.res)) {
    return { ok: true, syncedAt };
  }
  return mapHttpError(req.res, deps.nowMs(), '上传本机快照失败');
}

/** Do not retire a newer snapshot than the one we merged or inspected. */
async function deleteUnchangedPeer(
  endpoint: WebDavEndpoint, peerId: string, previousBody: string, deps: WebDavSyncDeps,
): Promise<SyncError | null> {
  const url = `${normalizeBaseUrl(endpoint.baseUrl)}/${DEVICES_DIR}/${deviceFileName(peerId)}`;
  const headers = buildAuthHeaders(endpoint);
  const latest = await safeRequest(deps.http, 'GET', url, headers);
  if (!latest.ok) return latest;
  if (latest.res.status === 404) return null;
  if (latest.res.status !== 200) return mapHttpError(latest.res, deps.nowMs(), `复查设备 ${peerId} 失败`);
  if (latest.res.body !== previousBody) {
    return { ok: false, code: 'HTTP_ERROR', message: `设备 ${peerId} 正在更新，已停止删除。请重新同步。` };
  }
  const etag = getHeader(latest.res.headers, 'etag');
  if (etag?.startsWith('"')) headers['If-Match'] = etag;
  const del = await safeRequest(deps.http, 'DELETE', url, headers);
  if (!del.ok) return del;
  if (del.res.status === 404 || (del.res.status !== 201 && completedWrite(del.res))) return null;
  return mapHttpError(del.res, deps.nowMs(), `删除旧设备快照 ${peerId} 失败`);
}

export function isCorruptPeerError(err: SyncError): boolean {
  return err.code === 'INVALID_ENVELOPE' || err.code === 'CHECKSUM_MISMATCH' || err.code === 'DECRYPT_FAILED';
}

/**
 * Inspects `<baseUrl>/` before binding. Rejects non-empty directories lacking `vault.json`
 * so unrelated WebDAV folders are never touched.
 */
export async function inspectRemoteVault(
  endpoint: WebDavEndpoint,
  deps: WebDavSyncDeps,
): Promise<BindInspectionResult> {
  const base = normalizeBaseUrl(endpoint.baseUrl);
  if (!base) {
    return { ok: false, code: 'INVALID_MANIFEST', message: '请输入 WebDAV 目录地址。' };
  }
  const listing = await propfindDir(endpoint, base, deps, '1');
  if (!listing.ok) return listing;

  if (listing.entries.length === 0) {
    return { ok: true, kind: 'empty' };
  }

  const hasVault = listing.entries.some((e) => !e.isCollection && e.name === VAULT_FILE);
  if (!hasVault) {
    return {
      ok: false,
      code: 'NON_EMPTY_UNINITIALIZED',
      message: `远端目录非空且不含 ${VAULT_FILE}，为避免污染无关文件已拒绝绑定，请改用空子目录。`,
    };
  }

  const manifestRes = await fetchManifest(endpoint, deps);
  if (!manifestRes.ok) return manifestRes;

  const hasDevicesDir = listing.entries.some((e) => e.isCollection && e.name === DEVICES_DIR);
  let peerFiles: RemoteFileMeta[] = [];
  if (hasDevicesDir) {
    const devList = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps, '1');
    if (!devList.ok) return devList;
    peerFiles = filterDeviceFiles(devList.entries).map((x) => x.file);
  }
  return { ok: true, kind: 'vault', manifest: manifestRes.manifest, peerFiles };
}

export interface BindSuccess {
  ok: true;
  binding: SyncBinding;
  key: SymmetricKeyHandle | null;
  state: AppState;
  meta: SyncMetadata;
  peerCache: Record<string, PeerCacheEntry>;
  conflicts: ConflictRecord[];
  lastPublishedHlc: HlcString;
  syncedAt: string;
}

/** Initializes an empty remote directory with `vault.json`, `devices/`, and this device's snapshot. */
export async function initializeRemoteVault(input: {
  endpoint: WebDavEndpoint;
  localState: AppState;
  localMeta: SyncMetadata | null;
  deviceId: string;
  deviceLabel: string;
  passphrase: string | null;
  deps: WebDavSyncDeps;
}): Promise<BindSuccess | SyncError> {
  const { endpoint, deps } = input;
  const base = normalizeBaseUrl(endpoint.baseUrl);
  const self = sanitizeDeviceId(input.deviceId);
  const createdAt = deps.nowIso();
  const vaultId = deps.nextId();
  const { manifest, key } = await createVaultManifest({
    vaultId,
    createdAt,
    passphrase: input.passphrase,
    crypto: deps.crypto,
    iterations: deps.pbkdf2Iterations,
  });

  const meta = ensureSyncMetadata(input.localState, input.localMeta, self, deps.nowMs());
  const snapshot = await prepareSelfSnapshot(manifest, key, self, input.deviceLabel, input.localState, meta, deps);
  // The directory can change while the user is reading the confirmation prompt.
  const listing = await propfindDir(endpoint, base, deps);
  if (!listing.ok) return listing;
  if (listing.entries.length) {
    return { ok: false, code: 'NON_EMPTY_UNINITIALIZED', message: '远端目录已非空，请重新检测后再绑定。' };
  }
  const putManifest = await safeRequest(
    deps.http,
    'PUT',
    `${base}/${VAULT_FILE}`,
    {
      ...buildAuthHeaders(endpoint),
      'Content-Type': 'application/json; charset=utf-8',
      'If-None-Match': '*',
    },
    JSON.stringify(manifest),
  );
  if (!putManifest.ok) return putManifest;
  if (putManifest.res.status === 412) {
    return {
      ok: false,
      code: 'CONCURRENT_INIT',
      message: '检测到另一台设备刚刚初始化了该目录，请重新检测并加入仓库。',
    };
  }
  if (!completedWrite(putManifest.res)) {
    return mapHttpError(putManifest.res, deps.nowMs(), '写入 vault.json 失败');
  }

  const mk = await ensureCollection(endpoint, `${base}/${DEVICES_DIR}`, deps);
  if (!mk.ok) return mk;

  const check = await verifyRemoteManifest(endpoint, manifest, deps);
  if (check) return check.code === 'VAULT_MISMATCH' ? { ...check, code: 'CONCURRENT_INIT' } : check;
  const pub = await publishSelfSnapshot(endpoint, self, snapshot, deps);
  if (!pub.ok) return pub;

  // Re-read vault.json to catch simultaneous initialization on servers ignoring `If-None-Match: *`.
  const verify = await fetchManifest(endpoint, deps);
  if (!verify.ok) return verify;
  if (verify.manifest.vaultId !== vaultId) {
    return {
      ok: false,
      code: 'CONCURRENT_INIT',
      message: '远端目录在初始化瞬间被另一设备接管，请重新绑定以合并双方数据。',
    };
  }

  return {
    ok: true,
    binding: { baseUrl: base, username: endpoint.username, deviceId: self, manifest },
    key,
    state: input.localState,
    meta,
    peerCache: {},
    conflicts: [],
    lastPublishedHlc: meta.hlc,
    syncedAt: pub.syncedAt,
  };
}

/** Joins an existing remote vault after passphrase unlock and user resolution choice. */
export async function joinRemoteVault(input: {
  endpoint: WebDavEndpoint;
  manifest: VaultManifest;
  key: SymmetricKeyHandle | null;
  localState: AppState;
  localMeta: SyncMetadata | null;
  deviceId: string;
  deviceLabel: string;
  resolution: FirstBindResolution;
  deps: WebDavSyncDeps;
}): Promise<BindSuccess | SyncError> {
  const { endpoint, manifest, key, deps } = input;
  const base = normalizeBaseUrl(endpoint.baseUrl);
  const self = sanitizeDeviceId(input.deviceId);

  const keyError = await verifyVaultKey(manifest, key, deps.crypto);
  if (keyError) return keyError;
  const listing = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps, '1');
  if (!listing.ok && listing.code !== 'NOT_FOUND') return listing;
  // Rebinding after a restore can have only our own old file left. It is
  // still part of the remote library and must not be silently overwritten.
  const deviceFiles = listing.ok ? filterDeviceFiles(listing.entries) : [];
  if (input.resolution === 'remote-overwrite' && !deviceFiles.length) {
    return { ok: false, code: 'NOT_FOUND', message: '远端已没有可用的设备快照，已阻止覆盖本机。' };
  }

  const fetched = await fetchAndOpenPeers(endpoint, manifest, key, deviceFiles, {}, deps);
  if (!fetched.ok) return fetched;
  delete fetched.updatedCache[self];

  const baseState = input.resolution === 'remote-overwrite' ? createEmptyState() : input.localState;
  const baseMeta =
    input.resolution === 'remote-overwrite'
      ? createEmptySyncMeta()
      : ensureSyncMetadata(input.localState, input.localMeta, self, deps.nowMs());

  const merged = mergeDevicePayloads({
    localState: baseState,
    localMeta: baseMeta,
    localDeviceId: self,
    peers: fetched.payloads,
    nowIso: deps.nowIso(),
    nowMs: deps.nowMs(),
    nextId: deps.nextId,
  });

  if (input.resolution === 'remote-overwrite') {
    merged.state.viewConfig.icsSubscriptions = input.localState.viewConfig.icsSubscriptions;
  }
  const snapshot = await prepareSelfSnapshot(manifest, key, self, input.deviceLabel, merged.state, merged.meta, deps);
  const check = await verifyRemoteManifest(endpoint, manifest, deps);
  if (check) return check;
  if (!listing.ok) {
    const mk = await ensureCollection(endpoint, `${base}/${DEVICES_DIR}`, deps);
    if (!mk.ok) return mk;
  }
  const pub = await publishSelfSnapshot(endpoint, self, snapshot, deps);
  if (!pub.ok) return pub;

  return {
    ok: true,
    binding: { baseUrl: base, username: endpoint.username, deviceId: self, manifest },
    key,
    state: merged.state,
    meta: merged.meta,
    peerCache: fetched.updatedCache,
    conflicts: merged.conflicts,
    lastPublishedHlc: merged.meta.hlc,
    syncedAt: pub.syncedAt,
  };
}

export interface ReadRemoteVaultSuccess {
  ok: true;
  state: AppState;
  meta: SyncMetadata;
  peerCount: number;
  peerCache: Record<string, PeerCacheEntry>;
  conflicts: ConflictRecord[];
}

/**
 * Fetches and merges all remote peer snapshots strictly read-only (zero MKCOL/PUT/DELETE requests).
 * Used by external CLI / MCP Server queries against a configured WebDAV vault.
 */
export async function readRemoteVaultSnapshot(input: {
  endpoint: WebDavEndpoint;
  manifest: VaultManifest;
  key: SymmetricKeyHandle | null;
  readerDeviceId?: string;
  deps: WebDavSyncDeps;
}): Promise<ReadRemoteVaultSuccess | SyncError> {
  const { endpoint, manifest, key, deps } = input;
  const base = normalizeBaseUrl(endpoint.baseUrl);
  const readerId = sanitizeDeviceId(input.readerDeviceId ?? 'readonly-reader');

  const listing = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps, '1');
  if (!listing.ok) {
    if (listing.code === 'NOT_FOUND') {
      return {
        ok: true,
        state: createEmptyState(),
        meta: createEmptySyncMeta(),
        peerCount: 0,
        peerCache: {},
        conflicts: [],
      };
    }
    return listing;
  }
  const deviceFiles = filterDeviceFiles(listing.entries);
  const fetched = await fetchAndOpenPeers(endpoint, manifest, key, deviceFiles, {}, deps);
  if (!fetched.ok) return fetched;

  const merged = mergeDevicePayloads({
    localState: createEmptyState(),
    localMeta: createEmptySyncMeta(),
    localDeviceId: readerId,
    peers: fetched.payloads,
    nowIso: deps.nowIso(),
    nowMs: deps.nowMs(),
    nextId: deps.nextId,
  });
  return {
    ok: true,
    state: merged.state,
    meta: merged.meta,
    peerCount: fetched.payloads.length,
    peerCache: fetched.updatedCache,
    conflicts: merged.conflicts,
  };
}

export interface SyncOnceSuccess {
  ok: true;
  state: AppState;
  meta: SyncMetadata;
  peerCache: Record<string, PeerCacheEntry>;
  conflicts: ConflictRecord[];
  changed: boolean;
  pulledPeers: number;
  pushed: boolean;
  prunedTombstones: number;
  lastPublishedHlc: HlcString;
  syncedAt: string;
}

/**
 * Executes a single ADR-0008 sync pass. Idle check with no changed peers issues
 * exactly one `PROPFIND Depth: 1` request when `verifyManifest` is false.
 */
export async function syncOnce(input: {
  binding: SyncBinding;
  password: string;
  key: SymmetricKeyHandle | null;
  localState: AppState;
  localMeta: SyncMetadata;
  localDirty: boolean;
  lastPublishedHlc: HlcString;
  deviceLabel: string;
  peerCache: Readonly<Record<string, PeerCacheEntry>>;
  verifyManifest?: boolean;
  deps: WebDavSyncDeps;
}): Promise<SyncOnceSuccess | SyncError> {
  const { binding, deps } = input;
  const endpoint: WebDavEndpoint = {
    baseUrl: binding.baseUrl,
    username: binding.username,
    password: input.password,
  };
  const base = normalizeBaseUrl(binding.baseUrl);
  const self = sanitizeDeviceId(binding.deviceId);
  const selfName = deviceFileName(self);

  const keyError = await verifyVaultKey(binding.manifest, input.key, deps.crypto);
  if (keyError) return keyError;

  const listing = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps, '1');
  if (!listing.ok) return listing;

  const allFiles = filterDeviceFiles(listing.entries);
  const selfExists = allFiles.some((f) => f.file.name === selfName);
  const remotePeers = allFiles.filter((f) => f.deviceId !== self);

  const nextPeerCache: Record<string, PeerCacheEntry> = {};
  const toFetch: Array<{ file: RemoteFileMeta; deviceId: string }> = [];
  let cutoff = deps.nowMs() - TOMBSTONE_RETENTION_DAYS * 86_400_000;
  for (const { deviceId, file } of remotePeers) {
    const cached = input.peerCache[deviceId];
    if (cached && sameRemoteFingerprint(file, cached)) {
      cutoff = Math.min(cutoff, Date.parse(cached.lastSyncedAt) - 1);
    }
  }
  // A fast wall clock is not an acknowledgement of a deletion. Before GC,
  // inspect the actual snapshots rather than trusting cached syncedAt alone.
  const gcDue = Object.values(input.localMeta.tombstones).some((group: Record<string, HlcString>) =>
    Object.values(group).some((clock) => hlcWallMs(clock) <= cutoff),
  );
  for (const item of remotePeers) {
    const cached = input.peerCache[item.deviceId];
    if (!input.verifyManifest && !gcDue && sameRemoteFingerprint(item.file, cached)) {
      nextPeerCache[item.deviceId] = cached!;
    } else {
      toFetch.push(item);
    }
  }

  let payloads: DevicePayload[] = [];
  if (toFetch.length > 0) {
    const fetched = await fetchAndOpenPeers(endpoint, binding.manifest, input.key, toFetch, input.peerCache, deps);
    if (!fetched.ok) return fetched; // Fail-closed: abort entire pass on any corrupt/incompatible peer.
    payloads = fetched.payloads;
    Object.assign(nextPeerCache, fetched.updatedCache);
  }

  let finalState = input.localState;
  let finalMeta = input.localMeta;
  let conflicts: ConflictRecord[] = [];
  let changed = false;

  const hasDeadEntries = Object.keys(finalMeta.tombstones.tasks).some((id) => input.localState.tasks[id]) ||
    Object.keys(finalMeta.tombstones.tags).some((id) => input.localState.tags[id]) ||
    input.localState.viewConfig.customPages.some((p) => finalMeta.tombstones.customPages[p.id]);
  if (!payloads.length && !input.verifyManifest && !input.localDirty && !gcDue && !hasDeadEntries &&
      selfExists && finalMeta.hlc && finalMeta.hlc === input.lastPublishedHlc &&
      remotePeers.length === Object.keys(input.peerCache).length) {
    return {
      ok: true, state: finalState, meta: finalMeta, peerCache: input.peerCache, conflicts,
      changed: false, pulledPeers: 0, pushed: false, prunedTombstones: 0,
      lastPublishedHlc: input.lastPublishedHlc, syncedAt: deps.nowIso(),
    };
  }
  if (payloads.length > 0 || hasDeadEntries) {
    const merged = mergeDevicePayloads({
      localState: input.localState,
      localMeta: finalMeta,
      localDeviceId: self,
      peers: payloads,
      nowIso: deps.nowIso(),
      nowMs: deps.nowMs(),
      nextId: deps.nextId,
    });
    finalState = merged.state;
    finalMeta = merged.meta;
    conflicts = merged.conflicts;
    changed = merged.changed;
  } else {
    finalMeta = ensureSyncMetadata(finalState, finalMeta, self, deps.nowMs());
  }

  const activePeerSyncTimes = Object.values(nextPeerCache).map((p) => ({
    deviceId: p.deviceId,
    syncedAt: p.lastSyncedAt,
  }));
  // A partial fetch cannot prove every peer has dropped the entity.
  const pruned = pruneExpiredTombstones(
    finalMeta,
    self,
    activePeerSyncTimes,
    deps.nowMs(),
    TOMBSTONE_RETENTION_DAYS,
    payloads,
  );
  finalMeta = pruned.meta;

  const needsPush =
    input.localDirty ||
    changed ||
    !deepEqual(input.localMeta.tombstones, finalMeta.tombstones) ||
    pruned.prunedCount > 0 ||
    !selfExists ||
    input.lastPublishedHlc !== finalMeta.hlc;

  let syncedAt = deps.nowIso();
  let lastPublishedHlc = input.lastPublishedHlc;
  const snapshot = needsPush
    ? await prepareSelfSnapshot(binding.manifest, input.key, self, input.deviceLabel, finalState, finalMeta, deps)
    : null;
  if (snapshot || input.verifyManifest || payloads.length) {
    const check = await verifyRemoteManifest(endpoint, binding.manifest, deps);
    if (check) return check;
  }
  if (snapshot) {
    const pub = await publishSelfSnapshot(endpoint, self, snapshot, deps);
    if (!pub.ok) return pub;
    syncedAt = pub.syncedAt;
    lastPublishedHlc = finalMeta.hlc;
  }

  return {
    ok: true,
    state: finalState,
    meta: finalMeta,
    peerCache: nextPeerCache,
    conflicts,
    changed,
    pulledPeers: payloads.length,
    pushed: needsPush,
    prunedTombstones: pruned.prunedCount,
    lastPublishedHlc,
    syncedAt,
  };
}

/**
 * Toggles plaintext/E2EE mode or rotates passphrase by merging every healthy remote peer first,
 * issuing a fresh `vaultId` + `vault.json` + re-sealed self snapshot, and removing old peer files.
 */
export async function rekeyRemoteVault(input: {
  binding: SyncBinding;
  password: string;
  currentKey: SymmetricKeyHandle | null;
  newPassphrase: string | null;
  localState: AppState;
  localMeta: SyncMetadata;
  deviceLabel: string;
  deps: WebDavSyncDeps;
}): Promise<BindSuccess | SyncError> {
  const { binding, deps } = input;
  const endpoint: WebDavEndpoint = {
    baseUrl: binding.baseUrl,
    username: binding.username,
    password: input.password,
  };
  const base = normalizeBaseUrl(binding.baseUrl);
  const self = sanitizeDeviceId(binding.deviceId);
  const keyError = await verifyVaultKey(binding.manifest, input.currentKey, deps.crypto);
  if (keyError) return keyError;

  const listing = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps, '1');
  if (!listing.ok) return listing;
  const peers = filterDeviceFiles(listing.entries).filter((d) => d.deviceId !== self);

  const fetched = await fetchAndOpenPeers(endpoint, binding.manifest, input.currentKey, peers, {}, deps, true);
  if (!fetched.ok) return fetched;

  const baseMeta = ensureSyncMetadata(input.localState, input.localMeta, self, deps.nowMs());
  const merged = mergeDevicePayloads({
    localState: input.localState,
    localMeta: baseMeta,
    localDeviceId: self,
    peers: fetched.payloads,
    nowIso: deps.nowIso(),
    nowMs: deps.nowMs(),
    nextId: deps.nextId,
  });

  const createdAt = deps.nowIso();
  const { manifest: nextManifest, key: nextKey } = await createVaultManifest({
    vaultId: deps.nextId(),
    createdAt,
    passphrase: input.newPassphrase,
    crypto: deps.crypto,
    iterations: deps.pbkdf2Iterations,
  });

  const snapshot = await prepareSelfSnapshot(nextManifest, nextKey, self, input.deviceLabel, merged.state, merged.meta, deps);
  const refreshed = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps);
  if (!refreshed.ok) return refreshed;
  const currentPeers = filterDeviceFiles(refreshed.entries).filter((p) => p.deviceId !== self);
  const initialFiles = new Map(peers.map((p) => [p.deviceId, p.file]));
  if (currentPeers.length !== peers.length || currentPeers.some((p) => !deepEqual(initialFiles.get(p.deviceId), p.file))) {
    return { ok: false, code: 'HTTP_ERROR', message: '其他设备正在更新，请待同步完成后再更改加密设置。' };
  }
  const check = await verifyRemoteManifest(endpoint, binding.manifest, deps);
  if (check) return check;
  // Delete obsolete peer snapshots sealed under the previous vaultId/key after writing new manifest & self file.
  const putManifest = await safeRequest(
    deps.http,
    'PUT',
    `${base}/${VAULT_FILE}`,
    {
      ...buildAuthHeaders(endpoint),
      'Content-Type': 'application/json; charset=utf-8',
    },
    JSON.stringify(nextManifest),
  );
  if (!putManifest.ok) return putManifest;
  if (!completedWrite(putManifest.res)) {
    return mapHttpError(putManifest.res, deps.nowMs(), '更新 vault.json 失败');
  }

  const verified = await verifyRemoteManifest(endpoint, nextManifest, deps);
  if (verified) return verified;
  const pub = await publishSelfSnapshot(endpoint, self, snapshot, deps);
  if (!pub.ok) return { ...pub, message: `远端加密设置已更改但上传未完成，请保留本机数据和新旧口令。${pub.message}` };

  for (const peer of peers) {
    const failure = await deleteUnchangedPeer(endpoint, peer.deviceId, fetched.bodies.get(peer.deviceId)!, deps);
    if (failure) return { ...failure, message: `远端已切换加密设置，旧快照未清理完，请检查网盘。${failure.message}` };
  }

  return {
    ok: true,
    binding: { ...binding, manifest: nextManifest },
    key: nextKey,
    state: merged.state,
    meta: merged.meta,
    peerCache: {},
    conflicts: merged.conflicts,
    lastPublishedHlc: merged.meta.hlc,
    syncedAt: pub.syncedAt,
  };
}

/**
 * Retires a remote peer snapshot. Merges and republishes this device's snapshot BEFORE issuing
 * `DELETE` unless `forceCorrupt` is explicitly set for a permanently damaged dead device file.
 */
export async function removeRemotePeer(input: {
  binding: SyncBinding;
  password: string;
  key: SymmetricKeyHandle | null;
  peerDeviceId: string;
  localState: AppState;
  localMeta: SyncMetadata;
  deviceLabel: string;
  peerCache: Readonly<Record<string, PeerCacheEntry>>;
  forceCorrupt?: boolean;
  deps: WebDavSyncDeps;
}): Promise<
  | {
      ok: true;
      state: AppState;
      meta: SyncMetadata;
      peerCache: Record<string, PeerCacheEntry>;
      conflicts: ConflictRecord[];
      lastPublishedHlc?: HlcString;
    }
  | SyncError
> {
  const { binding, deps } = input;
  const endpoint: WebDavEndpoint = {
    baseUrl: binding.baseUrl,
    username: binding.username,
    password: input.password,
  };
  const base = normalizeBaseUrl(binding.baseUrl);
  const peerId = sanitizeDeviceId(input.peerDeviceId);
  const self = sanitizeDeviceId(binding.deviceId);
  if (peerId === self || peerId !== input.peerDeviceId || Object.hasOwn(Object.prototype, peerId)) {
    return { ok: false, code: 'INVALID_ENVELOPE', message: '不能移除本机或无效设备编号。' };
  }
  const keyError = await verifyVaultKey(binding.manifest, input.key, deps.crypto);
  if (keyError) return keyError;
  const check = await verifyRemoteManifest(endpoint, binding.manifest, deps);
  if (check) return check;
  const nextCache = { ...input.peerCache };
  delete nextCache[peerId];
  const unchanged = {
    ok: true as const, state: input.localState, meta: input.localMeta, peerCache: nextCache, conflicts: [],
  };
  if (input.forceCorrupt) {
    // Never turn a transient read failure, new format or a repaired file into data loss.
    const url = `${base}/${DEVICES_DIR}/${deviceFileName(peerId)}`;
    const req = await safeRequest(deps.http, 'GET', url, buildAuthHeaders(endpoint));
    if (!req.ok) return req;
    if (req.res.status === 404) return unchanged;
    if (req.res.status !== 200 || /text\/html/i.test(getHeader(req.res.headers, 'content-type') ?? '')) {
      return mapHttpError(req.res, deps.nowMs(), `复查设备 ${peerId} 失败`);
    }
    const opened = await openDeviceEnvelope({
      rawText: req.res.body, expectedDeviceId: peerId, manifest: binding.manifest, key: input.key, crypto: deps.crypto,
    });
    if (opened.ok) return { ok: false, code: 'HTTP_ERROR', message: '该设备快照已可读取，请先合并再移除。' };
    if (!isCorruptPeerError(opened)) return opened;
    const failure = await deleteUnchangedPeer(endpoint, peerId, req.res.body, deps);
    return failure ?? unchanged;
  }

  const listing = await propfindDir(endpoint, `${base}/${DEVICES_DIR}`, deps);
  if (!listing.ok) return listing;
  const peers = filterDeviceFiles(listing.entries).filter((d) => d.deviceId !== self);
  if (!peers.some((p) => p.deviceId === peerId)) return unchanged;
  const fetched = await fetchAndOpenPeers(endpoint, binding.manifest, input.key, peers, input.peerCache, deps, true);
  if (!fetched.ok) return fetched;
  const merged = mergeDevicePayloads({
    localState: input.localState, localMeta: input.localMeta, localDeviceId: self, peers: fetched.payloads,
    nowIso: deps.nowIso(), nowMs: deps.nowMs(), nextId: deps.nextId,
  });
  const snapshot = await prepareSelfSnapshot(binding.manifest, input.key, self, input.deviceLabel, merged.state, merged.meta, deps);
  const recheck = await verifyRemoteManifest(endpoint, binding.manifest, deps);
  if (recheck) return recheck;
  const pub = await publishSelfSnapshot(endpoint, self, snapshot, deps);
  if (!pub.ok) return pub;
  const failure = await deleteUnchangedPeer(endpoint, peerId, fetched.bodies.get(peerId)!, deps);
  if (failure) return failure;
  delete fetched.updatedCache[peerId];
  return { ok: true, ...merged, peerCache: fetched.updatedCache, lastPublishedHlc: merged.meta.hlc };
}
