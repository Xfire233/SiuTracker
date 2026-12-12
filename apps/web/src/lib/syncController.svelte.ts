import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  base64Encode,
  computeRateLimitBackoffMs,
  createEmptySyncMeta,
  ensureSyncMetadata,
  initializeRemoteVault,
  inspectRemoteVault,
  isPeerStale,
  isCorruptPeerError,
  joinRemoteVault,
  normalizeBaseUrl,
  rebaseSyncResult,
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
  type HttpRequest,
  type PeerCacheEntry,
  type SymmetricKeyHandle,
  type SyncBinding,
  type SyncError,
  type SyncMetadata,
  type VaultManifest,
  type WebDavEndpoint,
} from '@siutracker/core';
import { loadSyncLocalStore, type SyncLocalStore } from './db';
import {
  getCredentialStore,
  getOrCreateLocalDeviceId,
  loadLocalDeviceLabel,
  loadStoredSyncConfig,
  saveLocalDeviceLabel,
  saveStoredSyncConfig,
  type CredentialRememberMode,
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
  persistSnapshot: (state: AppState, sync: SyncLocalStore) => Promise<void>;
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

type ActionResult = { ok: true; message: string } | { ok: false; message: string };

interface SyncResult {
  state: AppState;
  meta: SyncMetadata;
  peerCache: Record<string, PeerCacheEntry>;
  conflicts: ConflictRecord[];
  lastPublishedHlc?: string;
  syncedAt?: string;
  changed?: boolean;
}

const CANCELLED = { ok: false, message: '同步配置已变更，本次操作已取消。' } as const;
const UNSAVED = { ok: false, message: '本机数据尚未保存，请先重试本地保存。' } as const;
const CONFIG_ERROR = '无法保存同步设置，请检查本机存储权限和剩余空间。';

export class SyncController {
  deviceId = $state('');
  deviceLabel = $state('');
  binding = $state.raw<SyncBinding | null>(null);
  rememberMode = $state<CredentialRememberMode>('local');
  wifiOnly = $state(false);
  phase = $state<SyncPhase>('unbound');
  statusMessage = $state('');
  failedPeerId = $state<string | null>(null);
  lastSyncedAt = $state<string | null>(null);
  backoffUntilMs = $state(0);
  peerCache = $state.raw<Record<string, PeerCacheEntry>>({});
  conflicts = $state.raw<ConflictRecord[]>([]);
  pendingBind = $state.raw<PendingBindPrompt | null>(null);
  busyAction = $state(false);

  private meta: SyncMetadata = createEmptySyncMeta();
  private password: string | null = null;
  private key: SymmetricKeyHandle | null = null;
  private lastPublishedHlc = '';
  private localDirty = false;
  private lastPullAttemptMs = 0;
  private consecutiveRateLimits = 0;
  private rerunRequested = false;
  private bindingEpoch = 0;
  private debounceTimer: number | null = null;
  private backoffTimer: number | null = null;
  private hosts: SyncHostHooks;
  private initialized = false;
  private persisted = Promise.resolve(true);
  private secretMutation = Promise.resolve();
  private bindPreviewState: AppState | null = null;
  private requests: AbortController | null = null;

  peerList = $derived(
    Object.values(this.peerCache)
      .map((peer) => ({ ...peer, stale: isPeerStale(peer.lastSyncedAt, Date.now()) }))
      .sort((a, b) => (a.lastSyncedAt < b.lastSyncedAt ? 1 : -1)),
  );

  stalePeerCount = $derived(this.peerList.filter((p) => p.stale).length);

  constructor(hosts: SyncHostHooks) {
    this.hosts = hosts;
  }

  private deps(epoch: number) {
    const requests = this.requests ??= new AbortController();
    return {
      http: {
        request: (req: HttpRequest) => {
          // Native traffic may already have been dispatched. Even then, no
          // later PUT/DELETE may run after a backup restore or unbind.
          if (epoch !== this.bindingEpoch) throw new Error(CANCELLED.message);
          return webHttpPort.request({ ...req, signal: requests.signal });
        },
      },
      crypto: webCryptoPort,
      nowIso: () => this.hosts.nowIso(),
      nowMs: () => Date.now(),
      nextId: () => this.hosts.nextId(),
    };
  }

  private persistConfig(): boolean {
    if (!this.binding) return true;
    const saved = saveStoredSyncConfig({
      binding: this.binding,
      rememberMode: this.rememberMode,
      wifiOnly: this.wifiOnly,
      lastPublishedHlc: this.lastPublishedHlc,
      lastSyncedAt: this.lastSyncedAt,
      localDirty: this.localDirty,
      backoffUntilMs: this.backoffUntilMs,
      consecutiveRateLimits: this.consecutiveRateLimits,
    });
    if (!saved) {
      if (this.phase !== 'locked') this.phase = 'error';
      this.statusMessage = CONFIG_ERROR;
    }
    return saved;
  }

  // Enqueue synchronously with the matching immutable AppState. The host
  // serializes both stores in one transaction and owns the retry prompt.
  private persistLocalStore(state: AppState): Promise<boolean> {
    const epoch = this.bindingEpoch;
    const save = this.hosts.persistSnapshot(state, {
      meta: this.meta, peerCache: this.peerCache, conflicts: this.conflicts,
    });
    this.persisted = save.then(() => true, () => {
      if (epoch === this.bindingEpoch && this.binding) {
        this.localDirty = true;
        if (this.phase !== 'locked') this.phase = 'error';
        this.statusMessage = UNSAVED.message;
      }
      return false;
    });
    return this.persisted;
  }

  async retryPersistence(): Promise<void> {
    const epoch = this.bindingEpoch;
    if (await this.persistLocalStore(this.hosts.getState()) && epoch === this.bindingEpoch && this.binding) {
      this.persistConfig();
      if (this.localDirty) await this.runAutoSync('write');
    }
  }

  private clearTimers(): void {
    this.requests?.abort();
    this.requests = null;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    if (this.backoffTimer !== null) window.clearTimeout(this.backoffTimer);
    this.debounceTimer = null;
    this.backoffTimer = null;
  }

  private scheduleBackoffExpiry(): void {
    if (this.backoffTimer !== null) window.clearTimeout(this.backoffTimer);
    const remaining = this.backoffUntilMs - Date.now();
    this.backoffTimer = window.setTimeout(() => {
      this.backoffTimer = null;
      if (this.backoffUntilMs > Date.now()) {
        this.scheduleBackoffExpiry();
        return;
      }
      this.backoffUntilMs = 0;
      if (this.phase === 'rate-limited') {
        this.phase = 'idle';
        this.statusMessage = '限流等待已结束，可继续同步。';
      }
      this.persistConfig();
      void this.runAutoSync('write');
    }, Math.min(remaining, 2_147_483_000));
  }

  private async saveSecrets(
    epoch: number, mode: CredentialRememberMode, password: string, key: SymmetricKeyHandle | null,
  ): Promise<boolean> {
    const rawKeyB64 = key ? base64Encode(await webCryptoPort.exportKeyRaw(key)) : null;
    if (epoch !== this.bindingEpoch) return false;
    const write = this.secretMutation.then(async () => {
      if (epoch === this.bindingEpoch) await getCredentialStore().write(mode, { password, rawKeyB64 });
    });
    // A disconnect during a native write must clear *after* that write.
    this.secretMutation = write.catch(() => undefined);
    await write;
    if (epoch !== this.bindingEpoch) return false;
    this.password = password;
    this.key = key;
    this.rememberMode = mode;
    return true;
  }

  async init(currentState: AppState): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const epoch = this.bindingEpoch;
    this.deviceId = getOrCreateLocalDeviceId();
    this.deviceLabel = loadLocalDeviceLabel();
    const cfg = loadStoredSyncConfig();
    if (cfg) this.deviceId = cfg.binding.deviceId;
    const local = await loadSyncLocalStore();
    if (epoch !== this.bindingEpoch) return;
    this.meta = ensureSyncMetadata(currentState, local.meta, this.deviceId, Date.now());
    this.conflicts = local.conflicts;
    if (!cfg) return;
    if (cfg.lastPublishedHlc && !local.meta?.hlc) {
      // The binding can outlive IndexedDB. Do not replace the sole remote
      // snapshot with a newly created empty local library on startup.
      await this.disconnect();
      M3eSnackbar.open('本机同步记录缺失，已停止自动同步。请重新连接网盘以恢复数据。', { duration: 5000 });
      return;
    }

    this.binding = cfg.binding;
    this.peerCache = local.peerCache;
    this.rememberMode = cfg.rememberMode;
    this.wifiOnly = cfg.wifiOnly;
    this.lastPublishedHlc = cfg.lastPublishedHlc;
    this.lastSyncedAt = cfg.lastSyncedAt;
    this.localDirty = cfg.localDirty || this.meta.hlc !== this.lastPublishedHlc;
    this.backoffUntilMs = cfg.backoffUntilMs;
    this.consecutiveRateLimits = cfg.consecutiveRateLimits;
    this.phase = 'locked';
    try {
      const secrets = await getCredentialStore().read(this.rememberMode);
      if (epoch !== this.bindingEpoch) return;
      if (!secrets) {
        this.statusMessage = '请重新输入网盘凭据以恢复同步。';
        return;
      }
      if (cfg.binding.manifest.encryption.mode === 'aes-gcm-v1') {
        if (!secrets.rawKeyB64) {
          this.statusMessage = '请输入端到端加密口令以解锁同步。';
          return;
        }
        const unlocked = await unlockVaultWithRawKey(cfg.binding.manifest, secrets.rawKeyB64, webCryptoPort);
        if (epoch !== this.bindingEpoch) return;
        if (!unlocked.ok) {
          this.statusMessage = unlocked.message;
          return;
        }
        this.key = unlocked.key;
      }
      this.password = secrets.password;
    } catch {
      if (epoch === this.bindingEpoch) this.statusMessage = '本机凭据读取失败，请重新解锁。';
      return;
    }
    if (this.backoffUntilMs > Date.now()) {
      this.phase = 'rate-limited';
      this.scheduleBackoffExpiry();
      return;
    }
    this.phase = 'idle';
    // Give startup trash purging a chance to record and persist tombstones.
    window.setTimeout(() => {
      if (epoch === this.bindingEpoch) void this.runAutoSync('resume');
    }, 0);
  }

  dispose(): void {
    this.bindingEpoch += 1;
    this.clearTimers();
  }

  updateDeviceLabel(nextLabel: string): void {
    const cleaned = nextLabel.trim();
    if (!cleaned || cleaned === this.deviceLabel) return;
    this.deviceLabel = cleaned;
    saveLocalDeviceLabel(cleaned);
    this.scheduleWrite();
  }

  setWifiOnly(enabled: boolean): void {
    this.wifiOnly = enabled;
    this.persistConfig();
    if (!enabled && this.localDirty) void this.runAutoSync('write');
  }

  recordLocalCommit(prev: AppState, next: AppState): void {
    const res = recordStateDelta(prev, next, this.meta, this.deviceId, Date.now(), true);
    this.meta = res.meta;
    void this.persistLocalStore(next);
    if (res.dirty) this.scheduleWrite();
  }

  private scheduleWrite(): void {
    if (!this.binding) return;
    this.localDirty = true;
    this.persistConfig();
    if (this.phase === 'locked' || this.phase === 'rate-limited') return;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (this.localDirty) void this.runAutoSync('write');
    }, SYNC_WRITE_DEBOUNCE_MS);
  }

  handleForegroundResume(): void {
    void this.runAutoSync('resume');
  }

  handleBackgroundHide(): void {
    if (!this.binding || !this.localDirty) return;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    void this.runAutoSync('flush');
  }

  handleOnline(): void {
    void this.runAutoSync(this.localDirty || this.phase === 'error' ? 'write' : 'resume');
  }

  async runAutoSync(trigger: 'resume' | 'write' | 'flush'): Promise<void> {
    if (!this.binding || this.password === null || this.phase === 'locked') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this.backoffUntilMs > Date.now()) return;
    if (trigger === 'resume' && !this.localDirty && Date.now() - this.lastPullAttemptMs < SYNC_FOREGROUND_COOLDOWN_MS) return;
    const epoch = this.bindingEpoch;
    try {
      if (this.wifiOnly && !(await networkWifiCheck())) return;
    } catch {
      if (epoch === this.bindingEpoch) this.statusMessage = '无法确认 Wi-Fi 连接，已暂停自动同步。';
      return;
    }
    if (epoch !== this.bindingEpoch) return;
    if (this.busyAction) {
      this.rerunRequested = true;
      return;
    }
    await this.executeSync(false);
  }

  async syncNow(): Promise<ActionResult> {
    const result = await this.executeSync(true);
    if (result !== CANCELLED) M3eSnackbar.open(result.message, { duration: result.ok ? 2800 : 4500 });
    return result;
  }

  private fail(error: SyncError): ActionResult {
    this.failedPeerId = isCorruptPeerError(error) ? error.peerDeviceId ?? null : null;
    this.statusMessage = error.message;
    this.lastPullAttemptMs = 0;
    if (error.code === 'RATE_LIMITED') {
      this.consecutiveRateLimits += 1;
      this.backoffUntilMs = Date.now() + computeRateLimitBackoffMs(this.consecutiveRateLimits, error.retryAfterMs);
      this.phase = this.password === null ? 'locked' : 'rate-limited';
      this.scheduleBackoffExpiry();
    } else if (error.code === 'AUTH_FAILED' || this.password === null) {
      this.password = null;
      this.key = null;
      this.phase = 'locked';
    } else {
      this.phase = 'error';
    }
    this.persistConfig();
    return { ok: false, message: error.message };
  }

  /** One writer for sync, bind, unlock, key rotation and retirement. A backup
   * restore invalidates all continuations without blocking local editing. */
  private async runExclusive(action: (epoch: number) => Promise<ActionResult>): Promise<ActionResult> {
    if (this.busyAction) return { ok: false, message: '已有同步操作正在进行，请稍后再试。' };
    if (this.backoffUntilMs > Date.now()) return { ok: false, message: '服务器正在限流，请稍后再试。' };
    const epoch = this.bindingEpoch;
    this.busyAction = true;
    try {
      // Wait for the *latest* commit, not only the one active on entry.
      for (;;) {
        const pending = this.persisted;
        const saved = await pending;
        if (epoch !== this.bindingEpoch) return CANCELLED;
        if (pending !== this.persisted) continue;
        if (!saved) return UNSAVED;
        break;
      }
      const result = await action(epoch);
      return epoch === this.bindingEpoch ? result : CANCELLED;
    } catch {
      if (epoch !== this.bindingEpoch) return CANCELLED;
      const message = '同步未完成，请检查安全连接、加密和本机存储权限后重试。';
      this.lastPullAttemptMs = 0;
      if (this.binding) {
        this.phase = this.password === null ? 'locked' : 'error';
        this.statusMessage = message;
      }
      return { ok: false, message };
    } finally {
      if (epoch === this.bindingEpoch) {
        this.busyAction = false;
        if (this.rerunRequested) {
          this.rerunRequested = false;
          void this.runAutoSync('write');
        }
      }
    }
  }

  private async commitResult(
    epoch: number, before: AppState, label: string, result: SyncResult, message: string,
  ): Promise<ActionResult> {
    if (epoch !== this.bindingEpoch) return CANCELLED;
    const latest = this.hosts.getState();
    const edited = latest !== before;
    const merged = edited
      ? rebaseSyncResult(before, latest, this.meta, result, this.deviceId, this.hosts.nowIso(), () => this.hosts.nextId())
      : result;
    const unchanged = merged.state === latest && merged.meta === this.meta &&
      result.peerCache === this.peerCache && !merged.conflicts.length;
    this.meta = merged.meta;
    this.peerCache = result.peerCache;
    this.failedPeerId = null;
    this.consecutiveRateLimits = 0;
    this.backoffUntilMs = 0;
    if (result.lastPublishedHlc !== undefined) this.localDirty = false;
    if (edited || label !== this.deviceLabel) {
      this.localDirty = true;
      this.rerunRequested = true;
    }
    if (merged.conflicts.length) this.conflicts = [...merged.conflicts, ...this.conflicts].slice(0, 200);
    if (merged.changed !== false && merged.state !== latest) this.hosts.applySyncedState(merged.state);
    const saved = await (unchanged ? this.persisted : this.persistLocalStore(this.hosts.getState()));
    if (epoch !== this.bindingEpoch) return CANCELLED;
    if (!saved) return UNSAVED;
    if (result.lastPublishedHlc !== undefined) this.lastPublishedHlc = result.lastPublishedHlc;
    if (result.syncedAt) this.lastSyncedAt = result.syncedAt;
    if (this.localDirty) message = '本次操作已完成，本机仍有变更待同步。';
    if (merged.conflicts.length) message += ` 已保留 ${merged.conflicts.length} 条冲突记录。`;
    this.phase = 'idle';
    this.statusMessage = message;
    if (!this.persistConfig()) return { ok: false, message: CONFIG_ERROR };
    return { ok: true, message };
  }

  private executeSync(manual: boolean, unlock?: { password: string; passphrase: string }): Promise<ActionResult> {
    return this.runExclusive(async (epoch) => {
      const binding = this.binding;
      const password = unlock?.password ?? this.password;
      if (!binding || password === null) return { ok: false, message: '尚未绑定或解锁同步配置。' };
      const before = this.hosts.getState();
      const label = this.deviceLabel;
      const localMeta = this.meta;
      const localDirty = this.localDirty;
      let key = this.key;
      if (unlock && binding.manifest.encryption.mode === 'aes-gcm-v1') {
        const opened = await unlockVaultWithPassphrase(binding.manifest, unlock.passphrase, webCryptoPort);
        if (epoch !== this.bindingEpoch) return CANCELLED;
        if (!opened.ok) return opened;
        key = opened.key;
      }
      this.lastPullAttemptMs = Date.now();
      if (!unlock) this.phase = 'syncing';
      this.failedPeerId = null;
      const res = await syncOnce({
        binding, password, key, localState: before, localMeta, localDirty,
        lastPublishedHlc: this.lastPublishedHlc, deviceLabel: label, peerCache: this.peerCache,
        verifyManifest: manual, deps: this.deps(epoch),
      });
      if (epoch !== this.bindingEpoch) return CANCELLED;
      // An integrity error is still a failed sync, but authenticated users
      // must be able to inspect and remove a damaged retired peer.
      if (unlock && (res.ok || isCorruptPeerError(res))) {
        if (!(await this.saveSecrets(epoch, this.rememberMode, password, key))) return CANCELLED;
        if (epoch !== this.bindingEpoch) return CANCELLED;
      }
      if (!res.ok) return this.fail(res);
      const summary = res.pulledPeers === 0 && !res.pushed
        ? '已是最新状态。'
        : `已同步（拉取 ${res.pulledPeers} 台设备${res.pushed ? '，已推送本机变更' : ''}）。`;
      const result = await this.commitResult(epoch, before, label, res, summary);
      if (!manual && result.ok && res.conflicts.length) M3eSnackbar.open(result.message, { duration: 4500 });
      return result;
    });
  }

  inspectForBind(input: {
    baseUrl: string;
    username: string;
    password: string;
    passphrase: string;
    rememberMode: CredentialRememberMode;
  }): Promise<ActionResult> {
    return this.runExclusive(async (epoch) => {
      if (this.binding) return { ok: false, message: '请先断开已连接的网盘。' };
      this.pendingBind = null;
      this.bindPreviewState = null;
      const endpoint = {
        baseUrl: normalizeBaseUrl(input.baseUrl), username: input.username.trim(), password: input.password,
      };
      const res = await inspectRemoteVault(endpoint, this.deps(epoch));
      if (epoch !== this.bindingEpoch) return CANCELLED;
      if (!res.ok) return res;
      let unlockedKey: SymmetricKeyHandle | null = null;
      if (res.kind === 'vault') {
        if (res.manifest.encryption.mode === 'aes-gcm-v1') {
          const unlock = await unlockVaultWithPassphrase(res.manifest, input.passphrase, webCryptoPort);
          if (epoch !== this.bindingEpoch) return CANCELLED;
          if (!unlock.ok) return unlock;
          unlockedKey = unlock.key;
        } else if (input.passphrase.trim()) {
          return { ok: false, message: '远端仓库未启用加密，请留空加密口令后再加入。' };
        }
      }
      this.bindPreviewState = this.hosts.getState();
      this.pendingBind = {
        kind: res.kind, endpoint, passphrase: input.passphrase, rememberMode: input.rememberMode,
        manifest: res.kind === 'vault' ? res.manifest : undefined,
        remotePeerCount: res.kind === 'vault' ? res.peerFiles.length : 0,
        localHasData: hasUserData(this.bindPreviewState), unlockedKey,
      };
      return { ok: true, message: '已检查网盘。' };
    });
  }

  cancelPendingBind(): void {
    if (!this.pendingBind) return;
    if (this.busyAction) {
      // Escape / system back can dismiss the dialog while a request is pending.
      void this.disconnect();
      return;
    }
    this.pendingBind = null;
    this.bindPreviewState = null;
  }

  confirmPendingBind(resolution: FirstBindResolution = 'merge'): Promise<ActionResult> {
    return this.runExclusive(async (epoch) => {
      const pending = this.pendingBind;
      if (!pending || this.binding) return { ok: false, message: '没有待确认的绑定操作。' };
      const before = this.hosts.getState();
      if (resolution === 'remote-overwrite' && before !== this.bindPreviewState) {
        return { ok: false, message: '检查后本机数据已变更，请取消并重新检查，或选择合并。' };
      }
      const common = {
        endpoint: pending.endpoint, localState: before, localMeta: this.meta,
        deviceId: this.deviceId, deviceLabel: this.deviceLabel, deps: this.deps(epoch),
      };
      const res = pending.kind === 'empty'
        ? await initializeRemoteVault({ ...common, passphrase: pending.passphrase.trim() ? pending.passphrase : null })
        : await joinRemoteVault({ ...common, manifest: pending.manifest!, key: pending.unlockedKey, resolution });
      if (epoch !== this.bindingEpoch) return CANCELLED;
      if (!res.ok) return res;
      if (resolution === 'remote-overwrite' && before !== this.hosts.getState()) {
        return { ok: false, message: '本机数据已变更，为避免丢失新内容，已取消覆盖。请重新确认。' };
      }
      if (!(await this.saveSecrets(epoch, pending.rememberMode, pending.endpoint.password, res.key))) return CANCELLED;
      if (epoch !== this.bindingEpoch) return CANCELLED;
      this.binding = res.binding;
      this.pendingBind = null;
      this.bindPreviewState = null;
      if (resolution === 'remote-overwrite' && before !== this.hosts.getState()) {
        await this.disconnect();
        return { ok: false, message: '绑定期间本机有新修改，已取消覆盖。请重新检查。' };
      }
      if (resolution === 'remote-overwrite') this.conflicts = [];
      const result = await this.commitResult(epoch, before, common.deviceLabel, res, '已绑定并完成首次同步。');
      if (result.ok) M3eSnackbar.open(result.message, { duration: 3500 });
      return result;
    });
  }

  unlockSession(password: string, passphrase: string): Promise<ActionResult> {
    return this.executeSync(true, { password, passphrase });
  }

  rekeyVault(newPassphrase: string | null): Promise<ActionResult> {
    return this.runExclusive(async (epoch) => {
      if (!this.binding || this.password === null) return { ok: false, message: '请先绑定并解锁 WebDAV 仓库。' };
      const before = this.hosts.getState();
      const label = this.deviceLabel;
      const res = await rekeyRemoteVault({
        binding: this.binding, password: this.password, currentKey: this.key,
        newPassphrase: newPassphrase?.trim() ? newPassphrase : null,
        localState: before, localMeta: this.meta, deviceLabel: label, deps: this.deps(epoch),
      });
      if (epoch !== this.bindingEpoch) return CANCELLED;
      if (!res.ok) return this.fail(res);
      if (!(await this.saveSecrets(epoch, this.rememberMode, this.password, res.key))) return CANCELLED;
      if (epoch !== this.bindingEpoch) return CANCELLED;
      this.binding = res.binding;
      const message = res.binding.manifest.encryption.mode === 'aes-gcm-v1'
        ? '已更新端到端加密，其他设备需重新绑定。'
        : '已切换为明文模式，其他设备需重新绑定。';
      const result = await this.commitResult(epoch, before, label, res, message);
      if (result.ok) M3eSnackbar.open(result.message, { duration: 4500 });
      return result;
    });
  }

  retirePeer(peerDeviceId: string, forceCorrupt = false): Promise<ActionResult> {
    return this.runExclusive(async (epoch) => {
      if (!this.binding || this.password === null) return { ok: false, message: '请先绑定并解锁 WebDAV 仓库。' };
      if (forceCorrupt && this.failedPeerId !== peerDeviceId) return { ok: false, message: '请重新同步并确认设备状态。' };
      const before = this.hosts.getState();
      const label = this.deviceLabel;
      const res = await removeRemotePeer({
        binding: this.binding, password: this.password, key: this.key, peerDeviceId,
        localState: before, localMeta: this.meta, deviceLabel: label, peerCache: this.peerCache,
        forceCorrupt, deps: this.deps(epoch),
      });
      if (epoch !== this.bindingEpoch) return CANCELLED;
      if (!res.ok) return this.fail(res);
      const result = await this.commitResult(epoch, before, label, res, '已移除远端设备快照。');
      if (result.ok) M3eSnackbar.open(result.message, { duration: 3200 });
      return result;
    });
  }

  async disconnect(resetMetadataForState?: AppState): Promise<void> {
    const epoch = ++this.bindingEpoch;
    this.busyAction = false;
    this.rerunRequested = false;
    this.clearTimers();
    this.bindPreviewState = null;
    this.binding = null;
    this.password = null;
    this.key = null;
    this.pendingBind = null;
    this.peerCache = {};
    this.lastPublishedHlc = '';
    this.lastSyncedAt = null;
    this.lastPullAttemptMs = 0;
    this.localDirty = false;
    this.backoffUntilMs = 0;
    this.consecutiveRateLimits = 0;
    this.failedPeerId = null;
    this.phase = 'unbound';
    this.statusMessage = '';
    if (resetMetadataForState) {
      this.meta = ensureSyncMetadata(resetMetadataForState, null, this.deviceId, Date.now());
      this.conflicts = [];
    }
    const removed = saveStoredSyncConfig(null);
    const persisted = this.persistLocalStore(resetMetadataForState ?? this.hosts.getState());
    const clear = this.secretMutation.then(() => getCredentialStore().clear());
    this.secretMutation = clear.catch(() => undefined);
    const cleared = await clear.then(() => true, () => false);
    if ((!removed || !cleared) && epoch === this.bindingEpoch) {
      this.statusMessage = '已停止同步，但本机凭据或连接设置未能完全清除，请检查存储权限。';
      M3eSnackbar.open(this.statusMessage, { duration: 5000 });
    }
    await persisted;
  }

  resolveConflict(conflictId: string, action: 'keep-winner' | 'restore-loser'): void {
    const record = this.conflicts.find((c) => c.id === conflictId);
    if (!record) return;
    const prev = this.hosts.getState();
    if (action === 'restore-loser') {
      const restored = restoreConflictLoser(prev, record, this.hosts.nowIso());
      if (!restored.ok) {
        M3eSnackbar.open(restored.message, { duration: 3500 });
        return;
      }
      this.conflicts = this.conflicts.filter((c) => c.id !== conflictId);
      this.hosts.applySyncedState(restored.state);
      this.recordLocalCommit(prev, restored.state);
      M3eSnackbar.open('已恢复该冲突版本。', { duration: 3000 });
      return;
    }
    this.conflicts = this.conflicts.filter((c) => c.id !== conflictId);
    void this.persistLocalStore(prev);
  }

  clearAllConflicts(): void {
    this.conflicts = [];
    void this.persistLocalStore(this.hosts.getState());
  }
}
