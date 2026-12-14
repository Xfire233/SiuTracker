<script lang="ts">
  import type {
    BoardDimension, DateFilterState, DueFilterState, EffectivePriority, ListDensity,
    PageSectionConfig, SectionPresentation, SectionSource, SortField, TaskFilterSpec, TaskStatus,
  } from '@siutracker/core';
  import {
    BOARD_DIMENSION_LABELS, DENSITY_LABELS, EFFECTIVE_PRIORITY_META, SORT_LABELS,
  } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';

  interface Props {
    section: PageSectionConfig;
    parents: readonly { id: string; title: string }[];
    onchange: (next: PageSectionConfig) => void;
  }

  let { section, parents, onchange }: Props = $props();
  let source = $derived(section.source);
  let filter = $derived(section.filter);
  let tags = $derived(store.tags);
  let sourceParent = $derived(source.kind === 'parent' ? source.parentId : null);
  let sourceTag = $derived(source.kind === 'tag' ? source.tagId : null);
  let extraCount = $derived([
    filter.query, filter.statuses?.length, filter.tagIds?.length, filter.focusedOnly, filter.pinnedOnly,
  ].filter(Boolean).length);

  const statuses: Record<TaskStatus, string> = {
    active: '活跃', inbox: '收集箱', done: '已完成', abandoned: '不再做',
  };
  const dueLabels: Record<DueFilterState, string> = {
    any: '不限', 'has-due': '有截止日', 'no-due': '无截止日', overdue: '已逾期',
    today: '今天截止', week: '从今天起 7 天内', 'due-soon': '已逾期或 7 天内',
    'later-or-none': '7 天后或无截止日',
  };
  const priorityOptions: { values: EffectivePriority[]; label: string }[] = [
    { values: [], label: '不限' },
    { values: ['urgent', 'high'], label: '紧急或高' },
    { values: ['medium', 'low', 'none'], label: '中 / 低 / 无' },
    { values: ['urgent'], label: '紧急' },
    { values: ['high'], label: '高' },
    { values: ['medium'], label: '中' },
    { values: ['low'], label: '低' },
    { values: ['none'], label: '无优先级' },
  ];
  let priority = $derived(priorityOptions.find(({ values }) =>
    values.length === (filter.priorities?.length ?? 0) && values.every(p => filter.priorities?.includes(p)),
  ));

  function changeFilter(patch: TaskFilterSpec) {
    onchange({ ...section, filter: { ...filter, ...patch } });
  }

  function changeSource(kind: SectionSource['kind']) {
    if (kind === source.kind) return;
    const next: SectionSource = kind === 'parent' ? { kind, parentId: parents[0]?.id ?? '' }
      : kind === 'tag' ? { kind, tagId: tags[0]?.id ?? '' } : { kind };
    onchange({ ...section, source: next });
  }

  function changeDensity(value: string) {
    const override = { ...section.rowDisplayOverride };
    if (value) override.density = value as ListDensity;
    else delete override.density;
    onchange({ ...section, rowDisplayOverride: Object.keys(override).length ? override : undefined });
  }

  function toggle<T extends string>(items: readonly T[] = [], item: T) {
    if (!items.includes(item)) return [...items, item];
    const rest = items.filter(id => id !== item);
    return rest.length ? rest : undefined;
  }
</script>

<div class="fields">
  <label>
    <span>区块标题</span>
    <input class="native-input" type="text" autocomplete="off" value={section.title}
      oninput={e => onchange({ ...section, title: e.currentTarget.value })} />
  </label>

  <section>
    <h3>来源</h3>
    <label>
      <span>内容来源</span>
      <select class="native-input" value={source.kind}
        onchange={e => changeSource(e.currentTarget.value as SectionSource['kind'])}>
        <option value="all-active">全部待办</option>
        <option value="focus">今日焦点</option>
        <option value="inbox">收集箱</option>
        <option value="tag">指定标签</option>
        <option value="parent">指定清单下的待办</option>
      </select>
    </label>
    {#if sourceParent !== null}
      {@const parent = parents.find(p => p.id === sourceParent)}
      <label>
        <span>选择清单</span>
        <select class="native-input" value={sourceParent}
          onchange={e => onchange({ ...section, source: { ...source, kind: 'parent', parentId: e.currentTarget.value } })}>
          {#if !parent}<option disabled value={sourceParent}>{sourceParent ? '原清单不可用' : '请选择清单'}</option>{/if}
          {#each parents as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
        </select>
      </label>
      {#if parent}
        <p>包含「{parent.title}」下的各层待办，不含清单本身。</p>
      {:else}
        <p class="warning">找不到清单，暂不显示待办。请另选清单或更换来源。</p>
      {/if}
    {:else if sourceTag !== null}
      {@const tag = tags.find(t => t.id === sourceTag)}
      <label>
        <span>选择标签</span>
        <select class="native-input" value={sourceTag}
          onchange={e => onchange({ ...section, source: { ...source, kind: 'tag', tagId: e.currentTarget.value } })}>
          {#if !tag}<option disabled value={sourceTag}>{sourceTag ? '原标签不可用' : '请选择标签'}</option>{/if}
          {#each tags as t (t.id)}<option value={t.id}>#{t.name}</option>{/each}
        </select>
      </label>
      {#if !tag}<p class="warning">找不到标签，暂不显示待办。请另选标签或更换来源。</p>{/if}
    {:else if source.kind === 'all-active'}
      <p>不含收集箱。</p>
    {/if}
  </section>

  <section>
    <h3>筛选</h3>
    <p>待办要同时满足各项条件。优先级按继承后的结果判断。</p>
    <div class="pair">
      <label>
        <span>优先级筛选</span>
        <select class="native-input" value={priority?.values.join(',') ?? 'custom'}
          onchange={e => {
            const value = e.currentTarget.value;
            changeFilter({ priorities: value ? value.split(',') as EffectivePriority[] : undefined });
          }}>
          {#if !priority}
            <option value="custom" disabled>自定义：{filter.priorities?.map(p => EFFECTIVE_PRIORITY_META[p]?.label ?? '其他').join('、')}</option>
          {/if}
          {#each priorityOptions as option (option.label)}
            <option value={option.values.join(',')}>{option.label}</option>
          {/each}
        </select>
      </label>
      <label>
        <span>待办层级</span>
        <select class="native-input" value={filter.leavesOnly ? 'leaves' : 'all'}
          onchange={e => changeFilter({ leavesOnly: e.currentTarget.value === 'leaves' || undefined })}>
          <option value="all">所有层级</option>
          <option value="leaves">只看末级待办</option>
        </select>
      </label>
    </div>
    <p>{filter.leavesOnly ? '只看没有子项、可以完成的待办。折叠或隐藏子项不算没有子项。' : '清单和子项分别判断，符合条件的都能入选。'}</p>
    <div class="pair">
      <label>
        <span>有无日期</span>
        <select class="native-input" value={filter.dateState ?? 'any'}
          onchange={e => changeFilter({ dateState: e.currentTarget.value === 'any' ? undefined : e.currentTarget.value as DateFilterState })}>
          <option value="any">不限</option>
          <option value="has-date">有计划或截止日</option>
          <option value="no-date">两者都没有</option>
        </select>
      </label>
      <label>
        <span>截止筛选</span>
        <select class="native-input" value={filter.dueState ?? 'any'}
          onchange={e => changeFilter({ dueState: e.currentTarget.value === 'any' ? undefined : e.currentTarget.value as DueFilterState })}>
          {#each Object.entries(dueLabels) as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </label>
    </div>
    <p>只设了计划时，默认用计划结束时间（没有则用开始时间）作截止时间，除非手动清除了截止日。</p>
    {#if filter.dateState === 'no-date' && filter.dueState && !['any', 'no-due', 'later-or-none'].includes(filter.dueState)}
      <p class="warning">没有日期的待办无法满足这个截止条件。可把其中一项改为「不限」。</p>
    {/if}

    <details>
      <summary>额外条件{extraCount ? `（已设 ${extraCount} 项）` : ''}</summary>
      <div class="extras">
        <label>
          <span>关键词</span>
          <input class="native-input" type="search" placeholder="标题、备注或标签…" value={filter.query ?? ''}
            oninput={e => changeFilter({ query: e.currentTarget.value || undefined })} />
        </label>
        <fieldset>
          <legend>状态（可多选）</legend>
          <div class="choices">
            {#each Object.keys(statuses) as key (key)}
              {@const status = key as TaskStatus}
              <label class="choice">
                <input type="checkbox" checked={filter.statuses?.includes(status) ?? false}
                  onchange={() => changeFilter({ statuses: toggle(filter.statuses, status) })} />
                {statuses[status]}
              </label>
            {/each}
          </div>
        </fieldset>
        {#if tags.length || filter.tagIds?.length}
          <fieldset>
            <legend>标签（可多选）</legend>
            <div class="choices">
              {#each filter.tagIds ?? [] as id, i (id)}
                {#if !tags.some(t => t.id === id)}
                  <label class="choice warning">
                    <input type="checkbox" checked onchange={() => changeFilter({ tagIds: toggle(filter.tagIds, id) })} />
                    标签 {i + 1} 不可用，取消勾选可移除
                  </label>
                {/if}
              {/each}
              {#each tags as tag (tag.id)}
                <label class="choice">
                  <input type="checkbox" checked={filter.tagIds?.includes(tag.id) ?? false}
                    onchange={() => changeFilter({ tagIds: toggle(filter.tagIds, tag.id) })} />
                  #{tag.name}
                </label>
              {/each}
            </div>
          </fieldset>
          {#if (filter.tagIds?.length ?? 0) > 1}
            <label>
              <span>标签匹配方式</span>
              <select class="native-input" value={filter.tagMatch ?? 'any'}
                onchange={e => changeFilter({ tagMatch: e.currentTarget.value === 'all' ? 'all' : 'any' })}>
                <option value="any">匹配任一标签</option>
                <option value="all">同时有全部标签</option>
              </select>
            </label>
          {/if}
        {/if}
        <div class="choices">
          <label class="choice">
            <input type="checkbox" checked={!!filter.focusedOnly}
              onchange={e => changeFilter({ focusedOnly: e.currentTarget.checked || undefined })} />
            只看今日焦点
          </label>
          <label class="choice">
            <input type="checkbox" checked={!!filter.pinnedOnly}
              onchange={e => changeFilter({ pinnedOnly: e.currentTarget.checked || undefined })} />
            只看置顶
          </label>
        </div>
        <m3e-button variant="text" disabled={!extraCount && !filter.tagMatch}
          onclick={() => changeFilter({ query: undefined, statuses: undefined, tagIds: undefined,
            tagMatch: undefined, focusedOnly: undefined, pinnedOnly: undefined })}>清除额外条件</m3e-button>
      </div>
    </details>
  </section>

  <section>
    <h3>呈现</h3>
    <div class="pair">
      <label>
        <span>展示样式</span>
        <select class="native-input" value={section.presentation}
          onchange={e => onchange({ ...section, presentation: e.currentTarget.value as SectionPresentation })}>
          <option value="list">列表</option>
          <option value="board">看板</option>
          <option value="agenda">日程</option>
        </select>
      </label>
      <label>
        <span>排序</span>
        <select class="native-input" value={section.sort}
          onchange={e => onchange({ ...section, sort: e.currentTarget.value as SortField })}>
          {#each Object.entries(SORT_LABELS) as [value, label] (value)}<option {value}>{label}</option>{/each}
        </select>
      </label>
    </div>
    {#if section.presentation === 'board'}
      <label>
        <span>看板分列</span>
        <select class="native-input" value={section.boardDimension ?? 'priority'}
          onchange={e => onchange({ ...section, boardDimension: e.currentTarget.value as BoardDimension })}>
          {#each Object.entries(BOARD_DIMENSION_LABELS) as [value, label] (value)}<option {value}>{label}</option>{/each}
        </select>
      </label>
      {#if section.boardDimension === 'parent'}
        {@const columnId = section.boardParentId ?? sourceParent}
        {@const column = parents.find(p => p.id === columnId)}
        <label>
          <span>列来源</span>
          <select class="native-input" value={section.boardParentId ?? ''}
            onchange={e => onchange({ ...section, boardParentId: e.currentTarget.value || null })}>
            <option value="">{sourceParent === null ? '按顶层清单分列' : '跟随来源清单'}</option>
            {#if section.boardParentId && !column}<option disabled value={section.boardParentId}>原列来源不可用</option>{/if}
            {#each parents as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
          </select>
        </label>
        {#if columnId !== null && !column}
          <p class="warning">找不到分列用的清单，请重新选择。</p>
        {:else}
          <p>{column ? `「${column.title}」的每个直接子项各占一列` : '每个顶层清单各占一列'}，只显示列下符合条件的待办。</p>
        {/if}
      {:else if section.boardDimension === 'tag'}
        <p>有多个标签的待办会出现在多列。</p>
      {/if}
    {:else if section.presentation === 'agenda'}
      <p class:warning={filter.dateState === 'no-date'}>日程只显示有计划或截止日的待办。{filter.dateState === 'no-date' ? '请调整「有无日期」。' : ''}</p>
    {:else}
      <label>
        <span>列表松紧</span>
        <select class="native-input" value={section.rowDisplayOverride?.density ?? ''}
          onchange={e => changeDensity(e.currentTarget.value)}>
          <option value="">跟随全局</option>
          {#each Object.entries(DENSITY_LABELS) as [value, label] (value)}<option {value}>{label}</option>{/each}
        </select>
      </label>
    {/if}
  </section>
</div>

<style>
  .fields, section, .pair, .extras, label {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: 12px;
  }

  .fields {
    gap: 20px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  section + section {
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding-top: 16px;
  }

  h3, p, fieldset, legend { margin: 0; padding: 0; }
  h3, summary { color: var(--md-sys-color-primary); font-weight: 600; }
  h3 { font-size: 1.0625em; }
  p { color: var(--md-sys-color-on-surface-variant); font-size: .9em; }
  .warning { color: var(--md-sys-color-error); }
  label { gap: 6px; }
  label span, legend { font-size: .9375em; font-weight: 500; }
  .pair { grid-template-columns: repeat(auto-fit, minmax(min(100%, 13em), 1fr)); align-items: end; }
  .native-input, .choice, summary, m3e-button { min-height: 48px; }
  .native-input { font-size: max(1em, 16px); text-overflow: ellipsis; }
  summary { cursor: pointer; box-sizing: border-box; padding-block: 12px; }
  summary:focus-visible, .choice:has(:focus-visible) { outline: 2px solid var(--md-sys-color-primary); }
  .extras { padding-top: 8px; }
  fieldset { min-width: 0; border: 0; }
  .choices { display: flex; flex-wrap: wrap; gap: 0 16px; }
  .choice { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .choice input { flex: none; width: 1.2em; height: 1.2em; margin: 0; accent-color: var(--md-sys-color-primary); }
  m3e-button { justify-self: start; max-width: 100%; }
</style>
