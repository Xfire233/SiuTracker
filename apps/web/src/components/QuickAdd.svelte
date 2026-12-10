<script lang="ts">
  import {
    parseOutlineText,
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
    defaultFocused?: boolean;
    expandParentKey?: string;
    compact?: boolean;
    autofocus?: boolean;
    onDone?: () => void;
    onCancel?: () => void;
  }

  let {
    placeholder = '添加待办，回车连续录入…',
    parentId = null,
    status,
    tagIds = [],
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
  let priority = $state<ExplicitPriority>('inherit');
  let dueYmd = $state<string | null>(null);
  let isFocusedFlag = $derived(defaultFocused);
  let inputEl = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (autofocus && inputEl) {
      inputEl.focus();
    }
  });

  const PRIO_CYCLE: readonly ExplicitPriority[] = ['inherit', 'urgent', 'high', 'medium', 'low', 'none'];
  let presets = $derived(getQuickDatePresets(store.todayYmd));
  let showBar = $derived(focused || title.trim().length > 0 || priority !== 'inherit' || dueYmd !== null || isFocusedFlag || lockAttrs);

  function cyclePriority(): void {
    const idx = PRIO_CYCLE.indexOf(priority);
    priority = PRIO_CYCLE[(idx + 1) % PRIO_CYCLE.length] ?? 'inherit';
    inputEl?.focus();
  }

  function cycleQuickDue(): void {
    if (dueYmd === null) dueYmd = presets[0]?.ymd ?? null;
    else if (dueYmd === presets[0]?.ymd) dueYmd = presets[1]?.ymd ?? null;
    else if (dueYmd === presets[1]?.ymd) dueYmd = presets[3]?.ymd ?? null;
    else dueYmd = null;
    inputEl?.focus();
  }

  function priorityLabel(): string {
    if (priority === 'inherit') return '优先级';
    if (priority === 'none') return '显式无';
    return EFFECTIVE_PRIORITY_META[priority].label;
  }

  function submit(): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    store.addTask(
      {
        title: trimmed,
        parentId,
        status,
        tagIds,
        priority,
        dueAt: dueYmd,
        dueHasTime: false,
        isFocused: isFocusedFlag,
      },
      expandParentKey,
    );
    title = '';
    if (!lockAttrs) {
      priority = 'inherit';
      dueYmd = null;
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

  {#if showBar}
    <div class="quick-add-bar">
      <div class="quick-add-meta">
        <m3e-button
          variant={dueYmd ? 'tonal' : 'text'}
          size="extra-small"
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={cycleQuickDue}
        >
          <Icon slot="icon" name="event" size={16} />
          {dueYmd ? formatShortDate(dueYmd, store.todayYmd) : '截止日期'}
        </m3e-button>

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
