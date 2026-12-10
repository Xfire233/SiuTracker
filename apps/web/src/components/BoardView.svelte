<script lang="ts">
  import {
    projectBoardColumns,
    type BoardDimension,
    type RowDisplayOverride,
    type SortField,
    type Task,
  } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { BOARD_DIMENSION_LABELS, EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import DeletedTargetView from './DeletedTargetView.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TreeList from './TreeList.svelte';

  interface Props {
    embedded?: boolean;
    tasks?: readonly Task[];
    forcedDimension?: BoardDimension;
    forcedParentId?: string | null;
    sortField?: SortField;
    rowDisplayOverride?: RowDisplayOverride;
    keyPrefix?: string;
  }

  let {
    embedded = false,
    tasks,
    forcedDimension,
    forcedParentId,
    sortField,
    rowDisplayOverride,
    keyPrefix,
  }: Props = $props();

  const DIMENSIONS: readonly BoardDimension[] = ['priority', 'tag', 'due-bucket', 'parent'];

  let dimension = $derived(forcedDimension ?? store.boardDimension);
  let parentId = $derived(forcedDimension === 'parent' ? (forcedParentId ?? null) : store.boardParentId);
  let effectiveSort = $derived(sortField ?? store.viewConfig.defaultSort);

  let dragOverColId = $state<string | null>(null);
  let addingColId = $state<string | null>(null);
  let moveMenuEl = $state<M3eMenuElement | null>(null);
  let moveTarget = $state<{ taskId: string; sourceColumnId: string } | null>(null);

  let parentOptions = $derived(
    Object.values(store.state.tasks)
      .filter((t) => t.deletedAt === null && t.status !== 'inbox')
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  );

  let projection = $derived(
    projectBoardColumns(store.state, {
      dimension,
      tasks,
      selectedTagIds: embedded ? undefined : store.boardTagFilter,
      parentId,
      sortField: effectiveSort,
      expandedIds: store.expandedIds,
      expandedDoneGroupKeys: store.expandedDoneGroupKeys,
      showCompleted: store.viewConfig.showCompleted,
      todayYmd: store.todayYmd,
      nowLocalIso: store.nowLocalIso,
      keyPrefix: keyPrefix ?? `board:${dimension}:`,
    }),
  );

  function toggleTagFilter(tagId: string): void {
    if (store.boardTagFilter.includes(tagId)) {
      store.boardTagFilter = store.boardTagFilter.filter((id) => id !== tagId);
    } else {
      store.boardTagFilter = [...store.boardTagFilter, tagId];
    }
  }

  function handleColumnDragOver(e: DragEvent, colId: string): void {
    if (!store.draggingTaskId || !store.draggingBoardColId) return;
    if (store.draggingBoardColId === colId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dragOverColId = colId;
  }

  function handleColumnDrop(e: DragEvent, colId: string): void {
    e.preventDefault();
    const taskId = store.draggingTaskId;
    const sourceColumnId = store.draggingBoardColId;
    dragOverColId = null;
    store.endDrag();
    if (!taskId || !sourceColumnId || sourceColumnId === colId) return;
    store.dropOnBoard({ dimension, taskId, sourceColumnId, targetColumnId: colId });
  }

  function openMoveMenu(taskId: string, sourceColumnId: string, anchor: HTMLElement): void {
    moveTarget = { taskId, sourceColumnId };
    queueMicrotask(() => void moveMenuEl?.show(anchor));
  }
</script>

{#if !embedded}
  <div class="board-toolbar">
    <m3e-segmented-button aria-label="看板分列维度">
      {#each DIMENSIONS as dim (dim)}
        <m3e-button-segment
          value={dim}
          checked={dimension === dim}
          onclick={() => {
            store.boardDimension = dim;
            addingColId = null;
          }}
        >
          {BOARD_DIMENSION_LABELS[dim]}
        </m3e-button-segment>
      {/each}
    </m3e-segmented-button>

    {#if dimension === 'parent'}
      <select
        class="native-input board-parent-select"
        aria-label="选择父级待办"
        value={parentId ?? ''}
        onchange={(e) => {
          const val = (e.currentTarget as HTMLSelectElement).value;
          store.boardParentId = val || null;
        }}
      >
        <option value="">根层待办作为列</option>
        {#each parentOptions as opt (opt.id)}
          <option value={opt.id}>{opt.title}</option>
        {/each}
      </select>
    {/if}
  </div>

  {#if dimension === 'tag' && store.tags.length > 0}
    <m3e-filter-chip-set multi class="board-tag-filter">
      {#each store.tags as tag (tag.id)}
        <m3e-filter-chip
          value={tag.id}
          selected={store.boardTagFilter.includes(tag.id)}
          onclick={() => toggleTagFilter(tag.id)}
        >
          {tag.name}
        </m3e-filter-chip>
      {/each}
    </m3e-filter-chip-set>
  {/if}
{/if}

{#if projection.missingParent}
  <DeletedTargetView
    label="看板父级待办"
    fallbackKind="task"
    canDetach={!embedded}
    onDetach={() => (store.boardParentId = null)}
  />
{:else if projection.columns.length === 0}
  <div class="empty-state">
    <Icon name="viewKanban" size={32} />
    <p class="empty-title">当前维度没有可显示的列</p>
    <p class="empty-hint">
      {dimension === 'parent' ? '请为所选父项先添加子待办，或改选其他父级。' : '新建待办后将自动落入对应列。'}
    </p>
  </div>
{:else}
  <div class="board-track" role="region" aria-label="动态看板">
    {#each projection.columns as col (col.id)}
      <section
        role="group"
        aria-label={col.title}
        class="board-column"
        class:drop-inside={dragOverColId === col.id}
        data-board-col={col.id}
        ondragover={(e) => handleColumnDragOver(e, col.id)}
        ondragleave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverColId === col.id) {
            dragOverColId = null;
          }
        }}
        ondrop={(e) => handleColumnDrop(e, col.id)}
      >
        <header class="board-col-head">
          <div class="section-heading">
            {#if col.priority}
              <Icon name={EFFECTIVE_PRIORITY_META[col.priority].icon} size={16} />
            {:else if col.accent}
              <span class="tag-dot" style={`--tag-color: ${col.accent};`}></span>
            {/if}
            <span>{col.title}</span>
            <span class="title-count">{col.count}</span>
          </div>
          <m3e-icon-button
            size="extra-small"
            aria-label={`在「${col.title}」列添加待办`}
            onclick={() => (addingColId = addingColId === col.id ? null : col.id)}
          >
            <Icon name="add" size={17} />
          </m3e-icon-button>
        </header>

        {#if addingColId === col.id}
          <QuickAdd
            compact
            autofocus
            parentId={col.createDefaults.parentId ?? null}
            status={col.createDefaults.status}
            tagIds={col.createDefaults.tagIds ?? []}
            defaultPriority={col.createDefaults.priority ?? 'inherit'}
            defaultDueAt={col.createDefaults.dueAt ?? null}
            placeholder={`添加到「${col.title}」…`}
            onCancel={() => (addingColId = null)}
          />
        {/if}

        <div class="board-col-body">
          {#if col.rows.length > 0}
            <TreeList
              rows={col.rows}
              context={`board:${dimension}:${col.id}`}
              keyPrefix={`${keyPrefix ?? `board:${dimension}:`}${col.id}:`}
              boardColumnId={col.id}
              {rowDisplayOverride}
              onOpenBoardMove={(taskId, anchor) => openMoveMenu(taskId, col.id, anchor)}
            />
          {:else if addingColId !== col.id}
            <div class="board-col-empty">空</div>
          {/if}
        </div>
      </section>
    {/each}
  </div>
{/if}

<m3e-menu bind:this={moveMenuEl} position-x="before" position-y="below">
  {#if moveTarget}
    {#each projection.columns as col (col.id)}
      {#if col.id !== moveTarget.sourceColumnId}
        <m3e-menu-item
          onclick={() => {
            if (moveTarget) {
              store.dropOnBoard({
                dimension,
                taskId: moveTarget.taskId,
                sourceColumnId: moveTarget.sourceColumnId,
                targetColumnId: col.id,
              });
            }
            moveMenuEl?.hide();
          }}
        >
          移至「{col.title}」
        </m3e-menu-item>
      {/if}
    {/each}
  {/if}
</m3e-menu>
