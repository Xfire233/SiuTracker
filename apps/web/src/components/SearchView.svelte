<script lang="ts">
  import {
    PRIORITY_ORDER,
    hasTaskFilter,
    projectFilteredTasks,
    projectPlainRows,
    type DateFilterState,
    type DueFilterState,
    type EffectivePriority,
    type TaskStatus,
  } from '@siutracker/core';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import ListModeSwitch from './ListModeSwitch.svelte';
  import TreeList from './TreeList.svelte';

  const STATUS_OPTIONS: readonly { value: TaskStatus; label: string }[] = [
    { value: 'active', label: '进行中' },
    { value: 'inbox', label: '收集箱' },
    { value: 'done', label: '已完成' },
    { value: 'abandoned', label: '不再做' },
  ];

  const DUE_OPTIONS: readonly { value: DueFilterState; label: string }[] = [
    { value: 'any', label: '不限截止' },
    { value: 'overdue', label: '已逾期' },
    { value: 'today', label: '今天' },
    { value: 'week', label: '未来 7 天' },
    { value: 'due-soon', label: '已逾期或 7 天内' },
    { value: 'later-or-none', label: '7 天后或无截止' },
    { value: 'has-due', label: '有截止' },
    { value: 'no-due', label: '无截止' },
  ];

  const DATE_OPTIONS: readonly { value: DateFilterState; label: string }[] = [
    { value: 'any', label: '不限日期' },
    { value: 'has-date', label: '有日期' },
    { value: 'no-date', label: '无日期' },
  ];

  let result = $derived.by(() => {
    const options = {
      index: store.treeIndex,
      filter: store.searchFilter,
      sortField: store.viewConfig.defaultSort,
      expandedIds: store.expandedIds,
      expandedDoneGroupKeys: store.expandedDoneGroupKeys,
      showCompleted: store.viewConfig.showCompleted,
      todayYmd: store.todayYmd,
      nowLocalIso: store.nowLocalIso,
      keyPrefix: 'search:',
    };
    return store.searchFilter.leavesOnly
      ? projectPlainRows(store.state, { ...options, sortField: store.searchPlainSort })
      : projectFilteredTasks(store.state, options);
  });

  let hasFilter = $derived(hasTaskFilter(store.searchFilter));

  function togglePriority(p: EffectivePriority): void {
    const cur = store.searchFilter.priorities ?? [];
    const next = cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p];
    store.searchFilter = { ...store.searchFilter, priorities: next.length ? next : undefined };
  }

  function toggleStatus(st: TaskStatus): void {
    const cur = store.searchFilter.statuses ?? [];
    const next = cur.includes(st) ? cur.filter((x) => x !== st) : [...cur, st];
    store.searchFilter = { ...store.searchFilter, statuses: next.length ? next : undefined };
  }

  function toggleTag(id: string): void {
    const cur = store.searchFilter.tagIds ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    store.searchFilter = { ...store.searchFilter, tagIds: next.length ? next : undefined };
  }
</script>

<div class="quick-add">
  <div class="quick-add-main">
    <span class="quick-add-plus"><Icon name="search" size={20} /></span>
    <input
      type="search"
      class="bare-input"
      placeholder="搜索标题、备注或标签…"
      aria-label="全局搜索"
      value={store.searchFilter.query ?? ''}
      oninput={(e) => {
        store.searchFilter = { ...store.searchFilter, query: (e.currentTarget as HTMLInputElement).value };
      }}
    />
    {#if hasFilter}
      <m3e-button variant="text" size="extra-small" onclick={() => (store.searchFilter = {})}>
        重置
      </m3e-button>
    {/if}
  </div>
</div>

<div class="filter-panel">
  <div class="filter-row">
    <span class="filter-label">优先级</span>
    <m3e-filter-chip-set multi>
      {#each PRIORITY_ORDER as p (p)}
        <m3e-filter-chip
          value={p}
          selected={store.searchFilter.priorities?.includes(p) ?? false}
          onclick={() => togglePriority(p)}
        >
          {EFFECTIVE_PRIORITY_META[p].label}
        </m3e-filter-chip>
      {/each}
    </m3e-filter-chip-set>
  </div>

  <div class="filter-row">
    <span class="filter-label">状态</span>
    <m3e-filter-chip-set multi>
      {#each STATUS_OPTIONS as opt (opt.value)}
        <m3e-filter-chip
          value={opt.value}
          selected={store.searchFilter.statuses?.includes(opt.value) ?? false}
          onclick={() => toggleStatus(opt.value)}
        >
          {opt.label}
        </m3e-filter-chip>
      {/each}
      <m3e-filter-chip
        value="focused"
        selected={Boolean(store.searchFilter.focusedOnly)}
        onclick={() => (store.searchFilter = { ...store.searchFilter, focusedOnly: !store.searchFilter.focusedOnly })}
      >
        仅焦点
      </m3e-filter-chip>
      <m3e-filter-chip
        value="pinned"
        selected={Boolean(store.searchFilter.pinnedOnly)}
        onclick={() => (store.searchFilter = { ...store.searchFilter, pinnedOnly: !store.searchFilter.pinnedOnly })}
      >
        仅置顶
      </m3e-filter-chip>
    </m3e-filter-chip-set>
  </div>

  <div class="filter-row">
    <span class="filter-label">视图</span>
    <ListModeSwitch
      label="搜索结果视图"
      plain={Boolean(store.searchFilter.leavesOnly)}
      onchange={(leavesOnly) => {
        store.clearSelection();
        store.activeSwipeRowKey = null;
        store.searchFilter = { ...store.searchFilter, leavesOnly };
      }}
    />
    {#if store.searchFilter.leavesOnly}
      <select class="native-input compact-select" aria-label="搜索平铺排序" bind:value={store.searchPlainSort}>
        <option value="manual">清单顺序</option>
        <option value="priority">优先级</option>
        <option value="due">截止日期</option>
      </select>
    {/if}
  </div>

  {#if store.tags.length > 0}
    <div class="filter-row">
      <span class="filter-label">标签</span>
      <m3e-filter-chip-set multi>
        {#each store.tags as tag (tag.id)}
          <m3e-filter-chip
            value={tag.id}
            selected={store.searchFilter.tagIds?.includes(tag.id) ?? false}
            onclick={() => toggleTag(tag.id)}
          >
            {tag.name}
          </m3e-filter-chip>
        {/each}
      </m3e-filter-chip-set>
      {#if (store.searchFilter.tagIds?.length ?? 0) > 1}
        <m3e-button
          variant="text"
          size="extra-small"
          onclick={() =>
            (store.searchFilter = {
              ...store.searchFilter,
              tagMatch: store.searchFilter.tagMatch === 'all' ? 'any' : 'all',
            })}
        >
          {store.searchFilter.tagMatch === 'all' ? '匹配全部' : '匹配任一'}
        </m3e-button>
      {/if}
    </div>
  {/if}

  <div class="filter-row">
    <span class="filter-label">时间</span>
    <select
      class="native-input compact-select"
      aria-label="截止筛选"
      value={store.searchFilter.dueState ?? 'any'}
      onchange={(e) => {
        store.searchFilter = {
          ...store.searchFilter,
          dueState: (e.currentTarget as HTMLSelectElement).value as DueFilterState,
        };
      }}
    >
      {#each DUE_OPTIONS as o (o.value)}
        <option value={o.value}>{o.label}</option>
      {/each}
    </select>
    <select
      class="native-input compact-select"
      aria-label="有无日期筛选"
      value={store.searchFilter.dateState ?? 'any'}
      onchange={(e) => {
        store.searchFilter = {
          ...store.searchFilter,
          dateState: (e.currentTarget as HTMLSelectElement).value as DateFilterState,
        };
      }}
    >
      {#each DATE_OPTIONS as o (o.value)}
        <option value={o.value}>{o.label}</option>
      {/each}
    </select>
    <span class="trash-meta" style="margin-inline-start: auto;" role="status">共 {result.totalMatched} 条</span>
  </div>
</div>

{#if result.rows.length > 0}
  <TreeList rows={result.rows} context="search" keyPrefix="search:" />
{:else}
  <div class="empty-state">
    <Icon name="search" size={32} />
    <p class="empty-title">{hasFilter ? '没有匹配的待办' : '暂无可显示的待办'}</p>
    <p class="empty-hint">
      {hasFilter ? '调整关键词或重置筛选条件。' : '前往待办或收集箱添加第一条待办。'}
      {#if !store.viewConfig.showCompleted && !store.searchFilter.statuses?.length}
        选择「已完成」或「不再做」可查找已隐藏的待办。
      {/if}
    </p>
  </div>
{/if}
