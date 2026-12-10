import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  base64Encode,
  computeRateLimitBackoffMs,
  createEmptySyncMeta,
  ensureSyncMetadata,
  initializeRemoteVault,
  inspectRemoteVault,
  isPeerStale,
  joinRemoteVault,
  normalizeBaseUrl,
  recordStateDelta,
  rekeyRemoteVault,
  removeRemotePeer,
  restoreConflictLoser,
  SYNC_FOREGROUND_COOLDOWN_MS,
  SYNC_WRITE_DEBOUNCE_MS,
  syncOnce,
  unlockVaultWithPassphrase,
  unlockVaultWithRawKey,
  type AppState,
  type ConflictRecord,
  type FirstBindResolution,
  type PeerCacheEntry,
  type SymmetricKeyHandle,
  type SyncBinding,
  type SyncError,
  type SyncMetadata,
  type VaultManifest,
  type WebDavEndpoint,
} from '@siutracker/core';
import { loadSyncLocalStore, saveSyncLocalStore } from './db';
import {
  getCredentialStore,
  getOrCreateLocalDeviceId,
  loadLocalDeviceLabel,
  loadStoredSyncConfig,
  saveLocalDeviceLabel,
  saveStoredSyncConfig,
  type CredentialRememberMode,
  type StoredSyncConfig,
} from './syncStorage';
import { webCryptoPort } from './webCrypto';
import { webHttpPort } from './webHttp';

export type SyncPhase = 'unbound' | 'locked' | 'idle' | 'syncing' | 'error' | 'rate-limited';

export interface PendingBindPrompt {
  kind: 'empty' | 'vault';
  endpoint: WebDavEndpoint;
  passphrase: string;
  rememberMode: CredentialRememberMode;
  manifest?: VaultManifest;
  remotePeerCount: number;
  localHasData: boolean;
  unlockedKey: SymmetricKeyHandle | null;
}

export interface SyncHostHooks {
  getState: () => AppState;
  applySyncedState: (next: AppState, label?: string) => void;
  nowIso: () => string;
  nextId: () => string;
}

function defaultIsWifiCheck(): Promise<boolean> {
  return Promise.resolve(true);
}

let networkWifiCheck: () => Promise<boolean> = defaultIsWifiCheck;

/** Optional hook for Android Capacitor Network plugin (M3b) to enforce `wifiOnly` auto-sync. */
export function setWifiCheckOverride(fn: (() => Promise<boolean>) | null): void {
  networkWifiCheck = fn ?? defaultIsWifiCheck;
}

function hasUserData(state: AppState): boolean {
  return (
    Object.values(state.tasks).some((t) => t.deletedAt === null) ||
    Object.values(state.tags).some((t) => t.deletedAt === null) ||
    state.viewConfig.customPages.length > 0
  );
}

export class SyncController {
  deviceId = $state('');
  deviceLabel = $state('');
  binding = $state<SyncBinding | null>(null);
  rememberMode = $state<CredentialRememberMode>('local');
  wifiOnly = $state(false);
  phase = $state<SyncPhase>('unbound');
  statusMessage = $state('');
  failedPeerId = $state<string | null>(null);
  lastSyncedAt = $state<string | null>(null);
  backoffUntilMs = $state(0);
  peerCache = $state<Record<string, PeerCacheEntry>>({});
  conflicts = $state<ConflictRecord[]>([]);
  pendingBind = $state<PendingBindPrompt | null>(null);
  busyAction = $state(false);

  private meta: SyncMetadata = createEmptySyncMeta();
  private password: string | null = null;
  private key: SymmetricKeyHandle | null = null;
  private lastPublishedHlc = '';
  private localDirty = false;
  private lastPullAttemptMs = 0;
  private consecutiveRateLimits = 0;
  private inFlight = false;
  private rerunRequested = false;
  private bindingEpoch = 0;
  private debounceTimer: number | null = null;
  private backoffTimer: number | null = null;
  private hosts: SyncHostHooks;
  private initialized = false;

  peerList = $derived(
    Object.values(this.peerCache)
      .map((peer) => ({ ...peer, stale: isPeerStale(peer.lastSyncedAt, Date.now()) }))
      .sort((a, b) => (a.lastSyncedAt < b.lastSyncedAt ? 1 : -1)),
  );

  stalePeerCount = $derived(this.peerList.filter((p) => p.stale).length);

  constructor(hosts: SyncHostHooks) {
    this.hosts = hosts;
  }

  private deps() {
    return {
      http: webHttpPort,
      crypto: webCryptoPort,
      nowIso: () => this.hosts.nowIso(),
      nowMs: () => Date.now(),
      nextId: () => this.hosts.nextId(),
    };
  }

  private persistConfig(): void {
    if (!this.binding) {
      saveStoredSyncConfig(null);
      return;
    }
    const cfg: StoredSyncConfig = {
      binding: this.binding,
      rememberMode: this.rememberMode,
      wifiOnly: this.wifiOnly,
      lastPublishedHlc: this.lastPublishedHlc,
      lastSyncedAt: this.lastSyncedAt,
      localDirty: this.localDirty,
      backoffUntilMs: this.backoffUntilMs,
      consecutiveRateLimits: this.consecutiveRateLimits,
    };
    saveStoredSyncConfig(cfg);
  }

  private persistLocalStore(): void {
    void saveSyncLocalStore({
      meta: this.meta,
      peerCache: this.peerCache,
      conflicts: this.conflicts,
    });
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.backoffTimer !== null) {
      window.clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
  }

  private scheduleBackoffExpiry(): void {
    if (this.backoffTimer !== null) {
      window.clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    const remaining = this.backoffUntilMs - Date.now();
    if (remaining <= 0) {
      this.backoffUntilMs = 0;
      if (this.phase === 'rate-limited') this.phase = this.binding ? 'idle' : 'unbound';
      return;
    }
    this.backoffTimer = window.setTimeout(() => {
      this.backoffTimer = null;
      this.backoffUntilMs = 0;
      if (this.phase === 'rate-limited') {
        this.phase = 'idle';
        this.statusMessage = '限流等待已结束，可继续同步。';
      }
      this.persistConfig();
      if (this.localDirty) void this.runAutoSync('write');
    }, Math.min(remaining, 2_147_483_000));
  }

  private async saveSecrets(password: string, key: SymmetricKeyHandle | null): Promise<void> {
    let rawKeyB64: string | null = null;
    if (key) {
      const raw = await webCryptoPort.exportKeyRaw(key);
      rawKeyB64 = base64Encode(raw);
    }
    await getCredentialStore().write(this.rememberMode, { password, rawKeyB64 });
    this.password = password;
    this.key = key;
  }

  async init(currentState: AppState): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.deviceId = getOrCreateLocalDeviceId();
    this.deviceLabel = loadLocalDeviceLabel();

    const [storedLocal, storedCfg] = await Promise.all([
      loadSyncLocalStore(),
      Promise.resolve(loadStoredSyncConfig()),
    ]);

    this.meta = ensureSyncMetadata(currentState, storedLocal.meta, this.deviceId, Date.now());
    this.peerCache = storedLocal.peerCache;
    this.conflicts = storedLocal.conflicts;

    if (!storedCfg) {
      this.phase = 'unbound';
      return;
    }

    this.binding = storedCfg.binding;
    this.deviceId = storedCfg.binding.deviceId;
    this.rememberMode = storedCfg.rememberMode;
    this.wifiOnly = storedCfg.wifiOnly;
    this.lastPublishedHlc = storedCfg.lastPublishedHlc;
    this.lastSyncedAt = storedCfg.lastSyncedAt;
    this.localDirty = storedCfg.localDirty;
    this.backoffUntilMs = storedCfg.backoffUntilMs;
    this.consecutiveRateLimits = storedCfg.consecutiveRateLimits;

    const secrets = await getCredentialStore().read(this.rememberMode);
    if (!secrets) {
      this.phase = 'locked';
      this.statusMessage = '当前为仅本次会话记住凭据模式，请输入密码以恢复同步。';
      return;
    }

    this.password = secrets.password;
    if (this.binding.manifest.encryption.mode === 'aes-gcm-v1') {
      if (!secrets.rawKeyB64) {
        this.phase = 'locked';
        this.statusMessage = '请输入端到端加密口令以解锁同步。';
        return;
      }
      const unlocked = await unlockVaultWithRawKey(this.binding.manifest, secrets.rawKeyB64, webCryptoPort);
      if (!unlocked.ok) {
        this.phase = 'locked';
        this.statusMessage = unlocked.message;
        return;
      }
      this.key = unlocked.key;
    }

    if (this.backoffUntilMs > Date.now()) {
      this.phase = 'rate-limited';
      this.scheduleBackoffExpiry();
      return;
    }

    this.phase = 'idle';
    void this.runAutoSync('resume');
  }

  dispose(): void {
    this.clearTimers();
  }

  updateDeviceLabel(nextLabel: string): void {
    const cleaned = nextLabel.trim() || this.deviceLabel;
    this.deviceLabel = cleaned;
    saveLocalDeviceLabel(cleaned);
  }

  setWifiOnly(enabled: boolean): void {
    this.wifiOnly = enabled;
    this.persistConfig();
  }

  /** Called right after every local state commit so changed field groups get monotonic HLC clocks. */
  recordLocalCommit(prev: AppState, next: AppState): void {
    if (!this.deviceId) return;
    const res = recordStateDelta(prev, next, this.meta, this.deviceId, Date.now());
    if (!res.dirty) return;
    this.meta = res.meta;
    this.localDirty = true;
    this.persistLocalStore();
    if (!this.binding) return;
    this.persistConfig();
    if (this.phase === 'locked' || this.phase === 'rate-limited') return;

    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.runAutoSync('write');
    }, SYNC_WRITE_DEBOUNCE_MS);
  }

  handleForegroundResume(): void {
    if (!this.binding || this.phase === 'locked') return;
    void this.runAutoSync('resume');
  }

  handleBackgroundHide(): void {
    if (!this.binding || !this.localDirty || this.phase === 'locked') return;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    void this.runAutoSync('flush');
  }

  handleOnline(): void {
    if (!this.binding || this.phase === 'locked') return;
    void this.runAutoSync(this.localDirty ? 'write' : 'resume');
  }

  private async canAutoSync(): Promise<boolean> {
    if (!this.binding || this.password === null) return false;
    if (this.binding.manifest.encryption.mode === 'aes-gcm-v1' && !this.key) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (this.backoffUntilMs > Date.now()) {
      this.phase = 'rate-limited';
      this.scheduleBackoffExpiry();
      return false;
    }
    if (this.wifiOnly && !(await networkWifiCheck())) {
      return false;
    }
    return true;
  }

  async runAutoSync(trigger: 'resume' | 'write' | 'flush'): Promise<void> {
    if (!(await this.canAutoSync())) return;
    if (trigger === 'resume' && !this.localDirty && Date.now() - this.lastPullAttemptMs < SYNC_FOREGROUND_COOLDOWN_MS) {
      return;
    }
    await this.executeSync(false);
  }

  async syncNow(): Promise<{ ok: boolean; message: string }> {
    if (!this.binding) return { ok: false, message: '尚未绑定 WebDAV 仓库。' };
    if (this.password === null || (this.binding.manifest.encryption.mode === 'aes-gcm-v1' && !this.key)) {
      this.phase = 'locked';
      return { ok: false, message: '请先解锁 WebDAV 凭据。' };
    }
    return this.executeSync(true);
  }

  private handleSyncError(err: SyncError): void {
    this.failedPeerId = err.peerDeviceId ?? null;
    this.statusMessage = err.message;
    if (err.code === 'RATE_LIMITED') {
      this.consecutiveRateLimits += 1;
      const waitMs = computeRateLimitBackoffMs(this.consecutiveRateLimits, err.retryAfterMs);
      this.backoffUntilMs = Date.now() + waitMs;
      this.phase = 'rate-limited';
      this.scheduleBackoffExpiry();
    } else {
      this.phase = 'error';
    }
    this.persistConfig();
  }

  private async executeSync(manual: boolean): Promise<{ ok: boolean; message: string }> {
    if (!this.binding || this.password === null) {
      return { ok: false, message: '尚未解锁同步配置。' };
    }
    if (this.inFlight) {
      this.rerunRequested = true;
      return { ok: true, message: '同步正在进行中…' };
    }
    const epoch = this.bindingEpoch;
    this.inFlight = true;
    this.lastPullAttemptMs = Date.now();
    this.phase = 'syncing';
    this.failedPeerId = null;
    try {
      const stateBefore = this.hosts.getState();
      const dirtyBefore = this.localDirty;
      const res = await syncOnce({
        binding: this.binding,
        password: this.password,
        key: this.key,
        localState: stateBefore,
        localMeta: this.meta,
        localDirty: dirtyBefore,
        lastPublishedHlc: this.lastPublishedHlc,
        deviceLabel: this.deviceLabel,
        peerCache: this.peerCache,
        verifyManifest: manual,
        deps: this.deps(),
      });

      if (epoch !== this.bindingEpoch) {
        return { ok: false, message: '同步配置已变更。' };
      }
      if (!res.ok) {
        this.handleSyncError(res);
        if (manual) M3eSnackbar.open(res.message, { duration: 4500 });
        return { ok: false, message: res.message };
      }

      this.consecutiveRateLimits = 0;
      this.backoffUntilMs = 0;
      this.peerCache = res.peerCache;
      this.lastPublishedHlc = res.lastPublishedHlc;
      this.lastSyncedAt = res.syncedAt;
      // Preserve dirty bit only if a fresh local edit occurred while the network pass was awaiting.
      const editedDuringSync = this.hosts.getState() !== stateBefore;
      if (editedDuringSync) {
        this.rerunRequested = true;
        this.localDirty = true;
      } else {
        this.meta = res.meta;
        this.localDirty = false;
        if (res.changed) {
          this.hosts.applySyncedState(res.state);
        }
      }
      if (res.conflicts.length > 0) {
        this.conflicts = [...res.conflicts, ...this.conflicts].slice(0, 200);
        M3eSnackbar.open(`同步完成，保留了 ${res.conflicts.length} 条冲突记录供查看。`, { duration: 4500 });
      }
      this.phase = 'idle';
      const summary =
        res.pulledPeers === 0 && !res.pushed
          ? '已是最新状态。'
          : `已同步（拉取 ${res.pulledPeers} 台设备${res.pushed ? '，已推送本机变更' : ''}）。`;
      this.statusMessage = summary;
      this.persistConfig();
      this.persistLocalStore();
      if (manual && res.conflicts.length === 0) {
        M3eSnackbar.open(summary, { duration: 2800 });
      }
      return { ok: true, message: summary };
    } finally {
      this.inFlight = false;
      if (epoch !== this.bindingEpoch) {
        this.rerunRequested = false;
      } else if (this.rerunRequested) {
        this.rerunRequested = false;
        void this.runAutoSync('write');
      }
    }
  }

  async inspectForBind(input: {
    baseUrl: string;
    username: string;
    password: string;
    passphrase: string;
    rememberMode: CredentialRememberMode;
  }): Promise<{ ok: true } | { ok: false; message: string }> {
    this.busyAction = true;
    try {
      const endpoint: WebDavEndpoint = {
        baseUrl: normalizeBaseUrl(input.baseUrl),
        username: input.username.trim(),
        password: input.password,
      };
      const res = await inspectRemoteVault(endpoint, this.deps());
      if (!res.ok) return { ok: false, message: res.message };

      let unlockedKey: SymmetricKeyHandle | null = null;
      if (res.kind === 'vault') {
        if (res.manifest.encryption.mode === 'aes-gcm-v1') {
          const unlock = await unlockVaultWithPassphrase(res.manifest, input.passphrase, webCryptoPort);
          if (!unlock.ok) return { ok: false, message: unlock.message };
          unlockedKey = unlock.key;
        } else if (input.passphrase.trim()) {
          return {
            ok: false,
            message: '远端仓库当前未启用端到端加密，请留空加密口令后再加入（加入后可在设置中切换加密）。',
          };
        }
      }

      this.pendingBind = {
        kind: res.kind,
        endpoint,
        passphrase: input.passphrase,
        rememberMode: input.rememberMode,
        manifest: res.kind === 'vault' ? res.manifest : undefined,
        remotePeerCount: res.kind === 'vault' ? res.peerFiles.length : 0,
        localHasData: hasUserData(this.hosts.getState()),
        unlockedKey,
      };
      return { ok: true };
    } finally {
      this.busyAction = false;
    }
  }

  cancelPendingBind(): void {
    this.pendingBind = null;
  }

  async confirmPendingBind(resolution: FirstBindResolution = 'merge'): Promise<{ ok: true } | { ok: false; message: string }> {
    const pending = this.pendingBind;
    if (!pending) return { ok: false, message: '没有待确认的绑定操作。' };
    this.busyAction = true;
    try {
      const res =
        pending.kind === 'empty'
          ? await initializeRemoteVault({
              endpoint: pending.endpoint,
              localState: this.hosts.getState(),
              localMeta: this.meta,
              deviceId: this.deviceId,
              deviceLabel: this.deviceLabel,
              passphrase: pending.passphrase.trim() ? pending.passphrase : null,
              deps: this.deps(),
            })
          : await joinRemoteVault({
              endpoint: pending.endpoint,
              manifest: pending.manifest!,
              key: pending.unlockedKey,
              localState: this.hosts.getState(),
              localMeta: this.meta,
              deviceId: this.deviceId,
              deviceLabel: this.deviceLabel,
              resolution,
              deps: this.deps(),
            });

      if (!res.ok) return { ok: false, message: res.message };

      this.bindingEpoch += 1;
      this.rememberMode = pending.rememberMode;
      this.binding = res.binding;
      this.meta = res.meta;
      this.peerCache = res.peerCache;
      this.lastPublishedHlc = res.lastPublishedHlc;
      this.lastSyncedAt = res.syncedAt;
      this.localDirty = false;
      this.backoffUntilMs = 0;
      this.consecutiveRateLimits = 0;
      this.failedPeerId = null;
      await this.saveSecrets(pending.endpoint.password, res.key);

      if (res.conflicts.length > 0) {
        this.conflicts = [...res.conflicts, ...this.conflicts].slice(0, 200);
      }
      this.pendingBind = null;
      this.phase = 'idle';
      this.statusMessage = '已绑定并完成首次同步。';
      this.hosts.applySyncedState(res.state);
      this.persistConfig();
      this.persistLocalStore();
      M3eSnackbar.open('WebDAV 仓库已绑定并完成同步。', { duration: 3500 });
      return { ok: true };
    } finally {
      this.busyAction = false;
    }
  }

  async unlockSession(password: string, passphrase: string): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!this.binding) return { ok: false, message: '尚未绑定仓库。' };
    this.busyAction = true;
    try {
      let key: SymmetricKeyHandle | null = null;
      if (this.binding.manifest.encryption.mode === 'aes-gcm-v1') {
        const res = await unlockVaultWithPassphrase(this.binding.manifest, passphrase, webCryptoPort);
        if (!res.ok) return { ok: false, message: res.message };
        key = res.key;
      }
      await this.saveSecrets(password, key);
      this.phase = 'idle';
      this.statusMessage = '已解锁。';
      void this.syncNow();
      return { ok: true };
    } finally {
      this.busyAction = false;
    }
  }

  async rekeyVault(newPassphrase: string | null): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!this.binding || this.password === null) {
      return { ok: false, message: '请先绑定并解锁 WebDAV 仓库。' };
    }
    this.busyAction = true;
    try {
      const res = await rekeyRemoteVault({
        binding: this.binding,
        password: this.password,
        currentKey: this.key,
        newPassphrase: newPassphrase && newPassphrase.trim() ? newPassphrase : null,
        localState: this.hosts.getState(),
        localMeta: this.meta,
        deviceLabel: this.deviceLabel,
        deps: this.deps(),
      });
      if (!res.ok) {
        this.handleSyncError(res);
        return { ok: false, message: res.message };
      }
      this.bindingEpoch += 1;
      this.binding = res.binding;
      this.meta = res.meta;
      this.peerCache = {};
      this.lastPublishedHlc = res.lastPublishedHlc;
      this.lastSyncedAt = res.syncedAt;
      this.localDirty = false;
      this.failedPeerId = null;
      await this.saveSecrets(this.password, res.key);
      if (res.conflicts.length > 0) {
        this.conflicts = [...res.conflicts, ...this.conflicts].slice(0, 200);
      }
      this.hosts.applySyncedState(res.state);
      this.phase = 'idle';
      this.statusMessage =
        res.binding.manifest.encryption.mode === 'aes-gcm-v1'
          ? '已更新端到端加密并重建仓库 ID，其他设备需重新绑定。'
          : '已切换为明文模式并重建仓库 ID，其他设备需重新绑定。';
      this.persistConfig();
      this.persistLocalStore();
      M3eSnackbar.open(this.statusMessage, { duration: 4500 });
      return { ok: true };
    } finally {
      this.busyAction = false;
    }
  }

  async retirePeer(peerDeviceId: string, forceCorrupt = false): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!this.binding || this.password === null) {
      return { ok: false, message: '请先绑定并解锁 WebDAV 仓库。' };
    }
    this.busyAction = true;
    try {
      const res = await removeRemotePeer({
        binding: this.binding,
        password: this.password,
        key: this.key,
        peerDeviceId,
        localState: this.hosts.getState(),
        localMeta: this.meta,
        deviceLabel: this.deviceLabel,
        peerCache: this.peerCache,
        forceCorrupt,
        deps: this.deps(),
      });
      if (!res.ok) return { ok: false, message: res.message };
      this.meta = res.meta;
      this.peerCache = res.peerCache;
      if (res.lastPublishedHlc) this.lastPublishedHlc = res.lastPublishedHlc;
      if (res.conflicts.length > 0) {
        this.conflicts = [...res.conflicts, ...this.conflicts].slice(0, 200);
      }
      if (this.failedPeerId === peerDeviceId) {
        this.failedPeerId = null;
        this.phase = 'idle';
        this.statusMessage = `已移除损坏设备快照（${peerDeviceId}）。`;
      }
      this.hosts.applySyncedState(res.state);
      this.persistConfig();
      this.persistLocalStore();
      M3eSnackbar.open(forceCorrupt ? '已强制移除损坏的远端设备快照。' : '已合并并移除旧设备快照。', {
        duration: 3200,
      });
      return { ok: true };
    } finally {
      this.busyAction = false;
    }
  }

  /** Disconnects WebDAV binding and clears local credentials (used manually or on JSON backup restore). */
  async disconnect(resetMetadataForState?: AppState): Promise<void> {
    this.bindingEpoch += 1;
    this.rerunRequested = false;
    this.clearTimers();
    this.binding = null;
    this.password = null;
    this.key = null;
    this.pendingBind = null;
    this.peerCache = {};
    this.lastPublishedHlc = '';
    this.lastSyncedAt = null;
    this.localDirty = false;
    this.backoffUntilMs = 0;
    this.consecutiveRateLimits = 0;
    this.failedPeerId = null;
    this.phase = 'unbound';
    this.statusMessage = '';
    if (resetMetadataForState) {
      this.meta = ensureSyncMetadata(resetMetadataForState, createEmptySyncMeta(), this.deviceId || 'device', Date.now());
      this.conflicts = [];
    }
    saveStoredSyncConfig(null);
    await getCredentialStore().clear();
    this.persistLocalStore();
  }

  resolveConflict(conflictId: string, action: 'keep-winner' | 'restore-loser'): void {
    const record = this.conflicts.find((c) => c.id === conflictId);
    if (!record) return;
    if (action === 'restore-loser') {
      const prev = this.hosts.getState();
      const restored = restoreConflictLoser(prev, record, this.hosts.nowIso());
      if (!restored.ok) {
        M3eSnackbar.open(restored.message, { duration: 3500 });
        return;
      }
      this.recordLocalCommit(prev, restored.state);
      this.hosts.applySyncedState(restored.state);
      M3eSnackbar.open('已恢复该冲突版本并安排同步。', { duration: 3000 });
    }
    this.conflicts = this.conflicts.filter((c) => c.id !== conflictId);
    this.persistLocalStore();
  }

  clearAllConflicts(): void {
    this.conflicts = [];
    this.persistLocalStore();
  }
}
