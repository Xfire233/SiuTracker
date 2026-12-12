import { sanitizeTag, sanitizeTask } from './backup';
import { isValidHlc } from './hlc';
import type { CryptoPort, SymmetricKeyHandle } from './ports';
import { TAG_FIELD_GROUPS, TASK_FIELD_GROUPS, VIEW_CONFIG_SLOTS } from './syncMerge';
import {
  CURRENT_SCHEMA_VERSION,
  DEVICE_ENVELOPE_VERSION,
  PBKDF2_ITERATIONS,
  VAULT_FORMAT_VERSION,
  VAULT_PROTOCOL,
  type DevicePayload,
  type EncryptedDeviceEnvelope,
  type HlcString,
  type PlainDeviceEnvelope,
  type SyncError,
  type Tag,
  type TagFieldGroup,
  type Task,
  type TaskFieldGroup,
  type VaultManifest,
  type ViewConfigSlot,
} from './types';
import { isPlainObject, normalizeViewConfig } from './viewConfig';

/** Pure ES2022 UTF-8 encoder (keeps packages/core independent of DOM and Node globals). */
export function utf8Encode(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/** Pure ES2022 UTF-8 decoder (replaces malformed sequences with U+FFFD). */
export function utf8Decode(bytes: Uint8Array): string {
  const parts: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      parts.push(String.fromCharCode(b0));
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]!;
      parts.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      parts.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      parts.push(String.fromCodePoint(cp));
    } else {
      parts.push('\ufffd');
    }
  }
  return parts.join('');
}

const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHA.length; i += 1) {
  B64_LOOKUP[B64_ALPHA.charCodeAt(i)] = i;
}

export function base64Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHA[(triple >> 18) & 0x3f];
    out += B64_ALPHA[(triple >> 12) & 0x3f];
    out += has1 ? B64_ALPHA[(triple >> 6) & 0x3f] : '=';
    out += has2 ? B64_ALPHA[triple & 0x3f] : '=';
  }
  return out;
}

export function base64Decode(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned.length % 4 !== 0) return null;
  const pad = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const byteLen = (cleaned.length / 4) * 3 - pad;
  const out = new Uint8Array(byteLen);
  let pos = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);
    const v0 = c0 < 128 ? B64_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? B64_LOOKUP[c1]! : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2]! : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3]! : -1;
    if ((c2 === 61 || c3 === 61) && i + 4 !== cleaned.length) return null;
    if (c2 === 61 ? c3 !== 61 || (v1 & 15) !== 0 : c3 === 61 && (v2 & 3) !== 0) return null;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (pos < byteLen) out[pos++] = (triple >> 16) & 0xff;
    if (pos < byteLen) out[pos++] = (triple >> 8) & 0xff;
    if (pos < byteLen) out[pos++] = triple & 0xff;
  }
  return out;
}

/** Deterministic sorted-key JSON encoding so plaintext SHA-256 verification resists formatting changes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function keyCheckPlaintext(vaultId: string): Uint8Array {
  return utf8Encode(`siutracker-vault-v1:${vaultId}`);
}

function keyCheckAad(vaultId: string): Uint8Array {
  return utf8Encode(`keycheck|${VAULT_FORMAT_VERSION}|${vaultId}`);
}

function deviceEnvelopeAad(vaultId: string, deviceId: string): Uint8Array {
  return utf8Encode(`device|${DEVICE_ENVELOPE_VERSION}|${vaultId}|${deviceId}`);
}

export async function createVaultManifest(input: {
  vaultId: string;
  createdAt: string;
  passphrase: string | null;
  crypto: CryptoPort;
  iterations?: number;
}): Promise<{ manifest: VaultManifest; key: SymmetricKeyHandle | null }> {
  if (!input.passphrase) {
    return {
      manifest: {
        formatVersion: VAULT_FORMAT_VERSION,
        vaultId: input.vaultId,
        protocol: VAULT_PROTOCOL,
        createdAt: input.createdAt,
        encryption: { mode: 'none' },
      },
      key: null,
    };
  }
  const iterations = input.iterations ?? PBKDF2_ITERATIONS;
  const salt = input.crypto.randomBytes(16);
  const iv = input.crypto.randomBytes(12);
  const key = await input.crypto.deriveAesGcmKey(utf8Encode(input.passphrase), salt, iterations);
  const checkCipher = await input.crypto.encryptAesGcm(
    key,
    iv,
    keyCheckPlaintext(input.vaultId),
    keyCheckAad(input.vaultId),
  );
  return {
    manifest: {
      formatVersion: VAULT_FORMAT_VERSION,
      vaultId: input.vaultId,
      protocol: VAULT_PROTOCOL,
      createdAt: input.createdAt,
      encryption: {
        mode: 'aes-gcm-v1',
        kdf: 'pbkdf2-sha256',
        iterations,
        saltB64: base64Encode(salt),
        keyCheck: {
          ivB64: base64Encode(iv),
          ciphertextB64: base64Encode(checkCipher),
        },
      },
    },
    key,
  };
}

export function parseVaultManifest(rawText: string): { ok: true; manifest: VaultManifest } | SyncError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 格式损坏。' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 结构无效。' };
  }
  if (typeof parsed.formatVersion !== 'number' || !Number.isInteger(parsed.formatVersion)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 缺少 formatVersion。' };
  }
  if (parsed.formatVersion !== VAULT_FORMAT_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      message: `远端仓库版本（v${parsed.formatVersion}）不受当前客户端支持，请升级应用后再同步。`,
    };
  }
  if (parsed.protocol !== VAULT_PROTOCOL) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      message: `远端仓库协议（${String(parsed.protocol)}）不受支持。`,
    };
  }
  if (typeof parsed.vaultId !== 'string' || !parsed.vaultId.trim()) {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 缺少 vaultId。' };
  }
  const enc = parsed.encryption;
  if (!isPlainObject(enc) || typeof enc.mode !== 'string') {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 缺少加密配置。' };
  }
  if (enc.mode === 'none') {
    return {
      ok: true,
      manifest: {
        formatVersion: VAULT_FORMAT_VERSION,
        vaultId: parsed.vaultId,
        protocol: VAULT_PROTOCOL,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
        encryption: { mode: 'none' },
      },
    };
  }
  if (
    enc.mode === 'aes-gcm-v1' &&
    enc.kdf === 'pbkdf2-sha256' &&
    typeof enc.iterations === 'number' &&
    Number.isInteger(enc.iterations) &&
    enc.iterations >= 10_000 &&
    enc.iterations <= 10_000_000 &&
    typeof enc.saltB64 === 'string' &&
    isPlainObject(enc.keyCheck) &&
    typeof enc.keyCheck.ivB64 === 'string' &&
    typeof enc.keyCheck.ciphertextB64 === 'string' &&
    base64Decode(enc.saltB64)?.length === 16 &&
    base64Decode(enc.keyCheck.ivB64)?.length === 12 &&
    base64Decode(enc.keyCheck.ciphertextB64)?.length === keyCheckPlaintext(parsed.vaultId).length + 16
  ) {
    return {
      ok: true,
      manifest: {
        formatVersion: VAULT_FORMAT_VERSION,
        vaultId: parsed.vaultId,
        protocol: VAULT_PROTOCOL,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
        encryption: {
          mode: 'aes-gcm-v1',
          kdf: 'pbkdf2-sha256',
          iterations: enc.iterations,
          saltB64: enc.saltB64,
          keyCheck: {
            ivB64: enc.keyCheck.ivB64,
            ciphertextB64: enc.keyCheck.ciphertextB64,
          },
        },
      },
    };
  }
  return {
    ok: false,
    code: 'UNSUPPORTED_VERSION',
    message: `远端加密格式（${enc.mode}）不受当前客户端支持。`,
  };
}

async function checkKeyAgainstManifest(
  manifest: VaultManifest,
  key: SymmetricKeyHandle,
  crypto: CryptoPort,
): Promise<boolean> {
  if (manifest.encryption.mode !== 'aes-gcm-v1') return true;
  const iv = base64Decode(manifest.encryption.keyCheck.ivB64);
  const cipher = base64Decode(manifest.encryption.keyCheck.ciphertextB64);
  if (!iv || !cipher) return false;
  const plain = await crypto.decryptAesGcm(key, iv, cipher, keyCheckAad(manifest.vaultId));
  if (!plain) return false;
  return utf8Decode(plain) === `siutracker-vault-v1:${manifest.vaultId}`;
}

/** Also verify the key for empty vaults and cached peers, where no envelope is opened. */
export async function verifyVaultKey(
  manifest: VaultManifest,
  key: SymmetricKeyHandle | null,
  crypto: CryptoPort,
): Promise<SyncError | null> {
  if (manifest.encryption.mode === 'none') return null;
  if (!key) return { ok: false, code: 'PASSPHRASE_REQUIRED', message: '仓库已加密，请先输入口令解锁。' };
  if (!(await checkKeyAgainstManifest(manifest, key, crypto))) {
    return { ok: false, code: 'WRONG_PASSPHRASE', message: '加密密钥与仓库不匹配，请重新解锁。' };
  }
  return null;
}

export async function unlockVaultWithPassphrase(
  manifest: VaultManifest,
  passphrase: string,
  crypto: CryptoPort,
): Promise<{ ok: true; key: SymmetricKeyHandle } | SyncError> {
  if (manifest.encryption.mode !== 'aes-gcm-v1') {
    return { ok: false, code: 'ENCRYPTION_MISMATCH', message: '该远端仓库未启用端到端加密。' };
  }
  if (!passphrase) {
    return { ok: false, code: 'PASSPHRASE_REQUIRED', message: '远端仓库已加密，请输入加密口令。' };
  }
  const salt = base64Decode(manifest.encryption.saltB64);
  if (!salt) {
    return { ok: false, code: 'INVALID_MANIFEST', message: '远端 vault.json 盐值格式无效。' };
  }
  const key = await crypto.deriveAesGcmKey(utf8Encode(passphrase), salt, manifest.encryption.iterations);
  const valid = await checkKeyAgainstManifest(manifest, key, crypto);
  if (!valid) {
    return { ok: false, code: 'WRONG_PASSPHRASE', message: '加密口令错误，已中止同步。' };
  }
  return { ok: true, key };
}

export async function unlockVaultWithRawKey(
  manifest: VaultManifest,
  rawKeyB64: string,
  crypto: CryptoPort,
): Promise<{ ok: true; key: SymmetricKeyHandle } | SyncError> {
  const bytes = base64Decode(rawKeyB64);
  if (!bytes || bytes.length !== 32) {
    return { ok: false, code: 'WRONG_PASSPHRASE', message: '本地缓存的加密密钥无效，请重新输入口令。' };
  }
  const key = await crypto.importKeyRaw(bytes);
  const valid = await checkKeyAgainstManifest(manifest, key, crypto);
  if (!valid) {
    return { ok: false, code: 'WRONG_PASSPHRASE', message: '本地缓存的加密密钥与远端仓库不匹配，请重新输入口令。' };
  }
  return { ok: true, key };
}

function validRecordId(id: string): boolean {
  return !!id && !Object.hasOwn(Object.prototype, id);
}

function parseHlcRecord(raw: unknown): Record<string, HlcString> | null {
  if (!isPlainObject(raw)) return null;
  const out: Record<string, HlcString> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!validRecordId(k) || !isValidHlc(v)) return null;
    out[k] = v;
  }
  return out;
}

function parseFieldClocksMap<G extends string>(
  raw: unknown,
  allowed: readonly G[],
): Record<string, Partial<Record<G, HlcString>>> | null {
  if (!isPlainObject(raw)) return null;
  const allowedSet = new Set<string>(allowed);
  const out: Record<string, Partial<Record<G, HlcString>>> = {};
  for (const [entityId, entry] of Object.entries(raw)) {
    if (!validRecordId(entityId) || !isPlainObject(entry)) return null;
    const inner: Partial<Record<G, HlcString>> = {};
    for (const [group, clock] of Object.entries(entry)) {
      if (!allowedSet.has(group)) continue;
      if (!isValidHlc(clock)) return null;
      inner[group as G] = clock;
    }
    out[entityId] = inner;
  }
  return out;
}

function validateDevicePayload(raw: unknown, expectedDeviceId: string): { ok: true; payload: DevicePayload } | SyncError {
  const fail = (message: string, code: SyncError['code'] = 'INVALID_ENVELOPE'): SyncError => ({
    ok: false,
    code,
    message,
    peerDeviceId: expectedDeviceId,
  });

  if (!isPlainObject(raw)) return fail(`设备 ${expectedDeviceId} 快照内容结构无效。`);
  if (typeof raw.schemaVersion !== 'number' || !Number.isInteger(raw.schemaVersion)) {
    return fail(`设备 ${expectedDeviceId} 快照缺少 schemaVersion。`);
  }
  if (raw.schemaVersion < 2 || raw.schemaVersion > CURRENT_SCHEMA_VERSION) {
    return fail(
      `设备 ${expectedDeviceId} 快照数据版本（v${raw.schemaVersion}）不受当前客户端支持，请升级应用后再同步。`,
      'UNSUPPORTED_SCHEMA',
    );
  }
  if (raw.deviceId !== expectedDeviceId) {
    return fail(`设备快照内 deviceId 与文件名（${expectedDeviceId}）不匹配。`);
  }
  if (typeof raw.hlc !== 'string' || (raw.hlc !== '' && !isValidHlc(raw.hlc))) {
    return fail(`设备 ${expectedDeviceId} 快照逻辑时钟无效。`);
  }
  if (typeof raw.syncedAt !== 'string' || !Number.isFinite(Date.parse(raw.syncedAt))) {
    return fail(`设备 ${expectedDeviceId} 快照同步时间无效。`);
  }
  if (!isPlainObject(raw.viewConfig)) return fail(`设备 ${expectedDeviceId} 快照缺少界面配置。`);
  const vectorClock = parseHlcRecord(raw.vectorClock);
  if (!vectorClock) return fail(`设备 ${expectedDeviceId} 快照 vectorClock 无效。`);
  if (!Array.isArray(raw.tasks) || !Array.isArray(raw.tags)) {
    return fail(`设备 ${expectedDeviceId} 快照缺少 tasks/tags 数组。`);
  }
  const tasks: Task[] = [];
  const taskIds = new Set<string>();
  for (const item of raw.tasks) {
    const clean = sanitizeTask(item);
    if (!clean || !validRecordId(clean.id) || taskIds.has(clean.id) || (clean.parentId && !validRecordId(clean.parentId))) {
      return fail(`设备 ${expectedDeviceId} 快照包含损坏或重复的待办条目。`);
    }
    taskIds.add(clean.id);
    tasks.push(clean);
  }
  const tags: Tag[] = [];
  const tagIds = new Set<string>();
  for (const item of raw.tags) {
    const clean = sanitizeTag(item);
    if (!clean || !validRecordId(clean.id) || tagIds.has(clean.id)) {
      return fail(`设备 ${expectedDeviceId} 快照包含损坏或重复的标签条目。`);
    }
    tagIds.add(clean.id);
    tags.push(clean);
  }
  const taskClocks = parseFieldClocksMap<TaskFieldGroup>(raw.taskClocks, TASK_FIELD_GROUPS);
  const tagClocks = parseFieldClocksMap<TagFieldGroup>(raw.tagClocks, TAG_FIELD_GROUPS);
  const customPageClocks = parseHlcRecord(raw.customPageClocks);
  if (!taskClocks || !tagClocks || !customPageClocks || !isPlainObject(raw.viewClocks)) {
    return fail(`设备 ${expectedDeviceId} 快照字段时钟表损坏。`);
  }
  const allowedSlots = new Set<string>(VIEW_CONFIG_SLOTS);
  const viewClocks: Partial<Record<ViewConfigSlot, HlcString>> = {};
  for (const [slot, clock] of Object.entries(raw.viewClocks)) {
    if (!allowedSlots.has(slot)) continue;
    if (!isValidHlc(clock)) return fail(`设备 ${expectedDeviceId} 快照界面配置时钟损坏。`);
    viewClocks[slot as ViewConfigSlot] = clock;
  }
  if (!isPlainObject(raw.tombstones)) {
    return fail(`设备 ${expectedDeviceId} 快照缺少墓碑表。`);
  }
  const deadTasks = parseHlcRecord(raw.tombstones.tasks);
  const deadTags = parseHlcRecord(raw.tombstones.tags);
  const deadPages = parseHlcRecord(raw.tombstones.customPages);
  if (!deadTasks || !deadTags || !deadPages) {
    return fail(`设备 ${expectedDeviceId} 快照墓碑表格式无效。`);
  }

  return {
    ok: true,
    payload: {
      schemaVersion: raw.schemaVersion,
      deviceId: expectedDeviceId,
      deviceLabel: typeof raw.deviceLabel === 'string' && raw.deviceLabel.trim() ? raw.deviceLabel.trim() : expectedDeviceId,
      hlc: raw.hlc,
      vectorClock,
      syncedAt: raw.syncedAt,
      tasks,
      tags,
      viewConfig: normalizeViewConfig(raw.viewConfig),
      taskClocks,
      tagClocks,
      viewClocks,
      customPageClocks,
      tombstones: { tasks: deadTasks, tags: deadTags, customPages: deadPages },
    },
  };
}

export async function sealDeviceEnvelope(input: {
  manifest: VaultManifest;
  deviceId: string;
  exportedAt: string;
  payload: DevicePayload;
  key: SymmetricKeyHandle | null;
  crypto: CryptoPort;
}): Promise<string> {
  const canonical = canonicalJson(input.payload);
  const bytes = utf8Encode(canonical);
  if (input.manifest.encryption.mode === 'aes-gcm-v1') {
    if (!input.key) {
      throw new Error('Encrypted vault requires an unlocked symmetric key before sealing.');
    }
    const iv = input.crypto.randomBytes(12);
    const ciphertext = await input.crypto.encryptAesGcm(
      input.key,
      iv,
      bytes,
      deviceEnvelopeAad(input.manifest.vaultId, input.deviceId),
    );
    const env: EncryptedDeviceEnvelope = {
      envelopeVersion: DEVICE_ENVELOPE_VERSION,
      vaultId: input.manifest.vaultId,
      deviceId: input.deviceId,
      exportedAt: input.exportedAt,
      cipher: 'aes-256-gcm',
      ivB64: base64Encode(iv),
      ciphertextB64: base64Encode(ciphertext),
    };
    return JSON.stringify(env);
  }

  const sha256 = await input.crypto.sha256Hex(bytes);
  const env: PlainDeviceEnvelope = {
    envelopeVersion: DEVICE_ENVELOPE_VERSION,
    vaultId: input.manifest.vaultId,
    deviceId: input.deviceId,
    exportedAt: input.exportedAt,
    sha256,
    payload: input.payload,
  };
  return JSON.stringify(env);
}

export async function openDeviceEnvelope(input: {
  rawText: string;
  manifest: VaultManifest;
  expectedDeviceId: string;
  key: SymmetricKeyHandle | null;
  crypto: CryptoPort;
}): Promise<{ ok: true; payload: DevicePayload } | SyncError> {
  const peerDeviceId = input.expectedDeviceId;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawText);
  } catch {
    return {
      ok: false,
      code: 'INVALID_ENVELOPE',
      peerDeviceId,
      message: `设备 ${peerDeviceId} 的远端快照 JSON 残缺（可能仍在上传或已损坏），本次同步已暂停。`,
    };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, code: 'INVALID_ENVELOPE', peerDeviceId, message: `设备 ${peerDeviceId} 的远端快照结构无效。` };
  }
  if (parsed.envelopeVersion !== DEVICE_ENVELOPE_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      peerDeviceId,
      message: `设备 ${peerDeviceId} 的快照信封版本（${String(parsed.envelopeVersion)}）不受支持，请升级应用。`,
    };
  }
  if (parsed.vaultId !== input.manifest.vaultId) {
    return {
      ok: false,
      code: 'VAULT_MISMATCH',
      peerDeviceId,
      message: `设备 ${peerDeviceId} 的快照属于另一仓库（vaultId 不匹配），已中止同步。`,
    };
  }
  if (parsed.deviceId !== peerDeviceId) {
    return {
      ok: false,
      code: 'INVALID_ENVELOPE',
      peerDeviceId,
      message: `设备快照信封内 deviceId 与文件名（${peerDeviceId}）不匹配。`,
    };
  }

  if (input.manifest.encryption.mode === 'aes-gcm-v1') {
    if ('payload' in parsed || 'sha256' in parsed || parsed.cipher !== 'aes-256-gcm' ||
        typeof parsed.ivB64 !== 'string' || typeof parsed.ciphertextB64 !== 'string') {
      return {
        ok: false,
        code: 'ENCRYPTION_MISMATCH',
        peerDeviceId,
        message: `检测到设备 ${peerDeviceId} 存在非加密或格式不匹配的快照，已中止同步。`,
      };
    }
    if (!input.key) {
      return { ok: false, code: 'PASSPHRASE_REQUIRED', peerDeviceId, message: '仓库已加密，请先输入口令解锁。' };
    }
    const iv = base64Decode(parsed.ivB64);
    const cipher = base64Decode(parsed.ciphertextB64);
    if (!iv || iv.length !== 12 || !cipher || cipher.length < 16) {
      return { ok: false, code: 'DECRYPT_FAILED', peerDeviceId, message: `设备 ${peerDeviceId} 的密文编码损坏。` };
    }
    const plainBytes = await input.crypto.decryptAesGcm(
      input.key,
      iv,
      cipher,
      deviceEnvelopeAad(input.manifest.vaultId, peerDeviceId),
    );
    if (!plainBytes) {
      return {
        ok: false,
        code: 'DECRYPT_FAILED',
        peerDeviceId,
        message: `设备 ${peerDeviceId} 的远端快照解密校验失败（口令不匹配或密文损坏），本次同步已暂停。`,
      };
    }
    let payloadRaw: unknown;
    try {
      payloadRaw = JSON.parse(utf8Decode(plainBytes));
    } catch {
      return { ok: false, code: 'INVALID_ENVELOPE', peerDeviceId, message: `设备 ${peerDeviceId} 解密后的 JSON 无效。` };
    }
    return validateDevicePayload(payloadRaw, peerDeviceId);
  }

  if ('cipher' in parsed || 'ciphertextB64' in parsed || 'ivB64' in parsed) {
    return {
      ok: false,
      code: 'ENCRYPTION_MISMATCH',
      peerDeviceId,
      message: `当前仓库为明文模式，但设备 ${peerDeviceId} 快照为加密格式，已中止同步。`,
    };
  }
  if (typeof parsed.sha256 !== 'string' || !('payload' in parsed)) {
    return { ok: false, code: 'INVALID_ENVELOPE', peerDeviceId, message: `设备 ${peerDeviceId} 快照缺少校验和或正文。` };
  }
  const actualHash = await input.crypto.sha256Hex(utf8Encode(canonicalJson(parsed.payload)));
  if (actualHash !== parsed.sha256) {
    return {
      ok: false,
      code: 'CHECKSUM_MISMATCH',
      peerDeviceId,
      message: `设备 ${peerDeviceId} 的远端快照 SHA-256 校验失败（可能正在上传或已损坏），本次同步已暂停。`,
    };
  }
  return validateDevicePayload(parsed.payload, peerDeviceId);
}
