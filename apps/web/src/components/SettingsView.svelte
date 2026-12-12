<script lang="ts">
  import {
    createDefaultFuzzyTimes,
    DEFAULT_THEME_COLOR,
    MAX_FUZZY_TIME_CUSTOM_RULES,
    previewIcsImport,
    previewSnapshot,
    type BackupPreviewResult,
    type BuiltinViewId,
    type FuzzyTimeSlotKey,
    type IcsExportMode,
    type IcsImportPreview,
    type IcsSubscription,
    type ListDensity,
    type RowQuickAction,
    type ThemePreference,
    type TrashRetentionDays,
  } from '@siutracker/core';
  import { DENSITY_LABELS, ROW_FIELD_LABELS, ROW_QUICK_ACTION_OPTIONS } from '../lib/priorityMeta';
  import { M3eSnackbar } from '@m3e/web/snackbar';
  import { saveExportFile } from '../lib/androidBridge';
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
  let backupRead = 0;
  let calendarRead = 0;
  let icsDestination = $state<'active' | 'inbox'>('active');
  let icsSectionEl = $state<HTMLElement | null>(null);
  let backupSectionEl = $state<HTMLElement | null>(null);
  let subUrl = $state('');
  let subName = $state('');
  let subDestination = $state('inbox');
  let subFormError = $state('');
  const ICS_OVERLAY_COLORS = [
    { hex: '#2b5f8a', label: '海蓝' },
    { hex: '#2a6558', label: '青松' },
    { hex: '#7d5217', label: '琥珀' },
    { hex: '#563d7c', label: '紫藤' },
    { hex: '#8b3632', label: '朱红' },
    { hex: '#2f5f35', label: '森绿' },
  ] as const;
  let subMode = $state<'import' | 'overlay'>('import');
  let subColor = $state<string>(ICS_OVERLAY_COLORS[0].hex);
  const FUZZY_SLOT_META: ReadonlyArray<{ key: FuzzyTimeSlotKey; label: string; hint: string }> = [
    { key: 'dawn', label: '凌晨', hint: '留空防半夜误响' },
    { key: 'earlyMorning', label: '早上', hint: '含今早/明早/清晨' },
    { key: 'morning', label: '上午', hint: '独立或紧跟日期' },
    { key: 'noon', label: '中午', hint: '独立或紧跟日期' },
    { key: 'afternoon', label: '下午', hint: '独立或紧跟日期' },
    { key: 'evening', label: '傍晚', hint: '独立或紧跟日期' },
    { key: 'night', label: '晚上', hint: '含今晚/明晚/夜里' },
  ];
  let newFuzzyKeyword = $state('');
  let newFuzzyTime = $state('18:30');
  let fuzzyFormError = $state('');
  let quickDatesInput = $derived(store.createDefaults.quickDateDays.join(', '));
  let quickDurationsInput = $derived(store.createDefaults.quickDurationsMin.join(', '));

  let declaredLists = $derived(
    Object.values(store.state.tasks)
      .filter((t) => t.deletedAt === null && Boolean(t.isList || t.nonCompletable))
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  );

  $effect(() => {
    const target = store.settingsFocusSection === 'backup' ? backupSectionEl
      : store.settingsFocusSection === 'ics-subscriptions' ? icsSectionEl : null;
    if (target) {
      store.settingsFocusSection = null;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
        });
      });
    }
  });

  $effect(() => {
    if (
      subDestination.startsWith('list:') &&
      !declaredLists.some((l) => `list:${l.id}` === subDestination)
    ) {
      subDestination = 'inbox';
    }
  });
  const THEME_COLOR_PRESETS = [
    { hex: DEFAULT_THEME_COLOR, label: '青松' },
    { hex: '#2B5F8A', label: '海蓝' },
    { hex: '#563D7C', label: '紫藤' },
    { hex: '#9B4743', label: '陶红' },
  ] as const;
  const DENSITIES: readonly ListDensity[] = ['compact', 'standard', 'comfortable'];
  const HOME_VIEWS: readonly { view: BuiltinViewId; label: string }[] = [
    { view: 'tasks', label: '待办（默认）' },
    { view: 'inbox', label: '收集箱' },
    { view: 'board', label: '看板' },
    { view: 'calendar', label: '日历' },
    { view: 'tags', label: '标签' },
  ];

  function updateRowQuickAction(slot: 0 | 1, value: RowQuickAction): void {
    const current = store.rowDisplay.rowActions ?? (['add-child', 'none'] as const);
    const nextTuple: [RowQuickAction, RowQuickAction] =
      slot === 0 ? [value, current[1]] : [current[0], value];
    store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, rowActions: nextTuple } });
  }

  const PERM_TEXT = {
    granted: '通知已开启，到点时会弹出系统提醒。',
    'supported-default': '开启后会向浏览器申请通知权限；只设了日期的待办需填好上面的提醒时间才会响。',
    denied: '浏览器之前拒绝了通知，请到浏览器网站权限里手动打开。',
    unsupported: '当前浏览器不支持系统通知，打开页面时会在底部弹出提示。',
  } as const;
  function downloadBackup(): void {
    triggerDownload(store.buildExportJson(), 'application/json;charset=utf-8', `siutracker-backup-${store.todayYmd}.json`);
  }

  async function handleFileChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const readId = ++backupRead;
    preview = null;
    pendingRawJson = null;
    try {
      const text = await file.text();
      if (readId !== backupRead) return;
      pendingFileName = file.name;
      pendingRawJson = text;
      preview = previewSnapshot(text);
    } catch {
      if (readId !== backupRead) return;
      pendingFileName = file.name;
      pendingRawJson = null;
      preview = { ok: false, reason: 'INVALID_SHAPE', message: '无法读取文件，请重新选择本机备份。' };
    }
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

  function setThemeColor(themeColor: string): void {
    if (themeColor.toUpperCase() !== store.viewConfig.themeColor) {
      store.patchViewConfig({ themeColor });
    }
  }

  function saveQuickDates(raw: string): void {
    const nums = raw
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 365);
    const unique = nums.filter((n, idx) => nums.indexOf(n) === idx).slice(0, 6);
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
    const unique = mins.filter((n, idx) => mins.indexOf(n) === idx).slice(0, 6);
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
    if (store.android.isNative) {
      void saveExportFile(filename, mime.split(';')[0]!, content).then((saved) => {
        if (saved) M3eSnackbar.open('文件已保存。', { duration: 2400 });
      }).catch(() => M3eSnackbar.open('保存文件失败，请检查可用空间或更换保存位置。', { duration: 4000 }));
      return;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    const readId = ++calendarRead;
    cancelIcs();
    try {
      const text = await file.text();
      if (readId !== calendarRead) return;
      icsPreview = previewIcsImport(text, store.state);
      pendingIcsName = file.name;
      pendingRawIcs = text;
    } catch {
      if (readId !== calendarRead) return;
      M3eSnackbar.open('无法读取日历文件，请检查文件后重新选择。', { duration: 4000 });
    }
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

  function submitNewSubscription(): void {
    let targetStatus: 'active' | 'inbox' = 'active';
    let parentId: string | null = null;
    if (subDestination === 'inbox') {
      targetStatus = 'inbox';
    } else if (subDestination.startsWith('list:')) {
      targetStatus = 'active';
      parentId = subDestination.slice(5) || null;
    }
    const res = store.addIcsSubscription({
      name: subName,
      url: subUrl,
      targetStatus,
      parentId,
      mode: subMode,
      color: subColor,
    });
    if (!res.ok) {
      subFormError = res.error;
      return;
    }
    subUrl = '';
    subName = '';
    subFormError = '';
    void store.refreshIcsSubscription(res.subscription.id);
  }

  function formatSubDestination(sub: IcsSubscription): string {
    if (sub.parentId) {
      const parent = store.state.tasks[sub.parentId];
      return parent && parent.deletedAt === null ? parent.title : '原清单已删除';
    }
    return sub.targetStatus === 'inbox' ? '收集箱' : '待办';
  }

  function formatSubSyncMeta(sub: IcsSubscription): string {
    if (store.syncingIcsIds[sub.id]) return '正在同步…';
    if (!sub.lastSyncedAt) return '尚未同步';
    const d = new Date(sub.lastSyncedAt);
    const timeText = Number.isNaN(d.getTime())
      ? sub.lastSyncedAt
      : d.toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });
    return `${timeText} · 最近同步 ${sub.lastCount} 条`;
  }

  function setFuzzyEnabled(enabled: boolean): void {
    store.setFuzzyTimes({ ...store.fuzzyTimes, enabled });
  }

  function setFuzzySlotTime(key: FuzzyTimeSlotKey, value: string): void {
    const trimmed = value.trim();
    store.setFuzzyTimes({
      ...store.fuzzyTimes,
      slots: { ...store.fuzzyTimes.slots, [key]: trimmed || null },
    });
  }

  function resetDefaultFuzzySlots(): void {
    const defaults = createDefaultFuzzyTimes();
    store.setFuzzyTimes({
      ...store.fuzzyTimes,
      enabled: true,
      slots: defaults.slots,
    });
    fuzzyFormError = '';
  }

  function addCustomFuzzyRule(): void {
    const keyword = newFuzzyKeyword.trim().replace(/\s+/g, ' ');
    const time = newFuzzyTime.trim();
    if (!keyword) {
      fuzzyFormError = '请输入关键词（如「下班后」「睡前」）。';
      return;
    }
    if (keyword.length > 16) {
      fuzzyFormError = '关键词最多 16 个字。';
      return;
    }
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      fuzzyFormError = '请选择有效时间。';
      return;
    }
    const lower = keyword.toLocaleLowerCase();
    const existing = store.fuzzyTimes.custom;
    if (existing.some((r) => r.keyword.toLocaleLowerCase() === lower)) {
      fuzzyFormError = `词条「${keyword}」已存在。`;
      return;
    }
    if (existing.length >= MAX_FUZZY_TIME_CUSTOM_RULES) {
      fuzzyFormError = `最多添加 ${MAX_FUZZY_TIME_CUSTOM_RULES} 条自定义词条。`;
      return;
    }
    store.setFuzzyTimes({
      ...store.fuzzyTimes,
      custom: [...existing, { keyword, time }],
    });
    newFuzzyKeyword = '';
    fuzzyFormError = '';
  }

  function updateCustomFuzzyTime(keyword: string, time: string): void {
    const trimmed = time.trim();
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return;
    store.setFuzzyTimes({
      ...store.fuzzyTimes,
      custom: store.fuzzyTimes.custom.map((r) => (r.keyword === keyword ? { ...r, time: trimmed } : r)),
    });
  }

  function removeCustomFuzzyRule(keyword: string): void {
    store.setFuzzyTimes({
      ...store.fuzzyTimes,
      custom: store.fuzzyTimes.custom.filter((r) => r.keyword !== keyword),
    });
    fuzzyFormError = '';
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

    <div class="theme-color-controls" role="group" aria-labelledby="theme-color-label">
      <div class="setting-copy">
        <span id="theme-color-label" class="setting-label">主题颜色</span>
        <span class="setting-desc">选择预设配色，或自定义主题的主色</span>
      </div>
      <div class="theme-color-options">
        {#each THEME_COLOR_PRESETS as preset (preset.hex)}
          <m3e-button
            variant="outlined"
            size="small"
            toggle
            selected={store.viewConfig.themeColor === preset.hex}
            onbeforeinput={(e: Event) => {
              e.preventDefault();
              setThemeColor(preset.hex);
            }}
          >
            <span slot="icon" class="theme-color-swatch" style:--swatch-color={preset.hex}></span>
            <Icon slot="selected-icon" name="check" size={16} />
            {preset.label}
          </m3e-button>
        {/each}
      </div>
      <div class="theme-color-options">
        <label class="theme-color-custom">
          <input
            type="color"
            value={store.viewConfig.themeColor}
            onchange={(e) => setThemeColor(e.currentTarget.value)}
          />
          自定义颜色
        </label>
        <m3e-button
          variant="text"
          size="small"
          disabled={store.viewConfig.themeColor === DEFAULT_THEME_COLOR}
          onclick={() => setThemeColor(DEFAULT_THEME_COLOR)}
        >
          恢复默认颜色
        </m3e-button>
      </div>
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
        <span class="setting-desc">除了左侧色条外，给整条待办铺一层很淡的底色</span>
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
        <span class="setting-desc">关闭后，已完成清单里若还有未办子项，仍会留着标题方便继续处理</span>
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
        <span class="setting-label">跨层视图显示所属清单路径</span>
        <span class="setting-desc">在焦点、标签、看板和搜索里，顺便显示这条待办属于哪个清单</span>
      </div>
      <m3e-switch
        checked={store.rowDisplay.showBreadcrumb}
        aria-label="显示所属清单路径"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, showBreadcrumb: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">条目行显示快捷按钮</span>
        <span class="setting-desc">关闭后，每行右侧只留一个「⋮」按钮</span>
      </div>
      <m3e-switch
        checked={store.rowDisplay.showQuickActions}
        aria-label="条目行显示快捷按钮"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, showQuickActions: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>

    {#if store.rowDisplay.showQuickActions}
      <div class="setting-row">
        <div class="setting-copy">
          <span class="setting-label">快捷按钮 1</span>
          <span class="setting-desc">行尾第 1 个快捷图标（带「仅清单」的只在清单行出现）</span>
        </div>
        <select
          class="native-input compact-select"
          aria-label="快捷按钮 1"
          value={(store.rowDisplay.rowActions ?? ['add-child', 'none'])[0]}
          onchange={(e) => updateRowQuickAction(0, (e.currentTarget as HTMLSelectElement).value as RowQuickAction)}
        >
          {#each ROW_QUICK_ACTION_OPTIONS as opt (opt.value)}
            <option value={opt.value}>
              {opt.label}{opt.listOnly && !opt.label.includes('仅清单') ? '（仅清单）' : ''}
            </option>
          {/each}
        </select>
      </div>

      <div class="setting-row">
        <div class="setting-copy">
          <span class="setting-label">快捷按钮 2</span>
          <span class="setting-desc">行尾第 2 个快捷图标，选「空」会更干净</span>
        </div>
        <select
          class="native-input compact-select"
          aria-label="快捷按钮 2"
          value={(store.rowDisplay.rowActions ?? ['add-child', 'none'])[1]}
          onchange={(e) => updateRowQuickAction(1, (e.currentTarget as HTMLSelectElement).value as RowQuickAction)}
        >
          {#each ROW_QUICK_ACTION_OPTIONS as opt (opt.value)}
            <option value={opt.value}>
              {opt.label}{opt.listOnly && !opt.label.includes('仅清单') ? '（仅清单）' : ''}
            </option>
          {/each}
        </select>
      </div>
    {/if}

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">滑动菜单显示「添加子项」</span>
        <span class="setting-desc">右滑清单时多出一个「子项」按钮，方便清空行尾图标</span>
      </div>
      <m3e-switch
        checked={Boolean(store.rowDisplay.addChildInSwipe)}
        aria-label="滑动菜单显示添加子项"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.patchViewConfig({ rowDisplay: { ...store.rowDisplay, addChildInSwipe: Boolean(el.checked) } });
        }}
      ></m3e-switch>
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <div class="setting-copy">
        <h2 class="settings-heading">列表上显示哪些信息</h2>
        <span class="setting-desc">关掉不常用的标签，并用上下箭头调整先后顺序。</span>
      </div>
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
    <h2 class="settings-heading">底栏、菜单与启动页</h2>
    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">默认首页</span>
        <span class="setting-desc">每次打开应用时最先看到的页面</span>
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
    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">使用引导</span>
        <span class="setting-desc">重新看一遍上手小提示</span>
      </div>
      <m3e-button variant="outlined" size="small" onclick={() => store.openOnboarding()}>
        重新查看
      </m3e-button>
    </div>
    <div class="triage-actions">
      <m3e-button variant="tonal" size="small" onclick={() => (store.navEditorOpen = true)}>
        <Icon slot="icon" name="tune" size={18} />
        编辑底栏与菜单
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
    <h2 class="settings-heading">快捷新建与提醒</h2>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">默认保存到</span>
        <span class="setting-desc">点右下角「+」新建时默认存到这里；在具体清单里点添加仍会留在原清单。</span>
      </div>
      <m3e-segmented-button aria-label="默认保存到">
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
          待办
        </m3e-button-segment>
      </m3e-segmented-button>
    </div>

    <div class="time-grid-3">
      <label class="field-group">
        <span>只选日期时的提醒时间（留空则不提醒）</span>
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
        <span>快捷日期天数（填数字，用逗号隔开，如 0=今天、1=明天、7=一周后）</span>
        <input
          class="native-input"
          type="text"
          bind:value={quickDatesInput}
          onblur={() => saveQuickDates(quickDatesInput)}
        />
      </label>

      <label class="field-group">
        <span>常用时长选项（分钟，用逗号隔开）</span>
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
        <span class="setting-label">自然语言模糊时段</span>
        <span class="setting-desc">
          输入「今天下午开会」「明早交报告」等不带钟点的表达时自动填入对应时刻；写明点数（如「下午3点」）仍以点数为准，留空则只设日期。
        </span>
      </div>
      <m3e-switch
        checked={store.fuzzyTimes.enabled}
        aria-label="开启自然语言模糊时段"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          setFuzzyEnabled(Boolean(el.checked));
        }}
      ></m3e-switch>
    </div>

    {#if store.fuzzyTimes.enabled}
      <div class="fuzzy-time-panel">
        <div class="fuzzy-slot-grid">
          {#each FUZZY_SLOT_META as slot (slot.key)}
            <div class="fuzzy-slot-item">
              <div class="fuzzy-slot-meta">
                <span class="fuzzy-slot-label">{slot.label}</span>
                <span class="fuzzy-slot-hint">{slot.hint}</span>
              </div>
              <div class="fuzzy-slot-control">
                <input
                  class="native-input fuzzy-time-input"
                  type="time"
                  aria-label={`${slot.label}默认时间`}
                  value={store.fuzzyTimes.slots[slot.key] ?? ''}
                  onchange={(e) => setFuzzySlotTime(slot.key, (e.currentTarget as HTMLInputElement).value)}
                />
                {#if store.fuzzyTimes.slots[slot.key]}
                  <m3e-button
                    variant="text"
                    size="extra-small"
                    aria-label={`清空${slot.label}默认时间`}
                    onclick={() => setFuzzySlotTime(slot.key, '')}
                  >
                    清空
                  </m3e-button>
                {/if}
              </div>
            </div>
          {/each}
        </div>

        <div class="fuzzy-sub-header">
          <span class="setting-label">自定义词条（{store.fuzzyTimes.custom.length}/{MAX_FUZZY_TIME_CUSTOM_RULES}）</span>
          <m3e-button variant="text" size="extra-small" onclick={resetDefaultFuzzySlots}>
            恢复默认时段
          </m3e-button>
        </div>

        {#if store.fuzzyTimes.custom.length > 0}
          <div class="fuzzy-custom-list">
            {#each store.fuzzyTimes.custom as rule (rule.keyword)}
              <div class="fuzzy-custom-item">
                <span class="fuzzy-custom-keyword">{rule.keyword}</span>
                <div class="fuzzy-slot-control">
                  <input
                    class="native-input fuzzy-time-input"
                    type="time"
                    aria-label={`${rule.keyword}对应时间`}
                    value={rule.time}
                    onchange={(e) => updateCustomFuzzyTime(rule.keyword, (e.currentTarget as HTMLInputElement).value)}
                  />
                  <m3e-button
                    variant="text"
                    size="extra-small"
                    aria-label={`删除词条${rule.keyword}`}
                    onclick={() => removeCustomFuzzyRule(rule.keyword)}
                  >
                    删除
                  </m3e-button>
                </div>
              </div>
            {/each}
          </div>
        {/if}

        <div class="fuzzy-custom-add">
          <input
            class="native-input fuzzy-keyword-input"
            type="text"
            maxlength="16"
            placeholder="关键词，如 下班后、睡前、午休"
            aria-label="新增模糊时段关键词"
            bind:value={newFuzzyKeyword}
            onkeydown={(e) => {
              if (e.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                addCustomFuzzyRule();
              }
            }}
          />
          <input
            class="native-input fuzzy-time-input"
            type="time"
            aria-label="新增模糊时段对应时间"
            bind:value={newFuzzyTime}
          />
          <m3e-button variant="tonal" size="extra-small" onclick={addCustomFuzzyRule}>添加</m3e-button>
        </div>
        {#if fuzzyFormError}
          <p class="form-error" style="margin: 0;">{fuzzyFormError}</p>
        {/if}
      </div>
    {/if}

    <m3e-divider></m3e-divider>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">{store.android.isNative ? '手机到期提醒' : '浏览器到期提醒'}</span>
        <span class="setting-desc">
          {store.android.isNative
            ? store.android.reminderStatus?.notificationsGranted
              ? '已允许通知，到点后会由手机系统弹窗提醒，不用常驻后台。'
              : '开启后会向手机申请通知权限。'
            : PERM_TEXT[store.notificationPermission]}
        </span>
      </div>
      <m3e-switch
        checked={store.notificationsEnabled}
        aria-label={store.android.isNative ? '开启手机到期提醒' : '开启浏览器到期提醒'}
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

<m3e-card variant="outlined" class="settings-card" bind:this={backupSectionEl}>
  <div class="settings-card-body">
    <h2 class="settings-heading">备份与恢复</h2>
    <span class="setting-desc">
      你的待办、清单和页面布局都保存在当前设备里。导出一个备份文件，换设备或误删时可以完整还原。
    </span>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">回收站自动清理</span>
        <span class="setting-desc">超过设定天数的已删除待办会在打开应用时自动彻底清除</span>
      </div>
      <select
        class="native-input compact-select"
        aria-label="回收站自动清理"
        value={String(store.viewConfig.trashRetentionDays)}
        onchange={(e) => {
          const days = Number((e.currentTarget as HTMLSelectElement).value) as TrashRetentionDays;
          e.currentTarget.value = String(store.viewConfig.trashRetentionDays);
          store.setTrashRetentionDays(days);
        }}
      >
        <option value="0">不自动清理</option>
        <option value="7">7 天后</option>
        <option value="30">30 天后</option>
        <option value="90">90 天后</option>
      </select>
    </div>

    <m3e-divider></m3e-divider>

    <div class="triage-actions">
      <m3e-button variant="tonal" onclick={downloadBackup}>
        <Icon slot="icon" name="download" size={18} />
        导出备份文件
      </m3e-button>
      <m3e-button variant="outlined" onclick={() => fileInput?.click()}>
        <Icon slot="icon" name="upload" size={18} />
        选择备份恢复…
      </m3e-button>
      <input
        bind:this={fileInput}
        type="file"
        accept="application/json,.json"
        class="hidden-file"
        aria-label="选择备份文件"
        onchange={handleFileChange}
      />
    </div>

    {#if preview}
      {#if preview.ok}
        <div class="backup-preview">
          <strong>备份文件：{pendingFileName}</strong>
          <span>
            待办 {preview.counts.active} · 收集箱 {preview.counts.inbox} · 已完成 {preview.counts.done} ·
            回收站 {preview.counts.trash} · 标签 {preview.counts.tags} · 自定义页面 {preview.counts.customPages}
          </span>
          {#if preview.exportedAt}
            <span class="trash-meta">
              导出时间：{new Date(preview.exportedAt).toLocaleString('zh-CN', { hour12: false })}
            </span>
          {/if}
          <span class="trash-meta">恢复会替换本机的待办、标签和页面布局，并断开网盘同步。建议先导出当前备份。</span>
          <div class="triage-actions">
            <m3e-button variant="filled" size="small" disabled={Boolean(store.saveFailure)} onclick={applyRestore}>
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

<m3e-card variant="outlined" class="settings-card" id="settings-ics-subscriptions" bind:this={icsSectionEl}>
  <div class="settings-card-body">
    <h2 class="settings-heading">日历订阅与导入导出</h2>

    <div class="ics-sub-block">
      <div class="ics-sub-header">
        <div class="setting-copy">
          <span class="setting-label">订阅日历链接（如 Outlook）</span>
          <span class="setting-desc">
            粘贴公开的 <code>.ics</code> 或 <code>webcal://</code> 链接，支持自动换算常见时区与 Outlook 订阅链接，重复刷新会自动更新；可导入为待办或仅在日历只读显示，打开应用超过 30 分钟会自动刷新一次。
          </span>
        </div>
        {#if store.icsSubscriptions.length > 1}
          {@const anySyncing = store.icsSubscriptions.some((s) => Boolean(store.syncingIcsIds[s.id]))}
          <m3e-button
            variant="outlined"
            size="extra-small"
            disabled={anySyncing}
            onclick={() => void store.refreshAllIcsSubscriptions()}
          >
            <Icon slot="icon" name="sync" size={16} />
            {anySyncing ? '同步中…' : '全部刷新'}
          </m3e-button>
        {/if}
      </div>

      <form
        class="ics-sub-form"
        novalidate
        onsubmit={(e) => {
          e.preventDefault();
          submitNewSubscription();
        }}
      >
        <div class="ics-sub-fields">
          <label class="field-group">
            <span>订阅链接</span>
            <input
              class="native-input"
              type="url"
              placeholder="粘贴 https:// 或 webcal:// 日历链接"
              bind:value={subUrl}
              oninput={() => {
                if (subFormError) subFormError = '';
              }}
            />
          </label>

          <label class="field-group">
            <span>名称（选填）</span>
            <input
              class="native-input"
              type="text"
              placeholder="例如：Outlook 工作日历"
              bind:value={subName}
            />
          </label>

        </div>

        <div class="ics-mode-row">
          <span class="ics-mode-label">显示方式</span>
          <div class="ics-mode-options" role="group" aria-label="日历订阅显示方式">
            <button
              type="button"
              class="kb-util-chip"
              class:is-active={subMode === 'import'}
              aria-pressed={subMode === 'import'}
              onclick={() => (subMode = 'import')}
            >
              导入为待办（可勾选和编辑）
            </button>
            <button
              type="button"
              class="kb-util-chip"
              class:is-active={subMode === 'overlay'}
              aria-pressed={subMode === 'overlay'}
              onclick={() => (subMode = 'overlay')}
            >
              仅在日历显示（只读，不混进待办列表）
            </button>
          </div>
        </div>

        {#if subMode === 'import'}
          <label class="field-group">
            <span>同步到</span>
            <select class="native-input" bind:value={subDestination}>
              <option value="inbox">收集箱</option>
              <option value="active">待办（最外层）</option>
              {#each declaredLists as list (list.id)}
                <option value={`list:${list.id}`}>{list.title}</option>
              {/each}
            </select>
          </label>
        {:else}
          <div class="ics-color-row">
            <span class="ics-mode-label">日历颜色</span>
            <div class="ics-color-dots" role="radiogroup" aria-label="日历颜色">
              {#each ICS_OVERLAY_COLORS as opt (opt.hex)}
                <button
                  type="button"
                  class="ics-color-dot"
                  class:is-selected={subColor === opt.hex}
                  style={`background: ${opt.hex};`}
                  role="radio"
                  aria-checked={subColor === opt.hex}
                  aria-label={opt.label}
                  title={opt.label}
                  onclick={() => (subColor = opt.hex)}
                ></button>
              {/each}
            </div>
          </div>
        {/if}

        {#if subFormError}
          <div class="ics-sub-error" role="alert">{subFormError}</div>
        {/if}

        <div class="triage-actions">
          <m3e-button variant="tonal" size="small" onclick={submitNewSubscription}>
            <Icon slot="icon" name="add" size={18} />
            添加并同步
          </m3e-button>
        </div>
      </form>

      {#if store.icsSubscriptions.length > 0}
        <div class="ics-sub-list">
          {#each store.icsSubscriptions as sub (sub.id)}
            {@const isOverlay = sub.mode === 'overlay'}
            {@const nextMode = isOverlay ? 'import' : 'overlay'}
            <div class="ics-sub-item">
              <div class="ics-sub-main">
                <div class="ics-sub-title-row">
                  {#if isOverlay}
                    <span
                      class="ics-sub-color-bar"
                      style={`background: ${sub.color ?? '#2b5f8a'};`}
                      aria-hidden="true"
                    ></span>
                  {/if}
                  <strong>{sub.name}</strong>
                  <span class="meta-pill">{isOverlay ? '仅日历只读' : formatSubDestination(sub)}</span>
                </div>
                <div class="ics-sub-url" title={sub.url}>{sub.url}</div>
                <div class="ics-sub-meta">{formatSubSyncMeta(sub)}</div>
                {#if sub.lastError}
                  <div class="ics-sub-error" role="status">{sub.lastError}</div>
                {/if}
              </div>
              <div class="ics-sub-actions">
                <m3e-switch
                  checked={sub.enabled}
                  aria-label={`启用 ${sub.name} 自动同步`}
                  onchange={(e: Event) => {
                    const el = e.currentTarget as HTMLElement & { checked?: boolean };
                    store.toggleIcsSubscription(sub.id, Boolean(el.checked));
                  }}
                ></m3e-switch>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  disabled={Boolean(store.syncingIcsIds[sub.id])}
                  onclick={() => {
                    store.updateIcsSubscriptionMode(sub.id, nextMode);
                    void store.refreshIcsSubscription(sub.id);
                  }}
                >
                  {isOverlay ? '转为导入待办' : '转为仅日历'}
                </m3e-button>
                <m3e-button
                  variant="outlined"
                  size="extra-small"
                  disabled={Boolean(store.syncingIcsIds[sub.id])}
                  onclick={() => void store.refreshIcsSubscription(sub.id)}
                >
                  刷新
                </m3e-button>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  onclick={() => store.removeIcsSubscription(sub.id)}
                >
                  删除
                </m3e-button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <m3e-divider></m3e-divider>

    <span class="setting-desc">
      也可以手动导入别人发来的 <code>.ics</code> 日历文件（重复导入会自动更新同一项，不会重复生成），或把这里的待办导出成常见格式备份查看。
    </span>

    <div class="triage-actions">
      <m3e-button variant="outlined" size="small" onclick={() => icsInput?.click()}>
        <Icon slot="icon" name="upload" size={18} />
        导入 .ics 文件…
      </m3e-button>
      <m3e-button variant="tonal" size="small" onclick={() => downloadIcs('vtodo')}>
        <Icon slot="icon" name="download" size={18} />
        导出为待办 (.ics)
      </m3e-button>
      <m3e-button variant="tonal" size="small" onclick={() => downloadIcs('vevent')}>
        <Icon slot="icon" name="download" size={18} />
        导出为日程 (.ics)
      </m3e-button>
      <m3e-button variant="outlined" size="small" onclick={downloadCsv}>
        导出表格 (.csv)
      </m3e-button>
      <m3e-button variant="outlined" size="small" onclick={downloadMarkdown}>
        导出文档 (.md)
      </m3e-button>
      <input
        bind:this={icsInput}
        type="file"
        accept="text/calendar,.ics"
        class="hidden-file"
        aria-label="选择日历文件"
        onchange={handleIcsChange}
      />
    </div>

    {#if icsPreview}
      <div class="backup-preview">
        <strong>待导入文件：{pendingIcsName}</strong>
        <span>
          共识别 {icsPreview.totalFound} 条，将新增 {icsPreview.toCreate} 条、更新 {icsPreview.toUpdate} 条{#if icsPreview.linkedChildren > 0}（含 {icsPreview.linkedChildren} 条子项关联）{/if}
        </span>
        {#if icsPreview.warnings.length > 0}
          <div class="backup-error" role="status">
            <strong>提醒（{icsPreview.warnings.length} 条记录缺少日期或格式异常，已略过自动补全日期）：</strong>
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
          <span class="setting-label">新条目放到哪里</span>
          <m3e-segmented-button aria-label="日历导入位置">
            <m3e-button-segment
              value="active"
              checked={icsDestination === 'active'}
              onclick={() => (icsDestination = 'active')}
            >
              待办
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
