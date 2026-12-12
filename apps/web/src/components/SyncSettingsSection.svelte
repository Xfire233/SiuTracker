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
  let retireError = $state('');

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
    parent: '所在位置',
    priority: '优先级',
    pin: '置顶',
    focus: '今日焦点',
    schedule: '计划时间',
    due: '截止时间',
    recurrence: '重复规则',
    reminder: '提醒时间',
    tags: '标签',
    childSort: '子任务排序',
    deleted: '回收站状态',
    calendar: '关联系统日历',
    name: '标签名',
    color: '标签颜色',
    order: '顺序',
    customPage: '自定义页面',
    boardHideEmpty: '隐藏空看板列',
    trashRetentionDays: '回收站保留时间',
    taskTemplates: '待办模板',
    fuzzyTimes: '模糊时段',
  };

  const REASON_LABELS: Record<ConflictRecord['reason'], string> = {
    'concurrent-edit': '两边同时修改',
    'cycle-broken': '层级关系已自动调整',
    'duplicate-tag-name': '两边新建了同名标签',
  };

  const PHASE_LABELS = {
    unbound: '未连接',
    locked: '待解锁',
    idle: '已就绪',
    syncing: '同步中…',
    error: '已暂停（需处理）',
    'rate-limited': '请求过频，稍后再试',
  } as const;

  let isEncrypted = $derived(store.sync.binding?.manifest.encryption.mode === 'aes-gcm-v1');
  let syncUnavailable = $derived(store.sync.busyAction || store.sync.phase === 'locked' || store.sync.phase === 'rate-limited');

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
      return '（多项内容）';
    }
  }

  function formatTime(iso: string | null): string {
    if (!iso) return '暂无';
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
    if (store.sync.binding) {
      password = '';
      passphrase = '';
    }
    if (!res.ok) {
      bindError = res.message;
      return;
    }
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
        rekeyError = '请输入新的加密口令，或者勾选关闭加密。';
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
    rekeyPassphrase = '';
    rekeyConfirm = '';
    rekeyOpen = false;
  }

  function requestDisconnect(): void {
    const binding = store.sync.binding;
    store.confirmDialog = {
      title: '断开网盘同步',
      message: '只会清除本机保存的网盘账号记录，不会删除手机里的待办，也不会删除网盘上的文件。',
      confirmLabel: '确认断开',
      onConfirm: () => {
        if (store.sync.binding !== binding) return;
        unlockPassword = '';
        unlockPassphrase = '';
        retireError = '';
        void store.sync.disconnect();
      },
    };
  }

  function requestRetirePeer(deviceId: string, label: string, forceCorrupt: boolean): void {
    const binding = store.sync.binding;
    retireError = '';
    store.confirmDialog = {
      title: forceCorrupt ? '清理无法读取的设备记录' : '合并并移除旧设备',
      message: forceCorrupt
        ? `网盘里编号为 ${deviceId.slice(0, 12)} 的设备数据已损坏、无法读取。清理后会直接从网盘移除该记录，仅建议在这台旧设备已不再使用时操作。`
        : `会先把「${label}」的最新数据合并到当前设备并上传保存，再把这台旧设备从网盘同步列表里移除。`,
      confirmLabel: forceCorrupt ? '确认清理' : '合并并移除',
      onConfirm: () => {
        if (store.sync.binding !== binding) return;
        void store.sync.retirePeer(deviceId, forceCorrupt).then((r) => {
          if (!r.ok && binding === store.sync.binding && store.sync.statusMessage !== r.message) retireError = r.message;
        });
      },
    };
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <h2 class="settings-heading">WebDAV 网盘同步</h2>
      <span class="meta-pill" class:sync-pill-error={store.sync.phase === 'error' || store.sync.phase === 'rate-limited'}>
        <Icon name={store.sync.phase === 'error' || store.sync.phase === 'rate-limited' ? 'syncProblem' : 'sync'} size={14} />
        {PHASE_LABELS[store.sync.phase]}
      </span>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">本机设备名称</span>
        <span class="setting-desc">设备编号：{store.sync.deviceId.slice(0, 12)}（开启加密后，设备名称也会一并加密保护）</span>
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
        通过坚果云、Nextcloud 等支持 WebDAV 的网盘，在手机和电脑之间同步待办和布局（建议新建一个空文件夹专门存放）。可选填同步加密口令，填了以后内容会先在本机加密再上传。网页版受浏览器安全限制，部分网盘需要开启跨域允许；手机 App 可直接连接。
      </span>

      <div class="dialog-stack">
        <label class="field-group">
          <span>网盘文件夹地址（建议新建一个空文件夹专门存放）</span>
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
            <span>密码或应用专用密码</span>
            <input class="native-input" type="password" autocomplete="current-password" bind:value={password} />
          </label>
        </div>

        <label class="field-group">
          <span>同步加密口令（可选，不填则不加密）</span>
          <input
            class="native-input"
            type="password"
            placeholder="填了以后会先在本机加密再上传，各设备需填同一口令"
            bind:value={passphrase}
          />
        </label>

        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">仅本次打开有效（不保存密码）</span>
            <span class="setting-desc">
              {rememberMode === 'session'
                ? '关闭页面后会自动清除网盘密码和加密口令，下次打开需要重新输入。'
                : '默认在本机保存网盘密码和加密密钥。网页版使用浏览器存储，共用电脑建议打开此开关。'}
            </span>
          </div>
          <m3e-switch
            checked={rememberMode === 'session'}
            aria-label="仅本次打开有效（不保存密码）"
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
            {store.sync.busyAction ? '检查中…' : '检查并连接'}
          </m3e-button>
        </div>
      </div>
    {:else}
      <div class="backup-preview">
        <strong>{store.sync.binding.baseUrl}</strong>
        <span>
          账号：{store.sync.binding.username || '匿名'} ·
          加密：{isEncrypted ? '已开启口令加密' : '未加密'} ·
          空间编号：{store.sync.binding.manifest.vaultId.slice(0, 8)}
        </span>
        <span class="trash-meta">上次同步：{formatTime(store.sync.lastSyncedAt)}</span>
        {#if store.sync.statusMessage && store.sync.phase !== 'error'}
          <span class="trash-meta" role="status">{store.sync.statusMessage}</span>
        {/if}
        {#if store.sync.phase === 'rate-limited' && store.sync.backoffUntilMs > Date.now()}
          <span class="trash-meta">
            将在 {new Date(store.sync.backoffUntilMs).toLocaleTimeString('zh-CN', { hour12: false })} 后自动恢复同步
          </span>
        {/if}
      </div>

      {#if retireError}
        <div class="backup-error" role="alert">{retireError}</div>
      {/if}
      {#if store.sync.phase === 'error'}
        <div class="backup-error" role="alert">
          <div>{store.sync.statusMessage}</div>
          {#if store.sync.failedPeerId}
            <div class="triage-actions" style="margin-top: 8px;">
              <m3e-button
                variant="outlined"
                size="small"
                disabled={syncUnavailable}
                onclick={() => requestRetirePeer(store.sync.failedPeerId!, store.sync.failedPeerId!, true)}
              >
                清理无法读取的设备（{store.sync.failedPeerId.slice(0, 12)}）
              </m3e-button>
            </div>
          {/if}
        </div>
      {/if}

      {#if store.sync.phase === 'locked'}
        <div class="dialog-stack">
          <label class="field-group">
            <span>网盘密码</span>
            <input class="native-input" type="password" bind:value={unlockPassword} />
          </label>
          {#if isEncrypted}
            <label class="field-group">
              <span>同步加密口令</span>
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
          disabled={syncUnavailable}
          onclick={() => void store.sync.syncNow()}
        >
          <Icon slot="icon" name="sync" size={18} />
          立即同步
        </m3e-button>
        <m3e-button
          variant="outlined"
          size="small"
          disabled={syncUnavailable}
          onclick={openRekey}
        >
          <Icon slot="icon" name="lock" size={16} />
          {isEncrypted ? '修改或关闭口令' : '设置加密口令'}
        </m3e-button>
        <m3e-button variant="text" size="small" onclick={requestDisconnect}>
          断开连接
        </m3e-button>
      </div>

      <div class="setting-row">
        <div class="setting-copy">
          <span class="setting-label">仅 Wi-Fi 自动同步</span>
          <span class="setting-desc">开启后，手机用流量时不会自动同步，只有点「立即同步」才会上传下载</span>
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
          <span class="setting-label">其他同步设备（{store.sync.peerList.length}）</span>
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
                disabled={syncUnavailable}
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
        如果两台设备同时改了同一条待办，系统会自动保留较新的一边，并把另一边先存放在这里，方便你随时找回或忽略。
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
            <span class="trash-meta">另一边的版本：{formatConflictValue(rec.loserValue)}</span>
            <span class="trash-meta">{formatTime(rec.createdAt)}</span>
            <div class="triage-actions">
              <m3e-button
                variant="tonal"
                size="extra-small"
                onclick={() => store.sync.resolveConflict(rec.id, 'restore-loser')}
              >
                恢复这一版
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
  <span slot="header">确认连接网盘</span>
  {#if store.sync.pendingBind}
    {@const pending = store.sync.pendingBind}
    <div class="dialog-stack">
      {#if pending.kind === 'empty'}
        <p class="setting-desc">
          这个网盘文件夹是空的，将直接用来保存你的待办和布局（{pending.passphrase.trim() ? '已开启加密保护' : '未设置加密口令'}），并把当前设备的数据上传上去。
        </p>
      {:else if bothNonEmpty}
        <p class="setting-desc">
          本机和网盘里（已有 {pending.remotePeerCount} 台设备的数据）都存有待办，第一次同步你想怎么处理？
        </p>
        <m3e-segmented-button aria-label="首次同步方式">
          <m3e-button-segment
            value="merge"
            checked={bindResolution === 'merge'}
            onclick={() => (bindResolution = 'merge')}
          >
            合并两边数据（推荐）
          </m3e-button-segment>
          <m3e-button-segment
            value="remote-overwrite"
            checked={bindResolution === 'remote-overwrite'}
            onclick={() => (bindResolution = 'remote-overwrite')}
          >
            用网盘覆盖本机
          </m3e-button-segment>
        </m3e-segmented-button>
        {#if bindResolution === 'remote-overwrite'}
          <div class="backup-preview">
            <span class="trash-meta">覆盖前建议先把本机当前的待办导出备份，以防误删。</span>
            <div>
              <m3e-button variant="outlined" size="extra-small" onclick={onExportJsonBackup}>
                <Icon slot="icon" name="download" size={16} />
                先导出本机备份
              </m3e-button>
            </div>
          </div>
        {/if}
      {:else}
        <p class="setting-desc">
          已连接到网盘里的同步数据（{pending.manifest?.encryption.mode === 'aes-gcm-v1' ? '已加密，口令验证通过' : '未加密'}，包含 {pending.remotePeerCount} 台设备的数据）。确认后就开始第一次同步。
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
      {store.sync.busyAction ? '同步中…' : '确认并同步'}
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Encryption mode / passphrase rotation dialog -->
<m3e-dialog open={rekeyOpen && store.sync.binding !== null} onclosed={() => {
  rekeyOpen = false;
  rekeyPassphrase = '';
  rekeyConfirm = '';
}}>
  <span slot="header">{isEncrypted ? '修改或关闭加密口令' : '开启同步加密'}</span>
  <div class="dialog-stack">
    <p class="setting-desc">
      请先让所有设备完成同步，再暂停其他设备的操作。修改时会合并网盘快照、重建仓库并清理旧快照。完成后其他设备需重新绑定。建议先导出备份，操作期间请勿关闭应用。
    </p>
    {#if isEncrypted}
      <div class="setting-row">
        <span class="setting-label">关闭加密（直接保存，不再加密）</span>
        <m3e-switch
          checked={rekeyDisable}
          aria-label="关闭同步加密"
          onchange={(e: Event) => {
            const el = e.currentTarget as HTMLElement & { checked?: boolean };
            rekeyDisable = Boolean(el.checked);
          }}
        ></m3e-switch>
      </div>
    {/if}
    {#if !rekeyDisable}
      <label class="field-group">
        <span>新的加密口令</span>
        <input class="native-input" type="password" bind:value={rekeyPassphrase} />
      </label>
      <label class="field-group">
        <span>再输入一次确认</span>
        <input class="native-input" type="password" bind:value={rekeyConfirm} />
      </label>
    {/if}
    {#if rekeyError}
      <div class="backup-error" role="alert">{rekeyError}</div>
    {/if}
  </div>
  <div slot="actions">
    <m3e-button variant="text" disabled={store.sync.busyAction} onclick={() => (rekeyOpen = false)}>取消</m3e-button>
    <m3e-button variant="filled" disabled={syncUnavailable} onclick={() => void handleRekey()}>
      {store.sync.busyAction ? '处理中…' : '确认保存'}
    </m3e-button>
  </div>
</m3e-dialog>
