<script lang="ts">
  import {
    parseOutlineText,
    parseQuickCapture,
    type ExplicitPriority,
    type TaskStatus,
  } from '@siutracker/core';
  import { formatShortDate, getQuickDatePresets } from '../lib/dateFormat';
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
    onDone?: () => void;
    onCancel?: () => void;
  }

  let {
    placeholder = '添加待办，支持 @明天 @15:00 !高 #标签…',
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
    onDone,
    onCancel,
  }: Props = $props();

  let title = $state('');
  let focused = $state(false);
  let lockAttrs = $state(false);
  let priority = $derived<ExplicitPriority>(defaultPriority);
  let scheduledYmd = $derived<string | null>(defaultScheduledAt);
  let dueYmd = $derived<string | null>(defaultDueAt);
  let isFocusedFlag = $derived(defaultFocused);
  let inputEl = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (autofocus && inputEl) {
      inputEl.focus();
    }
  });

  const PRIO_CYCLE: readonly ExplicitPriority[] = ['inherit', 'urgent', 'high', 'medium', 'low', 'none'];
  let presets = $derived(getQuickDatePresets(store.todayYmd, store.createDefaults.quickDateDays));
  let parsed = $derived(parseQuickCapture(title, store.todayYmd));
  let showBar = $derived(
    focused ||
      title.trim().length > 0 ||
      priority !== defaultPriority ||
      scheduledYmd !== defaultScheduledAt ||
      dueYmd !== defaultDueAt ||
      isFocusedFlag !== defaultFocused ||
      lockAttrs,
  );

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
      const idx = presets.findIndex((p) => p.ymd === scheduledYmd?.slice(0, 10));
      scheduledYmd = idx === -1 || idx === presets.length - 1 ? null : presets[idx + 1]!.ymd;
    }
    inputEl?.focus();
  }

  function priorityLabel(): string {
    if (priority === 'inherit') return '优先级';
    if (priority === 'none') return '显式无';
    return EFFECTIVE_PRIORITY_META[priority].label;
  }

  function submit(): void {
    const raw = title.trim();
    if (!raw) return;
    const tokenResult = parseQuickCapture(raw, store.todayYmd);
    const parsedTagIds =
      tokenResult.tagNames.length > 0 ? store.ensureTagsByNames(tokenResult.tagNames) : [];
    const mergedTagIds = [...new Set([...tagIds, ...parsedTagIds])];

    const finalScheduledAt = tokenResult.scheduledAt ?? scheduledYmd;
    const finalScheduledHasTime = tokenResult.scheduledAt
      ? tokenResult.scheduledHasTime
      : Boolean(scheduledYmd && scheduledYmd.length >= 16);
    const finalPriority = tokenResult.priority ?? priority;

    store.addTask(
      {
        title: tokenResult.title,
        parentId,
        status,
        tagIds: mergedTagIds,
        priority: finalPriority,
        scheduledAt: finalScheduledAt,
        scheduledHasTime: finalScheduledHasTime,
        dueAt: dueYmd,
        dueHasTime: Boolean(dueYmd && dueYmd.length >= 16),
        isFocused: isFocusedFlag,
      },
      expandParentKey,
    );
    title = '';
    if (!lockAttrs) {
      priority = defaultPriority;
      scheduledYmd = defaultScheduledAt;
      dueYmd = defaultDueAt;
      isFocusedFlag = defaultFocused;
    }
    onDone?.();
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
        scheduledAt: scheduledYmd,
        scheduledHasTime: Boolean(scheduledYmd && scheduledYmd.length >= 16),
        dueAt: dueYmd,
        dueHasTime: false,
        isFocused: isFocusedFlag,
      },
      onPasteSingle: (singleLine) => {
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
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) {
      focused = false;
      if (compact && !title.trim()) onCancel?.();
    }
  }}
>
  <div class="quick-add-main">
    <span class="quick-add-plus"><Icon name="add" size={compact ? 18 : 21} /></span>
    <input
      bind:this={inputEl}
      bind:value={title}
      type="text"
      class="bare-input"
      {placeholder}
      aria-label={placeholder}
      onkeydown={handleKeydown}
      onpaste={handlePaste}
    />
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
        <span class="meta-pill token-chip">
          <Icon name="schedule" size={12} />
          计划 {formatShortDate(parsed.scheduledAt.slice(0, 10), store.todayYmd)}{parsed.scheduledHasTime
            ? ` ${parsed.scheduledAt.slice(11, 16)}`
            : ''}
        </span>
      {/if}
      {#if parsed.priority}
        <span class="meta-pill prio-pill" data-prio={parsed.priority === 'inherit' ? 'none' : parsed.priority}>
          <Icon name={EFFECTIVE_PRIORITY_META[parsed.priority === 'inherit' ? 'none' : parsed.priority].icon} size={12} />
          {parsed.priority === 'none' ? '显式无' : EFFECTIVE_PRIORITY_META[parsed.priority === 'inherit' ? 'none' : parsed.priority].label}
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
          variant={scheduledYmd ? 'tonal' : 'text'}
          size="extra-small"
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={cycleQuickSchedule}
        >
          <Icon slot="icon" name="schedule" size={16} />
          {scheduledYmd ? formatShortDate(scheduledYmd.slice(0, 10), store.todayYmd) : '计划日期'}
        </m3e-button>

        {#if dueYmd}
          <m3e-button
            variant="tonal"
            size="extra-small"
            onpointerdown={(e: PointerEvent) => e.preventDefault()}
            onclick={() => {
              dueYmd = null;
              inputEl?.focus();
            }}
          >
            <Icon slot="icon" name="event" size={16} />
            截止 {formatShortDate(dueYmd.slice(0, 10), store.todayYmd)} ×
          </m3e-button>
        {/if}

        <m3e-button
          variant={priority !== 'inherit' ? 'tonal' : 'text'}
          size="extra-small"
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={cyclePriority}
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
