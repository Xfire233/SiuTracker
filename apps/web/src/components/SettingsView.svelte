<script lang="ts">
  import {
    previewIcsImport,
    previewSnapshot,
    type BackupPreviewResult,
    type BuiltinViewId,
    type IcsExportMode,
    type IcsImportPreview,
    type ListDensity,
    type ThemePreference,
  } from '@siutracker/core';
  import { DENSITY_LABELS, ROW_FIELD_LABELS } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import AndroidNativeSettingsSection from './AndroidNativeSettingsSection.svelte';
  import AiSettingsSection from './AiSettingsSection.svelte';
  import Icon from './Icon.svelte';
  import SyncSettingsSection from './SyncSettingsSection.svelte';

  let fileInput = $state<HTMLInputElement | null>(null);
  let pendingRawJson = $state<string | null>(null);
  let pendingFileName = $state('');
  let preview = $state<BackupPreviewResult | null>(null);

  let icsInput = $state<HTMLInputElement | null>(null);
  let pendingRawIcs = $state<string | null>(null);
  let pendingIcsName = $state('');
  let icsPreview = $state<IcsImportPreview | null>(null);
  let icsDestination = $state<'active' | 'inbox'>('active');
  let quickDatesInput = $derived(store.createDefaults.quickDateDays.join(', '));
  let quickDurationsInput = $derived(store.createDefaults.quickDurationsMin.join(', '));

  const DENSITIES: readonly ListDensity[] = ['compact', 'standard', 'comfortable'];
  const HOME_VIEWS: readonly { view: BuiltinViewId; label: string }[] = [
    { view: 'tasks', label: '待办（默认）' },
    { view: 'inbox', label: '收集箱' },
    { view: 'board', label: '看板' },
    { view: 'calendar', label: '日历' },
    { view: 'tags', label: '标签' },
  ];

  const PERM_TEXT = {
    granted: '系统通知权限已开启（单次定时调度，空闲零轮询）。',
    'supported-default': '开启后将向浏览器请求系统通知权限；纯日期仅在填写提醒时刻后触发。',
    denied: '浏览器已拒绝通知权限，需在浏览器站点设置中手动放行。',
    unsupported: '当前环境不支持系统 Notification API，页面打开时将使用底部提示提醒。',
  } as const;

  function downloadBackup(): void {
    const json = store.buildExportJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `siutracker-backup-${store.todayYmd}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleFileChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    pendingFileName = file.name;
    pendingRawJson = text;
    preview = previewSnapshot(text);
  }

  function applyRestore(): void {
    if (!pendingRawJson) return;
    const res = store.restoreFromJson(pendingRawJson);
    if (res.ok) {
      pendingRawJson = null;
      pendingFileName = '';
      preview = null;
    } else {
      preview = { ok: false, reason: 'INVALID_SHAPE', message: res.message };
    }
  }

  function cancelRestore(): void {
    pendingRawJson = null;
    pendingFileName = '';
    preview = null;
  }

  function setTheme(value: ThemePreference): void {
    store.setTheme(value);
  }

  function saveQuickDates(raw: string): void {
    const nums = raw
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);
    const unique = [...new Set(nums)].slice(0, 6);
    if (unique.length > 0) {
      store.patchViewConfig({
        createDefaults: { ...store.createDefaults, quickDateDays: unique },
      });
    }
  }

  function saveQuickDurations(raw: string): void {
    const mins = raw
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 5 && n <= 720);
    const unique = [...new Set(mins)].slice(0, 6);
    if (unique.length > 0) {
      store.patchViewConfig({
        createDefaults: { ...store.createDefaults, quickDurationsMin: unique },
      });
    }
  }

  let currentHomeValue = $derived(
    store.viewConfig.defaultHomeTarget.kind === 'builtin-view'
      ? `view:${store.viewConfig.defaultHomeTarget.view}`
      : store.viewConfig.defaultHomeTarget.kind === 'custom-page'
        ? `page:${store.viewConfig.defaultHomeTarget.pageId}`
        : 'view:tasks',
  );

  function handleHomeChange(val: string): void {
    if (val.startsWith('page:')) {
      const pageId = val.slice(5);
      const page = store.viewConfig.customPages.find((p) => p.id === pageId);
      if (page) {
        store.patchViewConfig({
          defaultHomeTarget: { id: 'home-custom', kind: 'custom-page', pageId: page.id, label: page.title },
        });
      }
    } else {
      const view = val.slice(5) as BuiltinViewId;
      store.patchViewConfig({
        defaultHomeTarget: { id: 'home-builtin', kind: 'builtin-view', view },
      });
    }
  }

  function triggerDownload(content: string, mime: string, filename: string): void {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  function downloadIcs(mode: IcsExportMode): void {
    triggerDownload(
      store.buildExportIcs(mode),
      'text/calendar;charset=utf-8',
      `siutracker-${mode}-${store.todayYmd}.ics`,
    );
  }

  function downloadCsv(): void {
    triggerDownload(store.buildExportCsv(), 'text/csv;charset=utf-8', `siutracker-${store.todayYmd}.csv`);
  }

  function downloadMarkdown(): void {
    triggerDownload(store.buildExportMarkdown(), 'text/markdown;charset=utf-8', `siutracker-${store.todayYmd}.md`);
  }

  async function handleIcsChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    pendingIcsName = file.name;
    pendingRawIcs = text;
    icsPreview = previewIcsImport(text, store.state);
  }

  function applyIcs(): void {
    if (!pendingRawIcs) return;
    store.importIcs(pendingRawIcs, icsDestination);
    pendingRawIcs = null;
    pendingIcsName = '';
    icsPreview = null;
  }

  function cancelIcs(): void {
    pendingRawIcs = null;
    pendingIcsName = '';
    icsPreview = null;
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">外观与密度</h2>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">色彩模式</span>
        <span class="setting-desc">默认跟随系统浅色 / 深色设置</span>
      </div>
      <m3e-segmented-button aria-label="色彩模式">
        <m3e-button-segment
          value="system"
          checked={store.effectiveTheme === 'system'}
          onclick={() => setTheme('system')}
        >
          系统
        </m3e-button-segment>
        <m3e-button-segment
          value="light"
          checked={store.effectiveTheme === 'light'}
          onclick={() => setTheme('light')}
        >
          浅色
        </m3e-button-segment>
        <m3e-button-segment
          value="dark"
          checked={store.effectiveTheme === 'dark'}
          onclick={() => setTheme('dark')}
        >
          深色
        </m3e-button-segment>
      </m3e-segmented-button>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">列表密度</span>
        <span class="setting-desc">调整待办行高与上下间距</span>
      </div>
      <m3e-segmented-button aria-label="列表密度">
        {#each DENSITIES as d (d)}
          <m3e-button-segment
            value={d}
            checked={store.rowDisplay.density === d}
            onclick={() => store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, density: d } })}
          >
            {DENSITY_LABELS[d]}
          </m3e-button-segment>
        {/each}
      </m3e-segmented-button>
    </div>

    <m3e-divider></m3e-divider>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">优先级整行底纹</span>
        <span class="setting-desc">在左侧色条与图标外，附加柔和的整行淡色提示</span>
      </div>
      <m3e-switch
        checked={store.rowDisplay.priorityTint}
        aria-label="优先级整行底纹"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, priorityTint: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">显示「已完成」折叠分组</span>
        <span class="setting-desc">关闭后若已完成父项仍有活跃子项，仍会原位保留上下文行</span>
      </div>
      <m3e-switch
        checked={store.viewConfig.showCompleted}
        aria-label="显示已完成折叠分组"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ showCompleted: Boolean(el.checked) });
        }}
      ></m3e-switch>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">跨层视图显示父路径面包屑</span>
        <span class="setting-desc">作用于今日焦点、标签分组、看板与搜索结果</span>
      </div>
      <m3e-switch
        checked={store.rowDisplay.showBreadcrumb}
        aria-label="显示父路径面包屑"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, showBreadcrumb: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">桌面端悬停显示快捷图标</span>
        <span class="setting-desc">关闭后仅保留末尾「⋮」菜单按钮</span>
      </div>
      <m3e-switch
        checked={store.rowDisplay.showQuickActions}
        aria-label="显示悬停快捷图标"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, showQuickActions: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <h2 class="settings-heading">条目行字段显隐与顺序</h2>
      <m3e-button variant="text" size="extra-small" onclick={() => store.resetRowDisplay()}>
        恢复默认
      </m3e-button>
    </div>

    <div class="editor-slot-list">
      {#each store.rowDisplay.fieldOrder as field, idx (field)}
        <div class="editor-slot-row">
          <span class="editor-slot-label">{ROW_FIELD_LABELS[field]}</span>
          <m3e-icon-button
            size="extra-small"
            disabled={idx === 0}
            aria-label={`上移 ${ROW_FIELD_LABELS[field]}`}
            onclick={() => store.reorderRowField(field, -1)}
          >
            <Icon name="arrowUpward" size={16} />
          </m3e-icon-button>
          <m3e-icon-button
            size="extra-small"
            disabled={idx === store.rowDisplay.fieldOrder.length - 1}
            aria-label={`下移 ${ROW_FIELD_LABELS[field]}`}
            onclick={() => store.reorderRowField(field, 1)}
          >
            <Icon name="arrowDownward" size={16} />
          </m3e-icon-button>
          <m3e-switch
            checked={store.rowDisplay.visibleFields[field]}
            aria-label={`显示 ${ROW_FIELD_LABELS[field]}`}
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              store.toggleRowField(field, Boolean(el.checked));
            }}
          ></m3e-switch>
        </div>
      {/each}
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">导航、菜单与启动页</h2>
    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">默认首页</span>
        <span class="setting-desc">下次启动应用时自动打开的目标</span>
      </div>
      <select
        class="native-input compact-select"
        aria-label="默认首页"
        value={currentHomeValue}
        onchange={(e) => handleHomeChange((e.currentTarget as HTMLSelectElement).value)}
      >
        {#each HOME_VIEWS as hv (hv.view)}
          <option value={`view:${hv.view}`}>{hv.label}</option>
        {/each}
        {#each store.viewConfig.customPages as cp (cp.id)}
          <option value={`page:${cp.id}`}>页面：{cp.title}</option>
        {/each}
      </select>
    </div>
    <div class="triage-actions">
      <m3e-button variant="tonal" size="small" onclick={() => (store.navEditorOpen = true)}>
        <Icon slot="icon" name="tune" size={18} />
        编辑导航 / 菜单
      </m3e-button>
      <m3e-button variant="outlined" size="small" onclick={() => store.resetAllViewConfig()}>
        <Icon slot="icon" name="restartAlt" size={18} />
        一键恢复默认布局
      </m3e-button>
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">新建默认预设与提醒</h2>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">全局快录默认落点</span>
        <span class="setting-desc">页面内快录仍优先沿用当前上下文</span>
      </div>
      <m3e-segmented-button aria-label="默认新建落点">
        <m3e-button-segment
          value="inbox"
          checked={store.createDefaults.defaultDestination === 'inbox'}
          onclick={() =>
            store.patchViewConfig({
              createDefaults: { ...store.createDefaults, defaultDestination: 'inbox' },
            })}
        >
          收集箱
        </m3e-button-segment>
        <m3e-button-segment
          value="active"
          checked={store.createDefaults.defaultDestination === 'active'}
          onclick={() =>
            store.patchViewConfig({
              createDefaults: { ...store.createDefaults, defaultDestination: 'active' },
            })}
        >
          待办主树
        </m3e-button-segment>
      </m3e-segmented-button>
    </div>

    <div class="time-grid-3">
      <label class="field-group">
        <span>纯日期默认提醒时刻（留空关闭）</span>
        <input
          class="native-input"
          type="time"
          value={store.createDefaults.defaultDateReminderTime ?? ''}
          onchange={(e) => {
            const val = (e.currentTarget as HTMLInputElement).value.trim();
            store.patchViewConfig({
              createDefaults: { ...store.createDefaults, defaultDateReminderTime: val || null },
            });
          }}
        />
      </label>

      <label class="field-group">
        <span>快捷日期偏移（天，逗号分隔）</span>
        <input
          class="native-input"
          type="text"
          bind:value={quickDatesInput}
          onblur={() => saveQuickDates(quickDatesInput)}
        />
      </label>

      <label class="field-group">
        <span>快捷时长预设（分钟，逗号分隔）</span>
        <input
          class="native-input"
          type="text"
          bind:value={quickDurationsInput}
          onblur={() => saveQuickDurations(quickDurationsInput)}
        />
      </label>
    </div>

    <m3e-divider></m3e-divider>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">{store.android.isNative ? 'Android 本地到期提醒' : 'Web 本地到期提醒'}</span>
        <span class="setting-desc">
          {store.android.isNative
            ? store.android.reminderStatus?.notificationsGranted
              ? '已授权系统通知，将通过 AlarmManager 调度'
              : '开启时将请求 Android 通知权限'
            : PERM_TEXT[store.notificationPermission]}
        </span>
      </div>
      <m3e-switch
        checked={store.notificationsEnabled}
        aria-label={store.android.isNative ? '启用 Android 本地到期提醒' : '启用 Web 本地到期提醒'}
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          void store.setNotificationsEnabled(Boolean(el.checked));
        }}
      ></m3e-switch>
    </div>
  </div>
</m3e-card>

<AndroidNativeSettingsSection />

<SyncSettingsSection onExportJsonBackup={downloadBackup} />

<AiSettingsSection />

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">本地备份与恢复</h2>
    <span class="setting-desc">
      所有数据与自定义视图配置仅存本机 IndexedDB。导出为版本化 JSON（当前 v2，兼容恢复 v1 备份）。
    </span>

    <div class="triage-actions">
      <m3e-button variant="tonal" onclick={downloadBackup}>
        <Icon slot="icon" name="download" size={18} />
        导出 JSON 备份
      </m3e-button>
      <m3e-button variant="outlined" onclick={() => fileInput?.click()}>
        <Icon slot="icon" name="upload" size={18} />
        从 JSON 恢复…
      </m3e-button>
      <input
        bind:this={fileInput}
        type="file"
        accept="application/json,.json"
        class="hidden-file"
        aria-label="选择 JSON 备份文件"
        onchange={handleFileChange}
      />
    </div>

    {#if preview}
      {#if preview.ok}
        <div class="backup-preview">
          <strong>备份预览：{pendingFileName}（v{preview.schemaVersion}）</strong>
          <span>
            活跃 {preview.counts.active} · 收集箱 {preview.counts.inbox} · 已完成 {preview.counts.done} ·
            回收站 {preview.counts.trash} · 标签 {preview.counts.tags} · 自定义页面 {preview.counts.customPages}
          </span>
          {#if preview.exportedAt}
            <span class="trash-meta">
              导出时间：{new Date(preview.exportedAt).toLocaleString('zh-CN', { hour12: false })}
            </span>
          {/if}
          <span class="trash-meta">恢复将覆盖当前本机数据与布局配置，并自动断开现有 WebDAV 同步绑定以避免旧备份误冲远端。</span>
          <div class="triage-actions">
            <m3e-button variant="filled" size="small" onclick={applyRestore}>
              确认覆盖恢复
            </m3e-button>
            <m3e-button variant="text" size="small" onclick={cancelRestore}>
              取消
            </m3e-button>
          </div>
        </div>
      {:else}
        <div class="backup-error" role="alert">
          {pendingFileName}：{preview.message}
        </div>
      {/if}
    {/if}
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">日历与归档导入导出（.ics / .csv / .md）</h2>
    <span class="setting-desc">
      <code>.ics</code>（RFC 5545）用于通用日历/待办互通（按 <code>UID</code> 与 <code>RECURRENCE-ID</code> 去重，解析 <code>RELATED-TO</code> 重建父子）；<code>.csv</code> 与 <code>.md</code> 供只读查看与归档。
    </span>

    <div class="triage-actions">
      <m3e-button variant="outlined" size="small" onclick={() => icsInput?.click()}>
        <Icon slot="icon" name="upload" size={18} />
        导入 .ics…
      </m3e-button>
      <m3e-button variant="tonal" size="small" onclick={() => downloadIcs('vtodo')}>
        <Icon slot="icon" name="download" size={18} />
        导出 .ics（VTODO）
      </m3e-button>
      <m3e-button variant="tonal" size="small" onclick={() => downloadIcs('vevent')}>
        <Icon slot="icon" name="download" size={18} />
        导出 .ics（VEVENT）
      </m3e-button>
      <m3e-button variant="outlined" size="small" onclick={downloadCsv}>
        导出 .csv
      </m3e-button>
      <m3e-button variant="outlined" size="small" onclick={downloadMarkdown}>
        导出 .md
      </m3e-button>
      <input
        bind:this={icsInput}
        type="file"
        accept="text/calendar,.ics"
        class="hidden-file"
        aria-label="选择 ICS 文件"
        onchange={handleIcsChange}
      />
    </div>

    {#if icsPreview}
      <div class="backup-preview">
        <strong>ICS 预览：{pendingIcsName}</strong>
        <span>
          共解析 {icsPreview.totalFound} 条 · 新增 {icsPreview.toCreate} · 更新去重 {icsPreview.toUpdate} · 重建父子 {icsPreview.linkedChildren}
        </span>
        {#if icsPreview.warnings.length > 0}
          <div class="backup-error" role="status">
            <strong>提示（{icsPreview.warnings.length} 条异常/无日期记录，未编造日期）：</strong>
            <ul class="ics-warn-list">
              {#each icsPreview.warnings.slice(0, 8) as w (`${w.index}-${w.summary}`)}
                <li>{w.summary}：{w.reason}</li>
              {/each}
              {#if icsPreview.warnings.length > 8}
                <li>其余 {icsPreview.warnings.length - 8} 条已略去</li>
              {/if}
            </ul>
          </div>
        {/if}
        <div class="setting-row">
          <span class="setting-label">新条目导入位置</span>
          <m3e-segmented-button aria-label="ICS 导入位置">
            <m3e-button-segment
              value="active"
              checked={icsDestination === 'active'}
              onclick={() => (icsDestination = 'active')}
            >
              待办主树
            </m3e-button-segment>
            <m3e-button-segment
              value="inbox"
              checked={icsDestination === 'inbox'}
              onclick={() => (icsDestination = 'inbox')}
            >
              收集箱
            </m3e-button-segment>
          </m3e-segmented-button>
        </div>
        <div class="triage-actions">
          <m3e-button variant="filled" size="small" disabled={icsPreview.totalFound === 0} onclick={applyIcs}>
            确认导入
          </m3e-button>
          <m3e-button variant="text" size="small" onclick={cancelIcs}>
            取消
          </m3e-button>
        </div>
      </div>
    {/if}
  </div>
</m3e-card>
