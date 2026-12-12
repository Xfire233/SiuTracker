import { parseVaultManifest, sanitizeDeviceId, type SyncBinding } from '@siutracker/core';

export type CredentialRememberMode = 'local' | 'session';

export interface StoredSyncConfig {
  binding: SyncBinding;
  rememberMode: CredentialRememberMode;
  wifiOnly: boolean;
  lastPublishedHlc: string;
  lastSyncedAt: string | null;
  localDirty: boolean;
  backoffUntilMs: number;
  consecutiveRateLimits: number;
}

export interface StoredSyncSecrets {
  password: string;
  rawKeyB64: string | null;
}

/** Swap-in seam for Android Keystore-backed native storage (M3b). Never exported or logged. */
export interface SyncCredentialStore {
  read(mode: CredentialRememberMode): Promise<StoredSyncSecrets | null>;
  write(mode: CredentialRememberMode, secrets: StoredSyncSecrets): Promise<void>;
  clear(): Promise<void>;
}

const KEY_DEVICE_ID = 'siutracker.local.deviceId.v1';
const KEY_DEVICE_LABEL = 'siutracker.local.deviceLabel.v1';
const KEY_SYNC_CONFIG = 'siutracker.local.syncConfig.v1';
const KEY_SYNC_SECRETS = 'siutracker.local.syncSecrets.v1';

const browserCredentialStore: SyncCredentialStore = {
  async read(mode) {
    try {
      const storage = mode === 'session' ? window.sessionStorage : window.localStorage;
      const raw = storage.getItem(KEY_SYNC_SECRETS);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<StoredSyncSecrets>;
      if (typeof parsed.password !== 'string') return null;
      return {
        password: parsed.password,
        rawKeyB64: typeof parsed.rawKeyB64 === 'string' ? parsed.rawKeyB64 : null,
      };
    } catch {
      return null;
    }
  },
  async write(mode, secrets) {
    const storage = mode === 'session' ? window.sessionStorage : window.localStorage;
    const other = mode === 'session' ? window.localStorage : window.sessionStorage;
    other.removeItem(KEY_SYNC_SECRETS);
    storage.setItem(KEY_SYNC_SECRETS, JSON.stringify(secrets));
  },
  async clear() {
    try {
      window.localStorage.removeItem(KEY_SYNC_SECRETS);
    } finally {
      window.sessionStorage.removeItem(KEY_SYNC_SECRETS);
    }
  },
};

let overrideCredStore: SyncCredentialStore | null = null;

export function setCredentialStoreOverride(store: SyncCredentialStore | null): void {
  overrideCredStore = store;
}

export function getCredentialStore(): SyncCredentialStore {
  return overrideCredStore ?? browserCredentialStore;
}

function makeDeviceUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return sanitizeDeviceId(globalThis.crypto.randomUUID());
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getOrCreateLocalDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(KEY_DEVICE_ID);
    if (existing) return sanitizeDeviceId(existing);
    const created = makeDeviceUuid();
    window.localStorage.setItem(KEY_DEVICE_ID, created);
    return created;
  } catch {
    return makeDeviceUuid();
  }
}

export function getDefaultDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Android/i.test(ua)) return 'Android 设备';
  return 'Web 浏览器';
}

export function loadLocalDeviceLabel(): string {
  try {
    return window.localStorage.getItem(KEY_DEVICE_LABEL)?.trim() || getDefaultDeviceLabel();
  } catch {
    return getDefaultDeviceLabel();
  }
}

export function saveLocalDeviceLabel(label: string): void {
  const cleaned = label.trim() || getDefaultDeviceLabel();
  try {
    window.localStorage.setItem(KEY_DEVICE_LABEL, cleaned);
  } catch {
    // Ignore restricted storage mode.
  }
}

export function loadStoredSyncConfig(): StoredSyncConfig | null {
  try {
    const raw = window.localStorage.getItem(KEY_SYNC_CONFIG);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSyncConfig>;
    if (typeof parsed.binding?.baseUrl !== 'string' || !parsed.binding.baseUrl ||
        typeof parsed.binding.username !== 'string' || typeof parsed.binding.deviceId !== 'string' ||
        sanitizeDeviceId(parsed.binding.deviceId) !== parsed.binding.deviceId) {
      return null;
    }
    const parsedManifest = parseVaultManifest(JSON.stringify(parsed.binding.manifest));
    if (!parsedManifest.ok) return null;
    return {
      binding: { ...parsed.binding, manifest: parsedManifest.manifest },
      rememberMode: parsed.rememberMode === 'session' ? 'session' : 'local',
      wifiOnly: Boolean(parsed.wifiOnly),
      lastPublishedHlc: typeof parsed.lastPublishedHlc === 'string' ? parsed.lastPublishedHlc : '',
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      localDirty: Boolean(parsed.localDirty),
      backoffUntilMs: typeof parsed.backoffUntilMs === 'number' ? parsed.backoffUntilMs : 0,
      consecutiveRateLimits: typeof parsed.consecutiveRateLimits === 'number' ? parsed.consecutiveRateLimits : 0,
    };
  } catch {
    return null;
  }
}

export function saveStoredSyncConfig(config: StoredSyncConfig | null): boolean {
  try {
    if (config === null) window.localStorage.removeItem(KEY_SYNC_CONFIG);
    else window.localStorage.setItem(KEY_SYNC_CONFIG, JSON.stringify(config));
    return true;
  } catch {
    return false;
  }
}
