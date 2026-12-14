<script lang="ts">
  import { PRIORITY_ORDER, type DueFilterState, type SortField, type TaskFilterSpec } from '@siutracker/core';
  import { EFFECTIVE_PRIORITY_META, SORT_LABELS } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let { sectionKey, allowCompleted = true }: { sectionKey?: string; allowCompleted?: boolean } = $props();
  let listKey = $derived(sectionKey ?? store.plainListKey);
  let plain = $derived(store.plainFor(listKey));

  const DUE_OPTIONS: readonly { value: DueFilterState; label: string }[] = [
    { value: 'any', label: '不限截止' },
    { value: 'overdue', label: '已逾期' },
    { value: 'today', label: '今天' },
    { value: 'week', label: '未来 7 天' },
    { value: 'no-due', label: '无截止' },
  ];

  let open = $state(false);
  let trigger = $state<HTMLElement | null>(null);
  const panelId = $props.id();
  let filter = $derived(plain?.filter ?? store.taskDisplayFilter);
  let count = $derived(store.displayFilterCount(filter));

  function setFilter(next: TaskFilterSpec): void {
    if (sectionKey) store.updatePlainList(sectionKey, { filter: next });
    else store.setTaskDisplayFilter(next);
  }

  $effect(() => {
    if (!open) return;
    const close = () => {
      open = false;
      trigger?.focus();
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
    if (!open) trigger?.focus();
  }
</script>

<div class="display-filter" role="group" aria-label="待办筛选">
  <div class="display-filter-toolbar" role="group" aria-label="当前显示筛选">
    <m3e-button
      bind:this={trigger}
      variant={open || count > 0 ? 'tonal' : 'outlined'}
      size="small"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onclick={() => {
        if (!open) store.closeOpenFilter?.();
        open = !open;
      }}
    >
      <Icon slot="icon" name="filterList" size={18} />
      {plain ? '筛选' : '筛选待办'}{count ? ` (${count})` : ''}
    </m3e-button>
    {#if listKey && !sectionKey}
      <m3e-button
        class="plain-toggle"
        variant="tonal"
        size="small"
        toggle
        selected={Boolean(plain)}
        title={plain ? '退出平铺' : '平铺：只看末级待办'}
        oninput={() => store.updatePlainList(listKey!, { enabled: !plain })}
      >
        <Icon slot="icon" name={plain ? 'check' : 'checklist'} size={18} />
        平铺
      </m3e-button>
    {/if}
    {#if sectionKey && plain}
      <select
        class="native-input compact-select"
        aria-label="区块平铺排序"
        value={plain.sort}
        onchange={(e) => store.updatePlainList(sectionKey!, { sort: e.currentTarget.value as SortField })}
      >
        <option value="manual">清单顺序</option>
        <option value="priority">{SORT_LABELS.priority}</option>
        <option value="due">{SORT_LABELS.due}</option>
      </select>
    {/if}
    {#if count > 0}
      <m3e-button variant="text" size="small" onclick={clear}>清除筛选</m3e-button>
    {/if}
  </div>

  {#if open}
    <div id={panelId} class="filter-panel" role="group" aria-label="筛选条件">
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
</div>

<style>
  .display-filter {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .display-filter-toolbar,
  m3e-filter-chip-set {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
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
    min-height: 44px;
    max-width: 100%;
  }
</style>
