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
    type RecurrenceRule,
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
    defaultPinned?: boolean;
    expandParentKey?: string;
    compact?: boolean;
    autofocus?: boolean;
    alwaysShowBar?: boolean;
    onSubmitted?: () => void;
    onDone?: () => void;
    onCancel?: () => void;
    onDraftChange?: (hasTitle: boolean) => void;
    onEmptySplit?: () => void;
    destinationMissing?: boolean;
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
    defaultPinned = false,
    expandParentKey,
    compact = false,
    autofocus = false,
    alwaysShowBar = false,
    onSubmitted,
    onDone,
    onCancel,
    onDraftChange,
    onEmptySplit,
    destinationMissing = false,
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
  let hasTitle = $derived(Boolean(title.trim()));
  let saveError = $state('');
  let rememberedTagIds = $state<string[]>([]);
  let rememberedRecurrence = $state.raw<RecurrenceRule | null>(null);
  let rememberedEnd = $state<string | null>(null);
  let overriddenSchedule = $state<string | null>(null);
  let overriddenPriority = $state<ExplicitPriority | null>(null);
  let focused = $state(false);
  let isFocused = $state(false);
  let isHovered = $state(false);
  let isComposing = $state(false);
  let compositionText = $state('');
  let captureText = $derived(isComposing ? compositionText : title);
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
  let datePickerBody = $state<HTMLDivElement>();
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
    if (autofocus) inputEl?.focus();
  });

  $effect(() => onDraftChange?.(hasTitle));

  $effect(() => {
    const wrap = inputWrapEl;
    const textEl = placeholderTextEl;
    if (!wrap || !textEl) {
      placeholderOverflow = 0;
      return;
    }
    const measure = () => {
      placeholderOverflow = Math.max(0, Math.ceil(textEl.scrollWidth - wrap.clientWidth));
    };
    if (typeof ResizeObserver === 'undefined') {
      measure();
      return;
    }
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
    const current = captureText;
    if (current.trim() === '') {
      overriddenSchedule = null;
      overriddenPriority = null;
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
    captureText.trim() ? parseQuickCapture(captureText, store.todayYmd, {
      ignoreAutoDate,
      ignoreAutoRecurrence,
      fuzzyTimes: store.fuzzyTimes,
    }) : null,
  );
  let selectedPriority = $derived(parsed?.priority && parsed.priority !== overriddenPriority
    ? parsed.priority : priority);
  let selectedSchedule = $derived.by(() => {
    if (parsed?.scheduledAt && parsed.scheduledAt !== overriddenSchedule) {
      // A clock without a day belongs to the selected calendar cell, not necessarily today.
      const timeOnly = scheduledYmd && !parsed.recurrence && !parsed.tokens.some((t) => t.kind === 'date');
      const day = timeOnly ? scheduledYmd : null;
      const end = parsed.scheduledEndAt;
      return {
        start: day ? day + parsed.scheduledAt.slice(10) : parsed.scheduledAt,
        end: day && end ? day + end.slice(10) : end ?? null,
      };
    }
    return {
      start: scheduledYmd ? combineDateAndTime(scheduledYmd, scheduledTime || null) : null,
      end: rememberedEnd,
    };
  });
  let scheduledLabel = $derived(selectedSchedule.start
    ? formatScheduleLabel(selectedSchedule.start, selectedSchedule.end, selectedSchedule.start.length >= 16, store.todayYmd)
    : '日期');
  let hasAutoDateToken = $derived(parsed?.tokens.some((t) => (t.kind === 'date' || t.kind === 'time') && t.auto));
  let hasAutoRecurToken = $derived(parsed?.tokens.some((t) => t.kind === 'recurrence' && t.auto));
  let showBar = $derived(
    alwaysShowBar ||
      focused ||
      datePickerOpen ||
      prioPickerOpen ||
      hasTitle ||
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
    if (!parsed) return;
    const rawParts = parsed.tokens
      .filter((t) => (t.kind === 'date' || t.kind === 'time') && t.auto)
      .map((t) => t.raw);
    lastRawForDateIgnore = rawParts.join('\n');
    ignoreAutoDate = true;
    inputEl?.focus();
  }

  function dismissAutoRecurrence(): void {
    if (!parsed) return;
    const rawPart = parsed.tokens.find((t) => t.kind === 'recurrence' && t.auto)?.raw ?? '';
    lastRawForRecurIgnore = rawPart;
    ignoreAutoRecurrence = true;
    inputEl?.focus();
  }

  function openDatePicker(initialTab: 'scheduled' | 'due'): void {
    datePickerTab = initialTab;
    schedDateDraft = selectedSchedule.start?.slice(0, 10) ?? '';
    schedTimeDraft = selectedSchedule.start?.slice(11, 16) ?? '';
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
    const invalid = datePickerBody?.querySelector<HTMLInputElement>('input:invalid');
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    const next = schedDateDraft ? combineDateAndTime(schedDateDraft, schedTimeDraft || null) : null;
    if (next !== selectedSchedule.start) {
      const { start, end } = selectedSchedule;
      rememberedEnd = end && next && start?.slice(11) === schedTimeDraft && schedTimeDraft
        ? schedDateDraft + end.slice(10) : null;
      overriddenSchedule = parsed?.scheduledAt ?? null;
      scheduledYmd = schedDateDraft || null;
      scheduledTime = schedDateDraft ? schedTimeDraft : '';
    }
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
    overriddenPriority = parsed?.priority ?? null;
    priority = next;
    closePrioPicker();
  }

  function priorityLabel(): string {
    if (selectedPriority === 'inherit') return '优先级';
    if (selectedPriority === 'none') return '无';
    return EFFECTIVE_PRIORITY_META[selectedPriority].label;
  }

  function baseAttributes() {
    return {
      parentId,
      status,
      tagIds: rememberedTagIds.length ? [...tagIds, ...rememberedTagIds] : tagIds,
      priority,
      scheduledAt: scheduledYmd ? combineDateAndTime(scheduledYmd, scheduledTime || null) : null,
      scheduledEndAt: rememberedEnd,
      scheduledHasTime: Boolean(scheduledYmd && scheduledTime),
      dueAt: dueYmd ? combineDateAndTime(dueYmd, dueTime || null) : null,
      dueHasTime: Boolean(dueYmd && dueTime),
      clearDue: clearDueFlag,
      recurrence: rememberedRecurrence,
      isFocused: isFocusedFlag,
      isPinned: defaultPinned,
    };
  }

  function submit(continueAdding: boolean): void {
    if (isComposing || !parsed || store.pendingOutlinePaste || destinationMissing) return;
    if (parentId && !store.getTaskById(parentId)) {
      saveError = '原清单已删除，请重新选择保存位置。';
      return;
    }
    const base = baseAttributes();
    const tokens = parsed;
    const tokenIds = tokens.tagNames.length ? store.ensureTagsByNames(tokens.tagNames) : [];
    const input = {
      ...base,
      title: tokens.title,
      priority: selectedPriority,
      tagIds: tokenIds.length ? [...base.tagIds, ...tokenIds] : base.tagIds,
      scheduledAt: selectedSchedule.start,
      scheduledEndAt: selectedSchedule.end,
      scheduledHasTime: Boolean(selectedSchedule.start && selectedSchedule.start.length >= 16),
      recurrence: tokens.recurrence ?? rememberedRecurrence,
    };
    if (!store.addTask(input, expandParentKey)) {
      saveError = '未能添加待办，请检查标题和保存位置。';
      return;
    }
    saveError = '';
    title = '';
    ignoreAutoDate = false;
    ignoreAutoRecurrence = false;
    lastRawForDateIgnore = '';
    lastRawForRecurIgnore = '';
    overriddenSchedule = null;
    overriddenPriority = null;
    if (lockAttrs) {
      priority = input.priority;
      scheduledYmd = input.scheduledAt?.slice(0, 10) ?? null;
      scheduledTime = input.scheduledAt?.slice(11, 16) ?? '';
      rememberedEnd = input.scheduledEndAt;
      rememberedRecurrence = input.recurrence;
      if (tokenIds.length) {
        rememberedTagIds = [...new Set([...rememberedTagIds, ...tokenIds])].filter((id) => !tagIds.includes(id));
      }
    } else {
      rememberedEnd = null;
      rememberedTagIds = [];
      rememberedRecurrence = null;
      priority = defaultPriority;
      scheduledYmd = defaultScheduledDate;
      scheduledTime = defaultScheduledHm;
      dueYmd = defaultDueDate;
      dueTime = defaultDueHm;
      clearDueFlag = false;
      isFocusedFlag = defaultFocused;
    }
    if (!continueAdding) onDone?.();
    onSubmitted?.();
    inputEl?.focus();
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.defaultPrevented || isComposing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) submit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (onCancel) {
        onCancel();
      } else if (title) {
        title = '';
      } else {
        inputEl?.blur();
      }
    }
  }

  function handlePaste(e: ClipboardEvent): void {
    const raw = e.clipboardData?.getData('text/plain') ?? '';
    if (!raw.includes('\n') && !raw.includes('\r')) return;
    const nodes = parseOutlineText(raw);
    if (!nodes) return;
    e.preventDefault();
    const original = title;
    const start = inputEl?.selectionStart ?? original.length;
    const end = inputEl?.selectionEnd ?? start;
    if (destinationMissing) {
      inputEl?.setRangeText(raw.replace(/[\r\n]+/g, ' '), start, end, 'end');
      title = inputEl?.value ?? original;
      return;
    }
    store.pendingOutlinePaste = {
      rawText: raw,
      nodes,
      baseInput: baseAttributes(),
      onPasteSingle: (singleLine) => {
        const el = inputEl;
        if (!el) return;
        el.setRangeText(singleLine, start, end, 'end');
        title = el.value;
        queueMicrotask(() => el.focus());
      },
      onSplit: () => {
        if (!original.trim() && !hasTitle && onEmptySplit) onEmptySplit();
        else queueMicrotask(() => inputEl?.focus());
      },
    };
  }
</script>

<div
  class="quick-add"
  class:compact
  onfocusin={() => (focused = true)}
  onfocusout={(e) => {
    if (datePickerOpen || prioPickerOpen || store.pendingOutlinePaste || store.confirmDialog) return;
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) {
      focused = false;
      if (compact && !hasTitle && !isComposing) onCancel?.();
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
        autocomplete="off"
        enterkeyhint="send"
        class="bare-input"
        placeholder=""
        aria-label={placeholder}
        onfocus={() => (isFocused = true)}
        onblur={() => { isFocused = false; isComposing = false; }}
        oncompositionstart={() => {
          compositionText = title;
          isComposing = true;
        }}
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

  {#if destinationMissing}
    <span role="alert" class="setting-desc">原保存位置已删除，请重新选择。</span>
  {:else if saveError}
    <span role="alert" class="setting-desc">{saveError}</span>
  {/if}

  {#if rememberedTagIds.length || (rememberedRecurrence && !parsed?.recurrence)}
    <div class="token-preview-strip">
      {#each rememberedTagIds as tagId (tagId)}
        {@const tag = store.state.tags[tagId]}
        {#if tag && tag.deletedAt === null}
          <button class="meta-pill tag-pill parse-pill is-dismissible" type="button"
            aria-label={`移除已记住的标签 ${tag.name}`}
            onclick={() => { rememberedTagIds = rememberedTagIds.filter((id) => id !== tagId); inputEl?.focus(); }}>
            #{tag.name} ×
          </button>
        {/if}
      {/each}
      {#if rememberedRecurrence && !parsed?.recurrence}
        <button type="button" class="meta-pill token-chip parse-pill is-dismissible"
          aria-label={`移除已记住的重复规则 ${formatRecurrenceLabel(rememberedRecurrence)}`}
          onclick={() => { rememberedRecurrence = null; inputEl?.focus(); }}>
          {formatRecurrenceLabel(rememberedRecurrence)} ×
        </button>
      {/if}
    </div>
  {/if}

  {#if parsed && parsed.tokens.length > 0}
    <div class="token-preview-strip" aria-live="polite">
      {#if parsed.scheduledAt && parsed.scheduledAt !== overriddenSchedule}
        {@const schedLabel = `计划 ${scheduledLabel}`}
        {#if hasAutoDateToken}
          <button
            type="button"
            class="meta-pill token-chip parse-pill is-dismissible"
            title="点击取消自动识别，保留原文"
            aria-label={`取消自动识别${schedLabel}，保留原文`}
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
            aria-label={`取消自动识别${recLabel}，保留原文`}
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
      {#if parsed.priority && parsed.priority === selectedPriority}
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
          variant={selectedSchedule.start ? 'tonal' : 'text'}
          size="extra-small"
          aria-label={selectedSchedule.start ? `设置计划时间，当前${scheduledLabel}` : '设置计划时间'}
          aria-haspopup="dialog"
          onclick={() => openDatePicker('scheduled')}
        >
          <Icon slot="icon" name="schedule" size={16} />
          {scheduledLabel}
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
          variant={selectedPriority !== 'inherit' ? 'tonal' : 'text'}
          size="extra-small"
          aria-label={selectedPriority === 'inherit' ? '设置优先级' : `设置优先级，当前${priorityLabel()}`}
          aria-haspopup="dialog"
          aria-expanded={prioPickerOpen}
          onclick={() => (prioPickerOpen = true)}
        >
          <Icon
            slot="icon"
            name={selectedPriority === 'inherit' ? 'flag' : EFFECTIVE_PRIORITY_META[selectedPriority].icon}
            size={16}
          />
          {priorityLabel()}
        </m3e-button>

        <m3e-button
          variant={isFocusedFlag ? 'tonal' : 'text'}
          aria-pressed={isFocusedFlag}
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
          aria-pressed={lockAttrs}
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
          disabled={!hasTitle || isComposing || destinationMissing}
          onpointerdown={(e: PointerEvent) => { if (!isComposing) e.preventDefault(); }}
          onclick={() => submit(false)}
        >
          添加
        </m3e-button>
      </div>
    </div>
  {/if}
</div>

{#if datePickerOpen}
<m3e-dialog
  class="compact-dialog"
  open
  onclosed={closeDatePicker}
  onkeydown={(e: KeyboardEvent) => {
    if (e.key === 'Escape') e.stopPropagation();
  }}
>
  <span slot="header">设置日期与时间</span>
    <div class="dialog-stack" bind:this={datePickerBody}>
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
          max="9999-12-31"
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
  <div slot="actions">
    <m3e-button variant="text" onclick={clearActivePickerDate}>清空日期</m3e-button>
    <m3e-button variant="text" onclick={closeDatePicker}>取消</m3e-button>
    <m3e-button variant="filled" onclick={applyDatePicker}>确定</m3e-button>
  </div>
</m3e-dialog>
{/if}

{#if showBar}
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
  {#if prioPickerOpen}
  <div class="quick-prio-list" role="group" aria-label="优先级选项">
    {#each QUICK_PRIORITY_OPTIONS as opt (opt.value)}
      {#if opt.value === 'none'}
        <m3e-divider></m3e-divider>
      {/if}
      <button
        type="button"
        class="quick-prio-option"
        class:selected={selectedPriority === opt.value}
        data-prio={opt.value}
        aria-pressed={selectedPriority === opt.value}
        onclick={() => selectPriority(opt.value)}
      >
        <span class="quick-prio-badge">
          <Icon name={opt.icon} size={17} />
        </span>
        <span class="quick-prio-copy">
          <span class="quick-prio-title">{opt.label}</span>
          <span class="quick-prio-hint">{opt.hint}</span>
        </span>
        {#if selectedPriority === opt.value}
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
  {/if}
</m3e-bottom-sheet>
{/if}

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
