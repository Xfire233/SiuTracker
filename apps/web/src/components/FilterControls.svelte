<script lang="ts">
  import { PRIORITY_ORDER, type DueFilterState, type SortField, type TaskFilterSpec } from '@siutracker/core';
  import { onDestroy } from 'svelte';
  import { EFFECTIVE_PRIORITY_META, SORT_LABELS, describeTaskFilter } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import ListModeSwitch from './ListModeSwitch.svelte';

  let { sectionKey, label, allowCompleted = true, open = $bindable(false), pageTrigger }: {
    sectionKey?: string;
    label?: string;
    allowCompleted?: boolean;
    open?: boolean;
    pageTrigger?: HTMLElement | null;
  } = $props();
  let plain = $derived(sectionKey ? store.plainFor(sectionKey) : store.plainList);

  const DUE_OPTIONS: readonly { value: DueFilterState; label: string }[] = [
    { value: 'any', label: '不限截止' },
    { value: 'overdue', label: '已逾期' },
    { value: 'today', label: '今天' },
    { value: 'week', label: '未来 7 天' },
    { value: 'no-due', label: '无截止' },
  ];

  let sectionTrigger = $state<HTMLElement | null>(null);
  let trigger = $derived(pageTrigger ?? sectionTrigger);
  const panelId = $props.id();
  let filter = $derived(plain?.filter ?? store.taskDisplayFilter);
  let count = $derived(store.displayFilterCount(filter));

  // The page trigger lives outside the keyed destination; never carry an open panel across lists.
  onDestroy(() => { open = false; });

  function setFilter(next: TaskFilterSpec): void {
    if (sectionKey) store.updatePlainList(sectionKey, { filter: next });
    else store.setTaskDisplayFilter(next);
  }

  $effect(() => {
    if (!open) return;
    const close = (restoreFocus = true) => {
      open = false;
      if (restoreFocus) trigger?.focus();
    };
    store.closeOpenFilter = close;
    return () => {
      if (store.closeOpenFilter === close) store.closeOpenFilter = null;
    };
  });

  function toggle<T>(values: readonly T[] | undefined, value: T): T[] {
    return values?.includes(value) ? values.filter((v) => v !== value) : [...(values ?? []), value];
  }

  function clear(): void {
    setFilter({});
    trigger?.focus();
  }
</script>

<div class="display-filter">
  {#if sectionKey}
    <div class="display-filter-toolbar" role="group" aria-label="区块显示方式">
      <ListModeSwitch
        {label}
        plain={Boolean(plain)}
        onchange={(enabled) => store.updatePlainList(sectionKey, { enabled })}
      />
      {#if plain}
        <div class="display-actions">
          <select
            class="native-input compact-select"
            aria-label="区块平铺排序"
            value={plain.sort}
            onchange={(e) => store.updatePlainList(sectionKey, { sort: e.currentTarget.value as SortField })}
          >
            <option value="manual">清单顺序</option>
            <option value="priority">{SORT_LABELS.priority}</option>
            <option value="due">{SORT_LABELS.due}</option>
          </select>
          <m3e-button
            bind:this={sectionTrigger}
            variant="text"
            size="small"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-label={count ? `筛选，已应用 ${count} 个条件` : '筛选'}
            onclick={() => {
              if (!open) store.closeOpenFilter?.(false);
              open = !open;
            }}
          >
            <span class="filter-label-content">
              筛选
              <span class="disclosure" class:open><Icon name="expandMore" size={16} /></span>
            </span>
          </m3e-button>
        </div>
      {/if}
    </div>
  {/if}

  {#if open}
    <div id={sectionKey ? panelId : 'page-filter-panel'} class="filter-panel" role="group" aria-label="筛选条件">
      {#if sectionKey && plain && allowCompleted}
        <m3e-button
          variant="tonal"
          size="small"
          toggle
          selected={plain.showCompleted}
          oninput={() => store.updatePlainList(sectionKey!, { showCompleted: !plain?.showCompleted })}
        >显示已完成</m3e-button>
      {/if}
      {#if store.tags.length > 0}
        <div class="display-filter-group">
          <div class="filter-label">标签</div>
          <m3e-filter-chip-set multi aria-label="筛选标签">
            {#each store.tags as tag (tag.id)}
              <m3e-filter-chip
                value={tag.id}
                selected={filter.tagIds?.includes(tag.id) ?? false}
                oninput={() => setFilter({ ...filter, tagIds: toggle(filter.tagIds, tag.id) })}
              >
                {tag.name}
              </m3e-filter-chip>
            {/each}
          </m3e-filter-chip-set>
          {#if (filter.tagIds?.length ?? 0) > 1}
            <m3e-segmented-button aria-label="标签匹配方式">
              <m3e-button-segment
                value="any"
                checked={filter.tagMatch !== 'all'}
                onclick={() => setFilter({ ...filter, tagMatch: 'any' })}
              >匹配任一</m3e-button-segment>
              <m3e-button-segment
                value="all"
                checked={filter.tagMatch === 'all'}
                onclick={() => setFilter({ ...filter, tagMatch: 'all' })}
              >匹配全部</m3e-button-segment>
            </m3e-segmented-button>
          {/if}
        </div>
      {/if}

      <div class="display-filter-group">
        <div class="filter-label">截止日期</div>
        <m3e-filter-chip-set aria-label="筛选截止日期">
          {#each DUE_OPTIONS as option (option.value)}
            {@const selected = (filter.dueState ?? 'any') === option.value}
            <m3e-filter-chip
              value={option.value}
              {selected}
              onbeforeinput={(event: Event) => { if (selected) event.preventDefault(); }}
              oninput={() => setFilter({ ...filter, dueState: option.value })}
            >
              {option.label}
            </m3e-filter-chip>
          {/each}
        </m3e-filter-chip-set>
      </div>

      <div class="display-filter-group">
        <div class="filter-label">有效优先级</div>
        <m3e-filter-chip-set multi aria-label="筛选有效优先级">
          {#each PRIORITY_ORDER as priority (priority)}
            <m3e-filter-chip
              value={priority}
              selected={filter.priorities?.includes(priority) ?? false}
              oninput={() => setFilter({ ...filter, priorities: toggle(filter.priorities, priority) })}
            >
              {EFFECTIVE_PRIORITY_META[priority].label}
            </m3e-filter-chip>
          {/each}
        </m3e-filter-chip-set>
      </div>
    </div>
  {/if}

  {#if count && (!sectionKey || plain)}
    {@const summary = describeTaskFilter(filter, store.state.tags)}
    <div class="filter-summary">
      <span class="filter-count">{count}</span>
      <span class="conditions" title={summary}>{summary}</span>
      <m3e-button variant="text" size="small" aria-label="清除筛选" onclick={clear}>清除</m3e-button>
    </div>
  {/if}
</div>

<style>
  .display-filter {
    display: flex;
    flex-direction: column;
    gap: 8px;
    container-type: inline-size;
  }

  .display-filter-toolbar,
  .display-actions,
  m3e-filter-chip-set {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .display-filter-toolbar {
    gap: 4px 8px;
  }

  @container (max-width: 430px) {
    .display-filter-toolbar {
      --mode-padding: 6px;
      justify-content: space-between;
    }

    .display-filter-toolbar .display-actions {
      --m3e-button-leading-space: 4px;
      --m3e-button-trailing-space: 4px;
    }
  }

  .display-actions {
    gap: 4px;
    --m3e-button-container-height: max(48px, 2.5rem);
    --m3e-button-leading-space: 6px;
    --m3e-button-trailing-space: 6px;
  }

  .filter-label-content,
  .disclosure {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .disclosure.open {
    transform: rotate(180deg);
  }

  .filter-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding-inline-start: 8px;
    color: var(--md-sys-color-on-surface-variant);
    font-size: .875rem;
  }

  .conditions {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .filter-summary m3e-button {
    min-height: 48px;
    flex: none;
  }

  .filter-count {
    flex: none;
    min-width: 1.5em;
    padding-inline: 4px;
    border-radius: 100px;
    color: var(--md-sys-color-on-primary-container);
    background: var(--md-sys-color-primary-container);
    font-size: .78rem;
    font-weight: 700;
    line-height: 1.5;
    text-align: center;
  }

  .display-filter-group {
    display: flex;
    min-width: 0;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }

  m3e-filter-chip {
    max-width: 100%;
    min-height: 40px;
  }

  .display-filter-toolbar m3e-button,
  .display-filter-toolbar select {
    min-height: 48px;
    max-width: 100%;
  }
</style>
