<script lang="ts">
  import { PRIORITY_ORDER, type DueFilterState } from '@siutracker/core';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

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
  let filter = $derived(store.taskDisplayFilter);
  let count = $derived(store.taskDisplayFilterCount);

  $effect(() => {
    if (!open) return;
    store.closeOpenFilter = () => {
      open = false;
      trigger?.focus();
    };
    return () => { store.closeOpenFilter = null; };
  });

  function toggle<T>(values: readonly T[] | undefined, value: T): T[] {
    return values?.includes(value) ? values.filter((v) => v !== value) : [...(values ?? []), value];
  }

  function clear(): void {
    store.setTaskDisplayFilter({});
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
      onclick={() => (open = !open)}
    >
      <Icon slot="icon" name="filterList" size={18} />
      {count === 0 ? '筛选待办' : `筛选待办 (${count})`}
    </m3e-button>
    {#if open || count > 0}
      <m3e-button variant="text" size="small" disabled={count === 0} onclick={clear}>
        清除筛选
      </m3e-button>
    {/if}
  </div>

  {#if open}
    <div id={panelId} class="filter-panel" role="group" aria-label="筛选条件">
      {#if store.tags.length > 0}
        <div class="display-filter-group">
          <div class="filter-label">标签</div>
          <m3e-filter-chip-set multi aria-label="筛选标签">
            {#each store.tags as tag (tag.id)}
              <m3e-filter-chip
                value={tag.id}
                selected={filter.tagIds?.includes(tag.id) ?? false}
                oninput={() => store.setTaskDisplayFilter({ ...filter, tagIds: toggle(filter.tagIds, tag.id) })}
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
                onclick={() => store.setTaskDisplayFilter({ ...filter, tagMatch: 'any' })}
              >匹配任一</m3e-button-segment>
              <m3e-button-segment
                value="all"
                checked={filter.tagMatch === 'all'}
                onclick={() => store.setTaskDisplayFilter({ ...filter, tagMatch: 'all' })}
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
              oninput={() => store.setTaskDisplayFilter({ ...filter, dueState: option.value })}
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
              oninput={() => store.setTaskDisplayFilter({ ...filter, priorities: toggle(filter.priorities, priority) })}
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
</style>
