<script lang="ts">
  import type { ConflictRecord, FirstBindResolution } from '@siutracker/core';
  import { store } from '../lib/store.svelte';
  import type { CredentialRememberMode } from '../lib/syncStorage';
  import Icon from './Icon.svelte';

  interface Props {
    onExportJsonBackup: () => void;
  }

  let { onExportJsonBackup }: Props = $props();

  let baseUrl = $state('');
  let username = $state('');
  let password = $state('');
  let passphrase = $state('');
  let rememberMode = $state<CredentialRememberMode>('local');
  let formError = $state('');

  let bindResolution = $state<FirstBindResolution>('merge');
  let bindError = $state('');

  let unlockPassword = $state('');
  let unlockPassphrase = $state('');
  let unlockError = $state('');

  let rekeyOpen = $state(false);
  let rekeyPassphrase = $state('');
  let rekeyConfirm = $state('');
  let rekeyDisable = $state(false);
  let rekeyError = $state('');

  let labelDraft = $derived(store.sync.deviceLabel);

  const FIELD_LABELS: Record<string, string> = {
    title: '标题',
    note: '备注',
    status: '状态',
    parent: '父项位置',
    priority: '优先级',
    pin: '置顶',
    focus: '今日焦点',
    schedule: '计划时间',
    due: '截止时间',
    recurrence: '重复规则',
    reminder: '提醒时刻',
    tags: '标签',
    childSort: '子项排序',
    deleted: '软删除状态',
    calendar: '外部日历关联',
    name: '标签名',
    color: '标签颜色',
    order: '顺序',
    customPage: '自定义页面',
  };

  const REASON_LABELS: Record<ConflictRecord['reason'], string> = {
    'concurrent-edit': '并发修改',
    'cycle-broken': '移树成环已升根',
    'duplicate-tag-name': '并发同名标签',
  };

  const PHASE_LABELS = {
    unbound: '未绑定',
    locked: '待解锁',
    idle: '已就绪',
    syncing: '同步中…',
    error: '已暂停（需处理）',
    'rate-limited': '限流暂停中',
  } as const;

  let isEncrypted = $derived(store.sync.binding?.manifest.encryption.mode === 'aes-gcm-v1');

  let bothNonEmpty = $derived(
    Boolean(
      store.sync.pendingBind &&
        store.sync.pendingBind.kind === 'vault' &&
        store.sync.pendingBind.localHasData &&
        store.sync.pendingBind.remotePeerCount > 0,
    ),
  );

  function formatConflictValue(val: unknown): string {
    if (val === null || val === undefined) return '（空）';
    if (typeof val === 'string') return val.length > 80 ? `${val.slice(0, 79)}…` : val || '（空）';
    if (typeof val === 'boolean' || typeof val === 'number') return String(val);
    try {
      const s = JSON.stringify(val);
      return s.length > 100 ? `${s.slice(0, 99)}…` : s;
    } catch {
      return '（复合值）';
    }
  }

  function formatTime(iso: string | null): string {
    if (!iso) return '从未';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  async function handleInspect(): Promise<void> {
    formError = '';
    bindError = '';
    bindResolution = 'merge';
    const res = await store.sync.inspectForBind({
      baseUrl,
      username,
      password,
      passphrase,
      rememberMode,
    });
    if (!res.ok) formError = res.message;
  }

  async function handleConfirmBind(): Promise<void> {
    bindError = '';
    const res = await store.sync.confirmPendingBind(bothNonEmpty ? bindResolution : 'merge');
    if (!res.ok) {
      bindError = res.message;
      return;
    }
    password = '';
    passphrase = '';
  }

  async function handleUnlock(): Promise<void> {
    unlockError = '';
    const res = await store.sync.unlockSession(unlockPassword, unlockPassphrase);
    if (!res.ok) {
      unlockError = res.message;
      return;
    }
    unlockPassword = '';
    unlockPassphrase = '';
  }

  function openRekey(): void {
    rekeyPassphrase = '';
    rekeyConfirm = '';
    rekeyDisable = false;
    rekeyError = '';
    rekeyOpen = true;
  }

  async function handleRekey(): Promise<void> {
    rekeyError = '';
    if (!rekeyDisable) {
      if (!rekeyPassphrase.trim()) {
        rekeyError = '请输入新的端到端加密口令，或勾选关闭加密。';
        return;
      }
      if (rekeyPassphrase !== rekeyConfirm) {
        rekeyError = '两次输入的口令不一致。';
        return;
      }
    }
    const res = await store.sync.rekeyVault(rekeyDisable ? null : rekeyPassphrase);
    if (!res.ok) {
      rekeyError = res.message;
      return;
    }
    rekeyOpen = false;
  }

  function requestDisconnect(): void {
    store.confirmDialog = {
      title: '断开 WebDAV 同步',
      message: '仅清除本机绑定与凭据，不会删除本机待办或远端仓库文件。',
      confirmLabel: '确认断开',
      onConfirm: () => {
        void store.sync.disconnect();
      },
    };
  }

  function requestRetirePeer(deviceId: string, label: string, forceCorrupt: boolean): void {
    store.confirmDialog = {
      title: forceCorrupt ? '强制移除损坏设备快照' : '合并并移除旧设备快照',
      message: forceCorrupt
        ? `将直接删除远端 device-${deviceId}.json（无法读取其内容），仅建议在该设备已报废无法重试上传时使用。`
        : `将先拉取并合并「${label}」的最新快照到本机并上传，再删除远端 device-${deviceId}.json。`,
      confirmLabel: forceCorrupt ? '强制删除' : '合并并移除',
      onConfirm: () => {
        void store.sync.retirePeer(deviceId, forceCorrupt).then((r) => {
          if (!r.ok) formError = r.message;
        });
      },
    };
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <h2 class="settings-heading">WebDAV 同步</h2>
      <span class="meta-pill" class:sync-pill-error={store.sync.phase === 'error' || store.sync.phase === 'rate-limited'}>
        <Icon name={store.sync.phase === 'error' || store.sync.phase === 'rate-limited' ? 'syncProblem' : 'sync'} size={14} />
        {PHASE_LABELS[store.sync.phase]}
      </span>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">本机设备名称</span>
        <span class="setting-desc">ID：{store.sync.deviceId.slice(0, 12)}（启用加密时设备名也藏入密文内）</span>
      </div>
      <input
        class="native-input compact-select"
        type="text"
        aria-label="本机设备名称"
        bind:value={labelDraft}
        onblur={() => store.sync.updateDeviceLabel(labelDraft)}
      />
    </div>

    {#if !store.sync.binding}
      <span class="setting-desc">
        本机存储始终为权威数据源，离线即时读写。采用每设备独立文件（<code>per-device-v1</code>）与字段组 HLC 合并，兼容通用 WebDAV；浏览器直连需服务端允许 CORS（Android APK 原生直连无此限制）。
      </span>

      <div class="dialog-stack">
        <label class="field-group">
          <span>WebDAV 专用空目录（或已有 SiuTracker 仓库目录）</span>
          <input
            class="native-input"
            type="url"
            placeholder="https://dav.example.com/dav/SiuTracker/"
            bind:value={baseUrl}
          />
        </label>

        <div class="time-grid-2">
          <label class="field-group">
            <span>用户名</span>
            <input class="native-input" type="text" autocomplete="username" bind:value={username} />
          </label>
          <label class="field-group">
            <span>密码 / 应用专用密码</span>
            <input class="native-input" type="password" autocomplete="current-password" bind:value={password} />
          </label>
        </div>

        <label class="field-group">
          <span>端到端加密口令（可选，默认关闭）</span>
          <input
            class="native-input"
            type="password"
            placeholder="留空则明文同步（带 SHA-256 校验）"
            bind:value={passphrase}
          />
        </label>

        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">仅本次会话记住凭据</span>
            <span class="setting-desc">
              {rememberMode === 'session'
                ? '关闭标签页后清除密码与派生密钥，下次打开需重新解锁。'
                : '默认保存在当前浏览器本机存储以便自动同步（公共电脑请开启「仅本次会话」；凭据绝不同步或导出）。'}
            </span>
          </div>
          <m3e-switch
            checked={rememberMode === 'session'}
            aria-label="仅本次会话记住凭据"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              rememberMode = el.checked ? 'session' : 'local';
            }}
          ></m3e-switch>
        </div>

        {#if formError}
          <div class="backup-error" role="alert">{formError}</div>
        {/if}

        <div class="triage-actions">
          <m3e-button
            variant="filled"
            disabled={store.sync.busyAction || !baseUrl.trim()}
            onclick={() => void handleInspect()}
          >
            <Icon slot="icon" name="sync" size={18} />
            {store.sync.busyAction ? '检测中…' : '检测并绑定'}
          </m3e-button>
        </div>
      </div>
    {:else}
      <div class="backup-preview">
        <strong>{store.sync.binding.baseUrl}</strong>
        <span>
          账号：{store.sync.binding.username || '（匿名）'} ·
          模式：{isEncrypted ? '端到端加密（AES-256-GCM）' : '明文（SHA-256 校验）'} ·
          仓库：{store.sync.binding.manifest.vaultId.slice(0, 8)}
        </span>
        <span class="trash-meta">上次同步：{formatTime(store.sync.lastSyncedAt)}</span>
        {#if store.sync.statusMessage}
          <span class="trash-meta">{store.sync.statusMessage}</span>
        {/if}
        {#if store.sync.phase === 'rate-limited' && store.sync.backoffUntilMs > Date.now()}
          <span class="trash-meta">
            退避解除时间：{new Date(store.sync.backoffUntilMs).toLocaleTimeString('zh-CN', { hour12: false })}
          </span>
        {/if}
      </div>

      {#if store.sync.phase === 'error'}
        <div class="backup-error" role="alert">
          <div>{store.sync.statusMessage}</div>
          {#if store.sync.failedPeerId}
            <div class="triage-actions" style="margin-top: 8px;">
              <m3e-button
                variant="outlined"
                size="small"
                onclick={() => requestRetirePeer(store.sync.failedPeerId!, store.sync.failedPeerId!, true)}
              >
                强制移除损坏快照（{store.sync.failedPeerId.slice(0, 12)}）
              </m3e-button>
            </div>
          {/if}
        </div>
      {/if}

      {#if store.sync.phase === 'locked'}
        <div class="dialog-stack">
          <label class="field-group">
            <span>WebDAV 密码</span>
            <input class="native-input" type="password" bind:value={unlockPassword} />
          </label>
          {#if isEncrypted}
            <label class="field-group">
              <span>端到端加密口令</span>
              <input class="native-input" type="password" bind:value={unlockPassphrase} />
            </label>
          {/if}
          {#if unlockError}
            <div class="backup-error" role="alert">{unlockError}</div>
          {/if}
          <div class="triage-actions">
            <m3e-button variant="filled" size="small" disabled={store.sync.busyAction} onclick={() => void handleUnlock()}>
              <Icon slot="icon" name="lockOpen" size={16} />
              解锁并同步
            </m3e-button>
          </div>
        </div>
      {/if}

      <div class="triage-actions">
        <m3e-button
          variant="tonal"
          size="small"
          disabled={store.sync.phase === 'syncing' || store.sync.phase === 'locked' || store.sync.busyAction}
          onclick={() => void store.sync.syncNow()}
        >
          <Icon slot="icon" name="sync" size={18} />
          立即同步
        </m3e-button>
        <m3e-button
          variant="outlined"
          size="small"
          disabled={store.sync.phase === 'locked' || store.sync.busyAction}
          onclick={openRekey}
        >
          <Icon slot="icon" name="lock" size={16} />
          {isEncrypted ? '换口令 / 关闭加密' : '开启端到端加密'}
        </m3e-button>
        <m3e-button variant="text" size="small" onclick={requestDisconnect}>
          断开绑定
        </m3e-button>
      </div>

      <div class="setting-row">
        <div class="setting-copy">
          <span class="setting-label">仅 Wi-Fi 自动同步</span>
          <span class="setting-desc">开启后在 Android 移动数据下仅通过「立即同步」手动触发</span>
        </div>
        <m3e-switch
          checked={store.sync.wifiOnly}
          aria-label="仅 Wi-Fi 自动同步"
          onchange={(e: Event) => {
            const el = e.currentTarget as HTMLElement & { checked?: boolean };
            store.sync.setWifiOnly(Boolean(el.checked));
          }}
        ></m3e-switch>
      </div>

      {#if store.sync.peerList.length > 0}
        <m3e-divider></m3e-divider>
        <div class="detail-section-head">
          <span class="setting-label">其他设备快照（{store.sync.peerList.length}）</span>
          {#if store.sync.stalePeerCount > 0}
            <span class="meta-pill sync-pill-error">{store.sync.stalePeerCount} 台超 30 天未同步</span>
          {/if}
        </div>
        <div class="editor-slot-list">
          {#each store.sync.peerList as peer (peer.deviceId)}
            <div class="editor-slot-row">
              <Icon name="devices" size={18} />
              <div class="setting-copy" style="flex: 1; min-width: 0;">
                <span class="editor-slot-label">
                  {peer.deviceLabel}
                  {#if peer.stale}
                    · 超过 30 天未同步
                  {/if}
                </span>
                <span class="trash-meta">
                  {peer.deviceId.slice(0, 12)} · {formatTime(peer.lastSyncedAt)}
                </span>
              </div>
              <m3e-button
                variant="text"
                size="extra-small"
                disabled={store.sync.busyAction || store.sync.phase === 'locked'}
                onclick={() => requestRetirePeer(peer.deviceId, peer.deviceLabel, false)}
              >
                合并并移除
              </m3e-button>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</m3e-card>

{#if store.sync.conflicts.length > 0}
  <m3e-card variant="outlined" class="settings-card">
    <div class="settings-card-body">
      <div class="detail-section-head">
        <h2 class="settings-heading">冲突记录（{store.sync.conflicts.length}）</h2>
        <m3e-button variant="text" size="extra-small" onclick={() => store.sync.clearAllConflicts()}>
          全部忽略
        </m3e-button>
      </div>
      <span class="setting-desc">
        仅多端真并发改动同一字段组、移树成环或并发同名标签时记录被覆盖版本；按需恢复或忽略。
      </span>
      <div class="conflict-list">
        {#each store.sync.conflicts as rec (rec.id)}
          <div class="backup-preview">
            <div class="detail-section-head">
              <strong>{rec.entityTitle} · {FIELD_LABELS[rec.fieldGroup] ?? rec.fieldGroup}</strong>
              <span class="meta-pill">
                <Icon name="warning" size={13} />
                {REASON_LABELS[rec.reason]}
              </span>
            </div>
            <span class="trash-meta">当前保留：{formatConflictValue(rec.winnerValue)}</span>
            <span class="trash-meta">被覆盖版：{formatConflictValue(rec.loserValue)}</span>
            <span class="trash-meta">{formatTime(rec.createdAt)}</span>
            <div class="triage-actions">
              <m3e-button
                variant="tonal"
                size="extra-small"
                onclick={() => store.sync.resolveConflict(rec.id, 'restore-loser')}
              >
                恢复被覆盖版
              </m3e-button>
              <m3e-button
                variant="text"
                size="extra-small"
                onclick={() => store.sync.resolveConflict(rec.id, 'keep-winner')}
              >
                保留当前
              </m3e-button>
            </div>
          </div>
        {/each}
      </div>
    </div>
  </m3e-card>
{/if}

<!-- First-bind confirmation dialog -->
<m3e-dialog
  open={store.sync.pendingBind !== null}
  onclosed={() => store.sync.cancelPendingBind()}
>
  <span slot="header">确认绑定 WebDAV 仓库</span>
  {#if store.sync.pendingBind}
    {@const pending = store.sync.pendingBind}
    <div class="dialog-stack">
      {#if pending.kind === 'empty'}
        <p class="setting-desc">
          远端目录为空，将初始化新的 SiuTracker 仓库（{pending.passphrase.trim() ? '已启用 AES-256-GCM 端到端加密' : '明文模式 + SHA-256 校验'}）并上传当前本机数据。
        </p>
      {:else if bothNonEmpty}
        <p class="setting-desc">
          检测到<strong>本机</strong>与<strong>远端仓库（{pending.remotePeerCount} 台设备快照）</strong>均包含数据，请选择首次同步方式：
        </p>
        <m3e-segmented-button aria-label="首次绑定策略">
          <m3e-button-segment
            value="merge"
            checked={bindResolution === 'merge'}
            onclick={() => (bindResolution = 'merge')}
          >
            双向合并（推荐）
          </m3e-button-segment>
          <m3e-button-segment
            value="remote-overwrite"
            checked={bindResolution === 'remote-overwrite'}
            onclick={() => (bindResolution = 'remote-overwrite')}
          >
            以远端覆盖本机
          </m3e-button-segment>
        </m3e-segmented-button>
        {#if bindResolution === 'remote-overwrite'}
          <div class="backup-preview">
            <span class="trash-meta">覆盖本机前建议先导出当前数据为 JSON 备份。</span>
            <div>
              <m3e-button variant="outlined" size="extra-small" onclick={onExportJsonBackup}>
                <Icon slot="icon" name="download" size={16} />
                先导出本地 JSON 备份
              </m3e-button>
            </div>
          </div>
        {/if}
      {:else}
        <p class="setting-desc">
          已校验远端仓库（{pending.manifest?.encryption.mode === 'aes-gcm-v1' ? '端到端加密，口令验证通过' : '明文模式'}，含 {pending.remotePeerCount} 台设备快照）。确认后立即完成首次同步。
        </p>
      {/if}
      {#if bindError}
        <div class="backup-error" role="alert">{bindError}</div>
      {/if}
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" disabled={store.sync.busyAction} onclick={() => store.sync.cancelPendingBind()}>
      取消
    </m3e-button>
    <m3e-button variant="filled" disabled={store.sync.busyAction} onclick={() => void handleConfirmBind()}>
      {store.sync.busyAction ? '同步中…' : '确认绑定'}
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Encryption mode / passphrase rotation dialog -->
<m3e-dialog open={rekeyOpen} onclosed={() => (rekeyOpen = false)}>
  <span slot="header">{isEncrypted ? '轮换口令 / 关闭加密' : '开启端到端加密'}</span>
  <div class="dialog-stack">
    <p class="setting-desc">
      将先拉取并合并所有健康设备快照，再生成新的 <code>vaultId</code> 重写远端并清理旧设备文件。其他已绑定设备下次同步会提示重新绑定。
    </p>
    {#if isEncrypted}
      <div class="setting-row">
        <span class="setting-label">关闭端到端加密（切回明文）</span>
        <m3e-switch
          checked={rekeyDisable}
          aria-label="关闭端到端加密"
          onchange={(e: Event) => {
            const el = e.currentTarget as HTMLElement & { checked?: boolean };
            rekeyDisable = Boolean(el.checked);
          }}
        ></m3e-switch>
      </div>
    {/if}
    {#if !rekeyDisable}
      <label class="field-group">
        <span>新加密口令</span>
        <input class="native-input" type="password" bind:value={rekeyPassphrase} />
      </label>
      <label class="field-group">
        <span>再次确认口令</span>
        <input class="native-input" type="password" bind:value={rekeyConfirm} />
      </label>
    {/if}
    {#if rekeyError}
      <div class="backup-error" role="alert">{rekeyError}</div>
    {/if}
  </div>
  <div slot="actions">
    <m3e-button variant="text" disabled={store.sync.busyAction} onclick={() => (rekeyOpen = false)}>取消</m3e-button>
    <m3e-button variant="filled" disabled={store.sync.busyAction} onclick={() => void handleRekey()}>
      {store.sync.busyAction ? '处理中…' : '确认重建'}
    </m3e-button>
  </div>
</m3e-dialog>
