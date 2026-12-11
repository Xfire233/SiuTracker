<script lang="ts">
  import '@m3e/web/bottom-sheet';
  import {
    addDaysYmd,
    combineDateAndTime,
    formatRecurrenceLabel,
    parseOutlineText,
    parseQuickCapture,
    weekdayOfYmd,
    type ExplicitPriority,
    type TaskStatus,
  } from '@siutracker/core';
  import { formatDueLabel, formatScheduleLabel, getQuickDatePresets } from '../lib/dateFormat';
  import type { IconName } from '../lib/icons';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  interface Props {
    placeholder?: string;
    parentId?: string | null;
    status?: TaskStatus;
    tagIds?: string[];
    defaultPriority?: ExplicitPriority;
    defaultScheduledAt?: string | null;
    defaultDueAt?: string | null;
    defaultFocused?: boolean;
    expandParentKey?: string;
    compact?: boolean;
    autofocus?: boolean;
    alwaysShowBar?: boolean;
    onSubmitted?: () => void;
    onDone?: () => void;
    onCancel?: () => void;
  }

  let {
    placeholder = '添加待办，试试直接输入「明天下午3点开会」或「每周五发周报」…',
    parentId = null,
    status,
    tagIds = [],
    defaultPriority = 'inherit',
    defaultScheduledAt = null,
    defaultDueAt = null,
    defaultFocused = false,
    expandParentKey,
    compact = false,
    autofocus = false,
    alwaysShowBar = false,
    onSubmitted,
    onDone,
    onCancel,
  }: Props = $props();

  const id = $props.id();
  const priorityHeadingId = `${id}-priority`;
  const pickerTimeId = `${id}-time`;
  const PRIORITY_SHEET_DETENTS = ['fit'];

  let defaultScheduledDate = $derived(defaultScheduledAt ? defaultScheduledAt.slice(0, 10) : null);
  let defaultScheduledHm = $derived(
    defaultScheduledAt && defaultScheduledAt.length >= 16 ? defaultScheduledAt.slice(11, 16) : '',
  );
  let defaultDueDate = $derived(defaultDueAt ? defaultDueAt.slice(0, 10) : null);
  let defaultDueHm = $derived(
    defaultDueAt && defaultDueAt.length >= 16 ? defaultDueAt.slice(11, 16) : '',
  );

  let title = $state('');
  let focused = $state(false);
  let isFocused = $state(false);
  let isHovered = $state(false);
  let isComposing = $state(false);
  let placeholderOverflow = $state(0);
  let lockAttrs = $state(false);
  let ignoreAutoDate = $state(false);
  let ignoreAutoRecurrence = $state(false);
  let lastRawForDateIgnore = '';
  let lastRawForRecurIgnore = '';
  let priority = $derived<ExplicitPriority>(defaultPriority);
  let scheduledYmd = $derived<string | null>(defaultScheduledDate);
  let scheduledTime = $derived<string>(defaultScheduledHm);
  let dueYmd = $derived<string | null>(defaultDueDate);
  let dueTime = $derived<string>(defaultDueHm);
  let clearDueFlag = $state(false);
  let isFocusedFlag = $derived(defaultFocused);
  let inputEl = $state<HTMLInputElement | null>(null);
  let inputWrapEl = $state<HTMLDivElement | null>(null);
  let placeholderTextEl = $state<HTMLSpanElement | null>(null);

  let datePickerOpen = $state(false);
  let datePickerTab = $state<'scheduled' | 'due'>('scheduled');
  let schedDateDraft = $state('');
  let schedTimeDraft = $state('');
  let dueDateDraft = $state('');
  let dueTimeDraft = $state('');
  let clearDueDraft = $state(false);
  let prioPickerOpen = $state(false);

  const QUICK_PRIORITY_OPTIONS: readonly {
    value: ExplicitPriority;
    label: string;
    hint: string;
    icon: IconName;
  }[] = [
    { value: 'urgent', label: '紧急', hint: '马上处理', icon: 'error' },
    { value: 'high', label: '高', hint: '重要优先', icon: 'stat3' },
    { value: 'medium', label: '中', hint: '正常推进', icon: 'stat2' },
    { value: 'low', label: '低', hint: '有空处理', icon: 'stat1' },
    { value: 'none', label: '无优先级', hint: '不继承上级', icon: 'remove' },
    { value: 'inherit', label: '跟随上级清单', hint: '默认按上级清单优先级', icon: 'subdirectory' },
  ];

  $effect(() => {
    if (!autofocus || !inputEl) return;
    const el = inputEl;
    queueMicrotask(() => el.focus());
    const raf = requestAnimationFrame(() => el.focus());
    return () => cancelAnimationFrame(raf);
  });

  $effect(() => {
    const wrap = inputWrapEl;
    const textEl = placeholderTextEl;
    const currentPlaceholder = placeholder;
    void currentPlaceholder;
    if (!wrap || !textEl) {
      placeholderOverflow = 0;
      return;
    }
    const measure = () => {
      placeholderOverflow = Math.max(0, Math.ceil(textEl.scrollWidth - wrap.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    ro.observe(textEl);
    return () => ro.disconnect();
  });

  $effect(() => {
    if (!datePickerOpen && !prioPickerOpen) return;
    return store.registerNativeBackHandler(() => {
      if (prioPickerOpen) closePrioPicker();
      else closeDatePicker();
      return true;
    });
  });

  $effect(() => {
    const current = title;
    if (current.trim() === '') {
      if (ignoreAutoDate) ignoreAutoDate = false;
      if (ignoreAutoRecurrence) ignoreAutoRecurrence = false;
      lastRawForDateIgnore = '';
      lastRawForRecurIgnore = '';
      return;
    }
    if (ignoreAutoDate && lastRawForDateIgnore) {
      const parts = lastRawForDateIgnore.split('\n').filter(Boolean);
      if (parts.length === 0 || parts.some((part) => !current.includes(part))) {
        ignoreAutoDate = false;
        lastRawForDateIgnore = '';
      }
    }
    if (ignoreAutoRecurrence && lastRawForRecurIgnore) {
      if (!current.includes(lastRawForRecurIgnore)) {
        ignoreAutoRecurrence = false;
        lastRawForRecurIgnore = '';
      }
    }
  });

  let pickerQuickChips = $derived.by(() => {
    const today = store.todayYmd;
    const presets = getQuickDatePresets(today, store.createDefaults.quickDateDays);
    const nextMonday = addDaysYmd(today, ((8 - weekdayOfYmd(today)) % 7) || 7);
    return presets.some(({ ymd }) => ymd === nextMonday)
      ? presets
      : [...presets, { label: '下周一', ymd: nextMonday }];
  });
  let activePickerDate = $derived(datePickerTab === 'scheduled' ? schedDateDraft : dueDateDraft);
  let activePickerTime = $derived(datePickerTab === 'scheduled' ? schedTimeDraft : dueTimeDraft);
  let parsed = $derived(
    parseQuickCapture(title, store.todayYmd, {
      ignoreAutoDate,
      ignoreAutoRecurrence,
      fuzzyTimes: store.fuzzyTimes,
    }),
  );
  let hasAutoDateToken = $derived(parsed.tokens.some((t) => (t.kind === 'date' || t.kind === 'time') && t.auto));
  let hasAutoRecurToken = $derived(parsed.tokens.some((t) => t.kind === 'recurrence' && t.auto));
  let showBar = $derived(
    alwaysShowBar ||
      focused ||
      datePickerOpen ||
      prioPickerOpen ||
      title.trim().length > 0 ||
      priority !== defaultPriority ||
      scheduledYmd !== defaultScheduledDate ||
      scheduledTime !== defaultScheduledHm ||
      dueYmd !== defaultDueDate ||
      dueTime !== defaultDueHm ||
      clearDueFlag ||
      isFocusedFlag !== defaultFocused ||
      lockAttrs,
  );

  function dismissAutoDate(): void {
    const rawParts = parsed.tokens
      .filter((t) => (t.kind === 'date' || t.kind === 'time') && t.auto)
      .map((t) => t.raw);
    lastRawForDateIgnore = rawParts.join('\n');
    ignoreAutoDate = true;
    inputEl?.focus();
  }

  function dismissAutoRecurrence(): void {
    const rawPart = parsed.tokens.find((t) => t.kind === 'recurrence' && t.auto)?.raw ?? '';
    lastRawForRecurIgnore = rawPart;
    ignoreAutoRecurrence = true;
    inputEl?.focus();
  }

  function openDatePicker(initialTab: 'scheduled' | 'due'): void {
    datePickerTab = initialTab;
    schedDateDraft = scheduledYmd ?? '';
    schedTimeDraft = scheduledTime;
    dueDateDraft = dueYmd ?? '';
    dueTimeDraft = dueTime;
    clearDueDraft = clearDueFlag;
    datePickerOpen = true;
  }

  function closeDatePicker(): void {
    datePickerOpen = false;
    queueMicrotask(() => inputEl?.focus());
  }

  function applyDatePicker(): void {
    scheduledYmd = schedDateDraft || null;
    scheduledTime = schedDateDraft ? schedTimeDraft : '';
    dueYmd = dueDateDraft || null;
    dueTime = dueDateDraft ? dueTimeDraft : '';
    clearDueFlag = clearDueDraft;
    closeDatePicker();
  }

  function setActivePickerDate(value: string): void {
    if (datePickerTab === 'scheduled') {
      schedDateDraft = value;
      if (!value) schedTimeDraft = '';
    } else {
      dueDateDraft = value;
      clearDueDraft = !value;
      if (!value) dueTimeDraft = '';
    }
  }

  function clearActivePickerDate(): void {
    setActivePickerDate('');
    applyDatePicker();
  }

  function closePrioPicker(): void {
    prioPickerOpen = false;
  }

  function selectPriority(next: ExplicitPriority): void {
    priority = next;
    closePrioPicker();
  }

  function priorityLabel(): string {
    if (priority === 'inherit') return '优先级';
    if (priority === 'none') return '无';
    return EFFECTIVE_PRIORITY_META[priority].label;
  }

  function uniqueStrings(items: readonly string[]): string[] {
    const out: string[] = [];
    for (const item of items) {
      if (!out.includes(item)) out.push(item);
    }
    return out;
  }

  function submit(): void {
    const raw = title.trim();
    if (!raw) return;
    const tokenResult = parseQuickCapture(raw, store.todayYmd, {
      ignoreAutoDate,
      ignoreAutoRecurrence,
      fuzzyTimes: store.fuzzyTimes,
    });
    const parsedTagIds =
      tokenResult.tagNames.length > 0 ? store.ensureTagsByNames(tokenResult.tagNames) : [];
    const mergedTagIds = uniqueStrings([...tagIds, ...parsedTagIds]);

    const draftScheduledAt = scheduledYmd
      ? combineDateAndTime(scheduledYmd, scheduledTime || null)
      : null;
    const draftScheduledHasTime = Boolean(scheduledYmd && scheduledTime);
    const finalScheduledAt = tokenResult.scheduledAt ?? draftScheduledAt;
    const finalScheduledEndAt = tokenResult.scheduledAt ? (tokenResult.scheduledEndAt ?? null) : null;
    const finalScheduledHasTime = tokenResult.scheduledAt
      ? tokenResult.scheduledHasTime
      : draftScheduledHasTime;
    const finalDueAt = dueYmd ? combineDateAndTime(dueYmd, dueTime || null) : null;
    const finalDueHasTime = Boolean(dueYmd && dueTime);
    const finalPriority = tokenResult.priority ?? priority;

    store.addTask(
      {
        title: tokenResult.title,
        parentId,
        status,
        tagIds: mergedTagIds,
        priority: finalPriority,
        scheduledAt: finalScheduledAt,
        scheduledEndAt: finalScheduledEndAt,
        scheduledHasTime: finalScheduledHasTime,
        dueAt: finalDueAt,
        dueHasTime: finalDueHasTime,
        clearDue: clearDueFlag,
        recurrence: tokenResult.recurrence ?? null,
        isFocused: isFocusedFlag,
      },
      expandParentKey,
    );
    title = '';
    ignoreAutoDate = false;
    ignoreAutoRecurrence = false;
    lastRawForDateIgnore = '';
    lastRawForRecurIgnore = '';
    if (!lockAttrs) {
      priority = defaultPriority;
      scheduledYmd = defaultScheduledDate;
      scheduledTime = defaultScheduledHm;
      dueYmd = defaultDueDate;
      dueTime = defaultDueHm;
      clearDueFlag = false;
      isFocusedFlag = defaultFocused;
    }
    onDone?.();
    onSubmitted?.();
    inputEl?.focus();
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      if (title) {
        title = '';
      } else {
        inputEl?.blur();
        focused = false;
        onCancel?.();
      }
    }
  }

  function handlePaste(e: ClipboardEvent): void {
    const raw = e.clipboardData?.getData('text/plain') ?? '';
    if (!raw.includes('\n') && !raw.includes('\r')) return;
    const nodes = parseOutlineText(raw);
    if (!nodes) return;
    e.preventDefault();
    store.pendingOutlinePaste = {
      rawText: raw,
      nodes,
      baseInput: {
        parentId,
        status,
        tagIds,
        priority,
        scheduledAt: scheduledYmd ? combineDateAndTime(scheduledYmd, scheduledTime || null) : null,
        scheduledHasTime: Boolean(scheduledYmd && scheduledTime),
        dueAt: dueYmd ? combineDateAndTime(dueYmd, dueTime || null) : null,
        dueHasTime: Boolean(dueYmd && dueTime),
        clearDue: clearDueFlag,
        isFocused: isFocusedFlag,
      },
      onPasteSingle: (singleLine: string) => {
        title = title ? `${title} ${singleLine}` : singleLine;
        inputEl?.focus();
      },
    };
  }
</script>

<div
  class="quick-add"
  class:compact
  onfocusin={() => (focused = true)}
  onfocusout={(e) => {
    if (datePickerOpen || prioPickerOpen) return;
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) {
      focused = false;
      if (compact && !title.trim()) onCancel?.();
    }
  }}
>
  <div class="quick-add-main">
    <span class="quick-add-plus"><Icon name="add" size={compact ? 18 : 21} /></span>
    <div
      class="quick-input-wrap"
      bind:this={inputWrapEl}
      onmouseenter={() => (isHovered = true)}
      onmouseleave={() => (isHovered = false)}
      role="presentation"
    >
      {#if title.length === 0 && !isComposing}
        <span
          class="quick-placeholder-layer"
          class:has-overflow={placeholderOverflow > 4}
          class:is-marquee={placeholderOverflow > 4 && (isFocused || isHovered)}
          style={placeholderOverflow > 4
            ? `--marquee-shift: -${placeholderOverflow + 14}px; --marquee-duration: ${Math.max(4.5, Math.min(14, (placeholderOverflow + 14) / 36 + 2.4)).toFixed(2)}s;`
            : undefined}
          aria-hidden="true"
        >
          <span class="quick-placeholder-text" bind:this={placeholderTextEl}>{placeholder}</span>
        </span>
      {/if}
      <input
        bind:this={inputEl}
        bind:value={title}
        type="text"
        class="bare-input"
        placeholder=""
        aria-label={placeholder}
        onfocus={() => (isFocused = true)}
        onblur={() => (isFocused = false)}
        oncompositionstart={() => (isComposing = true)}
        oncompositionend={() => (isComposing = false)}
        onkeydown={handleKeydown}
        onpaste={handlePaste}
      />
    </div>
    {#if compact}
      <m3e-icon-button
        size="extra-small"
        aria-label="取消"
        onpointerdown={(e: PointerEvent) => e.preventDefault()}
        onclick={() => onCancel?.()}
      >
        <Icon name="close" size={16} />
      </m3e-icon-button>
    {/if}
  </div>

  {#if parsed.tokens.length > 0}
    <div class="token-preview-strip" aria-live="polite">
      {#if parsed.scheduledAt}
        {@const schedLabel = `计划 ${formatScheduleLabel(parsed.scheduledAt, parsed.scheduledEndAt ?? null, parsed.scheduledHasTime, store.todayYmd)}`}
        {#if hasAutoDateToken}
          <button
            type="button"
            class="meta-pill token-chip parse-pill is-dismissible"
            title="点击取消自动识别，保留原文"
            onpointerdown={(e) => e.preventDefault()}
            onclick={dismissAutoDate}
          >
            <Icon name="schedule" size={12} />
            <span>{schedLabel}</span>
            <span class="parse-pill-x" aria-hidden="true">×</span>
          </button>
        {:else}
          <span class="meta-pill token-chip">
            <Icon name="schedule" size={12} />
            {schedLabel}
          </span>
        {/if}
      {/if}
      {#if parsed.recurrence}
        {@const recLabel = formatRecurrenceLabel(parsed.recurrence)}
        {#if hasAutoRecurToken}
          <button
            type="button"
            class="meta-pill token-chip parse-pill is-dismissible"
            title="点击取消自动识别，保留原文"
            onpointerdown={(e) => e.preventDefault()}
            onclick={dismissAutoRecurrence}
          >
            <Icon name="repeat" size={12} />
            <span>{recLabel}</span>
            <span class="parse-pill-x" aria-hidden="true">×</span>
          </button>
        {:else}
          <span class="meta-pill token-chip">
            <Icon name="repeat" size={12} />
            {recLabel}
          </span>
        {/if}
      {/if}
      {#if parsed.priority}
        <span class="meta-pill prio-pill" data-prio={parsed.priority === 'inherit' ? 'none' : parsed.priority}>
          <Icon name={EFFECTIVE_PRIORITY_META[parsed.priority === 'inherit' ? 'none' : parsed.priority].icon} size={12} />
          {parsed.priority === 'none' ? '无' : EFFECTIVE_PRIORITY_META[parsed.priority === 'inherit' ? 'none' : parsed.priority].label}
        </span>
      {/if}
      {#each parsed.tagNames as tagName (tagName)}
        <span class="meta-pill tag-pill">#{tagName}</span>
      {/each}
    </div>
  {/if}

  {#if showBar}
    <div class="quick-add-bar">
      <div class="quick-add-meta">
        <m3e-button
          class="quick-add-chip-btn"
          variant={scheduledYmd ? 'tonal' : 'text'}
          size="extra-small"
          aria-label="设置计划时间"
          aria-haspopup="dialog"
          onclick={() => openDatePicker('scheduled')}
        >
          <Icon slot="icon" name="schedule" size={16} />
          {scheduledYmd
            ? formatDueLabel(
                {
                  value: combineDateAndTime(scheduledYmd, scheduledTime || null),
                  hasTime: Boolean(scheduledTime),
                  fromSchedule: true,
                },
                store.todayYmd,
              )
            : '日期'}
        </m3e-button>

        <m3e-button
          class="quick-add-chip-btn"
          variant={dueYmd || clearDueFlag ? 'tonal' : 'text'}
          size="extra-small"
          aria-label="设置截止时间"
          aria-haspopup="dialog"
          onclick={() => openDatePicker('due')}
        >
          <Icon slot="icon" name="event" size={16} />
          {#if dueYmd}
            截止 {formatDueLabel(
              {
                value: combineDateAndTime(dueYmd, dueTime || null),
                hasTime: Boolean(dueTime),
                fromSchedule: false,
              },
              store.todayYmd,
            )}
          {:else}
            {clearDueFlag ? '无截止' : '截止'}
          {/if}
        </m3e-button>

        <m3e-button
          class="quick-add-chip-btn"
          variant={priority !== 'inherit' ? 'tonal' : 'text'}
          size="extra-small"
          aria-label="设置优先级"
          aria-haspopup="dialog"
          aria-expanded={prioPickerOpen}
          onclick={() => (prioPickerOpen = true)}
        >
          <Icon
            slot="icon"
            name={priority === 'inherit' ? 'flag' : EFFECTIVE_PRIORITY_META[priority].icon}
            size={16}
          />
          {priorityLabel()}
        </m3e-button>

        <m3e-button
          variant={isFocusedFlag ? 'tonal' : 'text'}
          size="extra-small"
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={() => {
            isFocusedFlag = !isFocusedFlag;
            inputEl?.focus();
          }}
        >
          <Icon slot="icon" name={isFocusedFlag ? 'star' : 'starOutline'} size={16} />
          焦点
        </m3e-button>

        <m3e-icon-button
          size="extra-small"
          variant={lockAttrs ? 'tonal' : 'standard'}
          aria-label={lockAttrs ? '已锁定属性（连续录入保留）' : '记住上一条属性'}
          title={lockAttrs ? '已锁定：连续录入保留属性' : '记住上一条属性'}
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={() => {
            lockAttrs = !lockAttrs;
            inputEl?.focus();
          }}
        >
          <Icon name={lockAttrs ? 'lock' : 'lockOpen'} size={16} />
        </m3e-icon-button>
      </div>

      <div class="quick-add-submit">
        <m3e-button
          variant="filled"
          size="extra-small"
          disabled={!title.trim()}
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={submit}
        >
          添加
        </m3e-button>
      </div>
    </div>
  {/if}
</div>

<m3e-dialog
  class="compact-dialog"
  open={datePickerOpen}
  onclosed={closeDatePicker}
  onkeydown={(e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation();
  }}
>
  <span slot="header">设置日期与时间</span>
  {#if datePickerOpen}
    <div class="dialog-stack">
      <m3e-segmented-button class="date-picker-tabs" hide-selection-indicator aria-label="日期类型">
        <m3e-button-segment
          value="scheduled"
          checked={datePickerTab === 'scheduled'}
          onclick={() => (datePickerTab = 'scheduled')}
        >
          <span>计划时间</span>
        </m3e-button-segment>
        <m3e-button-segment
          value="due"
          checked={datePickerTab === 'due'}
          onclick={() => (datePickerTab = 'due')}
        >
          <span>截止时间</span>
        </m3e-button-segment>
      </m3e-segmented-button>

      <m3e-chip-set>
        {#each pickerQuickChips as chip (chip.label)}
          <m3e-assist-chip onclick={() => setActivePickerDate(chip.ymd)}>
            {chip.label}
          </m3e-assist-chip>
        {/each}
      </m3e-chip-set>

      <label class="field-group">
        <span>{datePickerTab === 'scheduled' ? '计划日期' : '截止日期'}</span>
        <input
          class="native-input"
          type="date"
          value={activePickerDate}
          oninput={(e) => setActivePickerDate(e.currentTarget.value)}
        />
      </label>

      {#if datePickerTab === 'due' && !dueDateDraft}
        <div class="quick-picker-label-row">
          <span class="setting-desc">{clearDueDraft ? '不设置截止时间' : '未单独设置时，截止时间沿用计划。'}</span>
          {#if clearDueDraft}
            <m3e-button variant="text" size="extra-small" onclick={() => (clearDueDraft = false)}>
              恢复沿用
            </m3e-button>
          {/if}
        </div>
      {/if}

      <div class="field-group">
        <div class="quick-picker-label-row">
          <label for={pickerTimeId}>时刻（可选）</label>
          {#if activePickerTime}
            <m3e-button
              variant="text"
              size="extra-small"
              onclick={() => {
                if (datePickerTab === 'scheduled') schedTimeDraft = '';
                else dueTimeDraft = '';
              }}
            >
              清时刻
            </m3e-button>
          {/if}
        </div>
        <input
          id={pickerTimeId}
          class="native-input"
          type="time"
          disabled={!activePickerDate}
          value={activePickerTime}
          oninput={(e) => {
            const v = (e.currentTarget as HTMLInputElement).value;
            if (datePickerTab === 'scheduled') schedTimeDraft = v;
            else dueTimeDraft = v;
          }}
        />
      </div>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={clearActivePickerDate}>清空日期</m3e-button>
    <m3e-button variant="text" onclick={closeDatePicker}>取消</m3e-button>
    <m3e-button variant="filled" onclick={applyDatePicker}>确定</m3e-button>
  </div>
</m3e-dialog>

<m3e-bottom-sheet
  class="quick-priority-sheet"
  modal
  handle
  handle-label="收起优先级菜单"
  hideable
  detents={PRIORITY_SHEET_DETENTS}
  aria-labelledby={priorityHeadingId}
  open={prioPickerOpen}
  onclosed={closePrioPicker}
  onkeydown={(e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closePrioPicker();
  }}
>
  <span slot="header" id={priorityHeadingId}>选择优先级</span>
  <div class="quick-prio-list" role="group" aria-label="优先级选项">
    {#each QUICK_PRIORITY_OPTIONS as opt (opt.value)}
      {#if opt.value === 'none'}
        <m3e-divider></m3e-divider>
      {/if}
      <button
        type="button"
        class="quick-prio-option"
        class:selected={priority === opt.value}
        data-prio={opt.value}
        aria-pressed={priority === opt.value}
        onclick={() => selectPriority(opt.value)}
      >
        <span class="quick-prio-badge">
          <Icon name={opt.icon} size={17} />
        </span>
        <span class="quick-prio-copy">
          <span class="quick-prio-title">{opt.label}</span>
          <span class="quick-prio-hint">{opt.hint}</span>
        </span>
        {#if priority === opt.value}
          <span class="quick-prio-check">
            <Icon name="check" size={18} />
          </span>
        {/if}
      </button>
    {/each}
  </div>
  <div class="quick-priority-footer">
    <m3e-button variant="text" onclick={closePrioPicker}>取消</m3e-button>
  </div>
</m3e-bottom-sheet>

<style>
  .date-picker-tabs {
    width: 100%;
    --m3e-segmented-button-height: max(48px, 3rem);
    --m3e-segmented-button-padding-start: 8px;
    --m3e-segmented-button-padding-end: 8px;
  }

  .date-picker-tabs m3e-button-segment {
    flex: 1 1 0;
  }

  .date-picker-tabs span {
    display: block;
    white-space: normal;
    text-align: center;
  }

  .date-picker-tabs m3e-button-segment[checked] span {
    font-weight: 700;
  }

  .quick-priority-sheet {
    --m3e-bottom-sheet-max-width: 420px;
  }

  .quick-prio-list m3e-divider {
    margin-block: 4px;
  }

  .quick-priority-footer {
    display: flex;
    justify-content: flex-end;
    padding-block: 8px env(safe-area-inset-bottom, 0px);
  }
</style>
