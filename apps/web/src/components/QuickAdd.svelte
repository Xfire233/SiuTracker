<script lang="ts">
  import { onDestroy } from 'svelte';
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
  let prioPickerOpen = $state(false);

  let chipPressTimer: number | null = null;
  let chipPressPointerId: number | null = null;
  let chipPressStartX = 0;
  let chipPressStartY = 0;
  let suppressChipClickUntil = 0;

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

  function clearChipLongPress(): void {
    if (chipPressTimer !== null) {
      window.clearTimeout(chipPressTimer);
      chipPressTimer = null;
    }
    chipPressPointerId = null;
  }

  onDestroy(clearChipLongPress);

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

  const PRIO_CYCLE: readonly ExplicitPriority[] = ['inherit', 'urgent', 'high', 'medium', 'low', 'none'];
  let presets = $derived(getQuickDatePresets(store.todayYmd, store.createDefaults.quickDateDays));
  let pickerQuickChips = $derived.by(() => {
    const today = store.todayYmd;
    const daysUntilNextMonday = ((8 - weekdayOfYmd(today)) % 7) || 7;
    return [
      { label: '今天', ymd: today },
      { label: '明天', ymd: addDaysYmd(today, 1) },
      { label: '后天', ymd: addDaysYmd(today, 2) },
      { label: '下周一', ymd: addDaysYmd(today, daysUntilNextMonday) },
    ];
  });
  let activePickerDate = $derived(datePickerTab === 'scheduled' ? schedDateDraft : dueDateDraft);
  let activePickerTime = $derived(datePickerTab === 'scheduled' ? schedTimeDraft : dueTimeDraft);
  let parsed = $derived(parseQuickCapture(title, store.todayYmd, { ignoreAutoDate, ignoreAutoRecurrence }));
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

  function cyclePriority(): void {
    const idx = PRIO_CYCLE.indexOf(priority);
    priority = PRIO_CYCLE[(idx + 1) % PRIO_CYCLE.length] ?? 'inherit';
    inputEl?.focus();
  }

  function cycleQuickSchedule(): void {
    if (presets.length === 0) return;
    if (scheduledYmd === null) {
      scheduledYmd = presets[0]!.ymd;
    } else {
      const idx = presets.findIndex((p) => p.ymd === scheduledYmd);
      if (idx === -1 || idx === presets.length - 1) {
        scheduledYmd = null;
        scheduledTime = '';
      } else {
        scheduledYmd = presets[idx + 1]!.ymd;
      }
    }
    inputEl?.focus();
  }

  function handleChipPointerDown(e: PointerEvent, onLongPress: () => void): void {
    e.preventDefault();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearChipLongPress();
    chipPressPointerId = e.pointerId;
    chipPressStartX = e.clientX;
    chipPressStartY = e.clientY;
    chipPressTimer = window.setTimeout(() => {
      chipPressTimer = null;
      chipPressPointerId = null;
      suppressChipClickUntil = Date.now() + 500;
      navigator.vibrate?.(15);
      onLongPress();
    }, 360);
  }

  function handleChipPointerMove(e: PointerEvent): void {
    if (chipPressPointerId !== e.pointerId || chipPressTimer === null) return;
    if (Math.hypot(e.clientX - chipPressStartX, e.clientY - chipPressStartY) >= 8) {
      clearChipLongPress();
    }
  }

  function handleChipPointerEnd(e: PointerEvent): void {
    if (chipPressPointerId === e.pointerId) {
      clearChipLongPress();
    }
  }

  function openDatePicker(initialTab: 'scheduled' | 'due' = 'scheduled'): void {
    clearChipLongPress();
    datePickerTab = initialTab;
    schedDateDraft = scheduledYmd ?? '';
    schedTimeDraft = scheduledTime;
    dueDateDraft = dueYmd ?? '';
    dueTimeDraft = dueTime;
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
    datePickerOpen = false;
    queueMicrotask(() => inputEl?.focus());
  }

  function clearActivePickerDate(): void {
    if (datePickerTab === 'scheduled') {
      schedDateDraft = '';
      schedTimeDraft = '';
    } else {
      dueDateDraft = '';
      dueTimeDraft = '';
    }
    applyDatePicker();
  }

  function openPrioPicker(): void {
    clearChipLongPress();
    prioPickerOpen = true;
  }

  function closePrioPicker(): void {
    prioPickerOpen = false;
    queueMicrotask(() => inputEl?.focus());
  }

  function selectPriority(next: ExplicitPriority): void {
    priority = next;
    prioPickerOpen = false;
    queueMicrotask(() => inputEl?.focus());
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
    const tokenResult = parseQuickCapture(raw, store.todayYmd, { ignoreAutoDate, ignoreAutoRecurrence });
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
          title="短按切换预设，长按或右键自选具体日期时间"
          onpointerdown={(e: PointerEvent) => handleChipPointerDown(e, () => openDatePicker('scheduled'))}
          onpointermove={handleChipPointerMove}
          onpointerup={handleChipPointerEnd}
          onpointercancel={handleChipPointerEnd}
          oncontextmenu={(e: MouseEvent) => {
            e.preventDefault();
            clearChipLongPress();
            if (!datePickerOpen) openDatePicker('scheduled');
          }}
          onclick={() => {
            if (Date.now() < suppressChipClickUntil) return;
            cycleQuickSchedule();
          }}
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

        {#if dueYmd}
          <m3e-button
            class="quick-add-chip-btn"
            variant="tonal"
            size="extra-small"
            title="短按清除截止时间，长按或右键编辑日期时间"
            onpointerdown={(e: PointerEvent) => handleChipPointerDown(e, () => openDatePicker('due'))}
            onpointermove={handleChipPointerMove}
            onpointerup={handleChipPointerEnd}
            onpointercancel={handleChipPointerEnd}
            oncontextmenu={(e: MouseEvent) => {
              e.preventDefault();
              clearChipLongPress();
              if (!datePickerOpen) openDatePicker('due');
            }}
            onclick={() => {
              if (Date.now() < suppressChipClickUntil) return;
              dueYmd = null;
              dueTime = '';
              inputEl?.focus();
            }}
          >
            <Icon slot="icon" name="event" size={16} />
            截止 {formatDueLabel(
              {
                value: combineDateAndTime(dueYmd, dueTime || null),
                hasTime: Boolean(dueTime),
                fromSchedule: false,
              },
              store.todayYmd,
            )} ×
          </m3e-button>
        {/if}

        <m3e-button
          class="quick-add-chip-btn"
          variant={priority !== 'inherit' ? 'tonal' : 'text'}
          size="extra-small"
          title="短按切换优先级，长按或右键直接选择"
          onpointerdown={(e: PointerEvent) => handleChipPointerDown(e, openPrioPicker)}
          onpointermove={handleChipPointerMove}
          onpointerup={handleChipPointerEnd}
          onpointercancel={handleChipPointerEnd}
          oncontextmenu={(e: MouseEvent) => {
            e.preventDefault();
            clearChipLongPress();
            if (!prioPickerOpen) openPrioPicker();
          }}
          onclick={() => {
            if (Date.now() < suppressChipClickUntil) return;
            cyclePriority();
          }}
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
          <Icon slot="icon" name={isFocusedFlag ? 'wbSunny' : 'wbSunnyOutline'} size={16} />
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
      <m3e-segmented-button aria-label="日期类型">
        <m3e-button-segment
          value="scheduled"
          checked={datePickerTab === 'scheduled'}
          onclick={() => (datePickerTab = 'scheduled')}
        >
          计划时间{schedDateDraft ? ' · 已设' : ''}
        </m3e-button-segment>
        <m3e-button-segment
          value="due"
          checked={datePickerTab === 'due'}
          onclick={() => (datePickerTab = 'due')}
        >
          截止时间{dueDateDraft ? ' · 已设' : ''}
        </m3e-button-segment>
      </m3e-segmented-button>

      <m3e-chip-set>
        {#each pickerQuickChips as chip (chip.label)}
          <m3e-assist-chip
            onclick={() => {
              if (datePickerTab === 'scheduled') schedDateDraft = chip.ymd;
              else dueDateDraft = chip.ymd;
            }}
          >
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
          oninput={(e) => {
            const v = (e.currentTarget as HTMLInputElement).value;
            if (datePickerTab === 'scheduled') {
              schedDateDraft = v;
              if (!v) schedTimeDraft = '';
            } else {
              dueDateDraft = v;
              if (!v) dueTimeDraft = '';
            }
          }}
        />
      </label>

      <div class="field-group">
        <div class="quick-picker-label-row">
          <span>时刻（可选）</span>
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

<m3e-dialog
  class="compact-dialog"
  open={prioPickerOpen}
  onclosed={closePrioPicker}
  onkeydown={(e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation();
  }}
>
  <span slot="header">选择优先级</span>
  {#if prioPickerOpen}
    <div class="quick-prio-list" role="listbox" aria-label="优先级选项">
      {#each QUICK_PRIORITY_OPTIONS as opt (opt.value)}
        <button
          type="button"
          class="quick-prio-option"
          class:selected={priority === opt.value}
          data-prio={opt.value}
          role="option"
          aria-selected={priority === opt.value}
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
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={closePrioPicker}>取消</m3e-button>
  </div>
</m3e-dialog>
