<script lang="ts">
  import {
    formatRecurrenceLabel,
    resolveEffectiveRowDisplay,
    stripMarkdownSummary,
    type ProjectedTaskRow,
    type RowDisplayOverride,
  } from '@siutracker/core';
  import { formatDueLabel, formatScheduleLabel } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META, SORT_LABELS } from '../lib/priorityMeta';
  import { store, type DropPosition } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    row: ProjectedTaskRow;
    context: string;
    keyPrefix?: string;
    boardColumnId?: string;
    rowDisplayOverride?: RowDisplayOverride;
    onOpenBoardMove?: (taskId: string, anchor: HTMLElement) => void;
  }

  let {
    row,
    context,
    keyPrefix = '',
    boardColumnId,
    rowDisplayOverride,
    onOpenBoardMove,
  }: Props = $props();

  let draftTitle = $state('');
  let editInput = $state<HTMLInputElement | null>(null);

  let display = $derived(resolveEffectiveRowDisplay(store.rowDisplay, rowDisplayOverride));
  let isEditing = $derived(store.editingRowKey === row.rowKey);
  let isActive = $derived(store.outlineMode && store.activeRowKey === row.rowKey);
  let isDone = $derived(row.task.status === 'done');
  let expandKey = $derived(`${keyPrefix}${row.task.id}`);
  let prioMeta = $derived(EFFECTIVE_PRIORITY_META[row.effectivePriority]);
  let showPrioPill = $derived(row.effectivePriority !== 'none' || row.task.priority === 'none');
  let noteSummary = $derived(row.task.note ? stripMarkdownSummary(row.task.note, 56) : '');
  let recurrenceLabel = $derived(row.task.recurrence ? formatRecurrenceLabel(row.task.recurrence) : '');
  let isDragging = $derived(store.draggingTaskId === row.task.id && store.draggingContext === context);
  let dropPos = $derived(
    store.dropTarget?.rowKey === row.rowKey && store.dropTarget.context === context
      ? store.dropTarget.position
      : null,
  );
  let taskTags = $derived(
    row.task.tagIds
      .map((id) => store.state.tags[id])
      .filter((t): t is NonNullable<typeof t> => Boolean(t && t.deletedAt === null)),
  );

  $effect(() => {
    if (isEditing) {
      draftTitle = row.task.title;
      queueMicrotask(() => {
        editInput?.focus();
        editInput?.select();
      });
    }
  });

  function beginEdit(): void {
    draftTitle = row.task.title;
    store.editingRowKey = row.rowKey;
  }

  function commitEdit(): void {
    if (!isEditing) return;
    const trimmed = draftTitle.trim();
    store.editingRowKey = null;
    if (trimmed && trimmed !== row.task.title) {
      store.patchTask(row.task.id, { title: trimmed }, '重命名');
    }
  }

  function cancelEdit(): void {
    draftTitle = row.task.title;
    store.editingRowKey = null;
  }

  function handleCheckChange(e: Event): void {
    const target = e.currentTarget as HTMLElement & { checked?: boolean };
    const wantDone = Boolean(target.checked);
    if (wantDone !== isDone) {
      store.toggleDone(row.task.id);
      // Recurring tasks advance in place and remain active; snap checkbox back visually.
      if (row.task.recurrence !== null && wantDone) {
        queueMicrotask(() => {
          target.checked = false;
        });
      }
    }
  }

  function handleDragStart(e: DragEvent): void {
    if (isEditing) {
      e.preventDefault();
      return;
    }
    store.draggingTaskId = row.task.id;
    store.draggingContext = context;
    store.draggingBoardColId = boardColumnId ?? null;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.task.id);
      e.dataTransfer.setData('application/x-siutracker-task', row.task.id);
    }
  }

  function handleDragOver(e: DragEvent): void {
    if (boardColumnId) return;
    if (!store.draggingTaskId || store.draggingTaskId === row.task.id) return;
    if (context === 'focus' && store.draggingContext !== 'focus') return;
    if (context === 'focus' && row.depth > 0) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    let position: DropPosition;
    if (context === 'focus') {
      position = ratio < 0.5 ? 'before' : 'after';
    } else if (ratio < 0.25) {
      position = 'before';
    } else if (ratio > 0.75) {
      position = 'after';
    } else {
      position = 'inside';
    }
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    store.dropTarget = { rowKey: row.rowKey, taskId: row.task.id, position, context };
  }

  function handleDrop(e: DragEvent): void {
    if (boardColumnId) return;
    e.preventDefault();
    const draggedId = store.draggingTaskId;
    const target = store.dropTarget;
    store.endDrag();
    if (!draggedId || !target || draggedId === target.taskId) return;

    if (context === 'focus') {
      if (target.position === 'before') {
        store.reorderFocus(draggedId, target.taskId);
      } else {
        const roots = store.focusRows.filter((r) => r.kind === 'task' && r.depth === 0);
        const idx = roots.findIndex((r) => r.kind === 'task' && r.task.id === target.taskId);
        const nextRoot = roots[idx + 1];
        store.reorderFocus(draggedId, nextRoot && nextRoot.kind === 'task' ? nextRoot.task.id : null);
      }
      return;
    }

    if (target.position === 'inside') {
      store.move(draggedId, row.task.id, {}, expandKey);
    } else if (target.position === 'before') {
      store.move(draggedId, row.task.parentId, { beforeId: row.task.id });
    } else {
      store.move(draggedId, row.task.parentId, { afterId: row.task.id });
    }
  }
</script>

<div
  class="task-row"
  class:is-done={isDone}
  class:is-context-done={row.isContextOnlyDone}
  class:is-active={isActive}
  class:tinted={display.priorityTint && !isDone}
  class:is-dragging={isDragging}
  class:drop-before={dropPos === 'before'}
  class:drop-inside={dropPos === 'inside'}
  class:drop-after={dropPos === 'after'}
  data-density={display.density}
  style={`--depth: ${row.depth};`}
  data-row-key={row.rowKey}
  data-task-id={row.task.id}
  data-depth={row.depth}
  data-prio={isDone ? 'none' : row.effectivePriority}
  data-prio-inherited={row.priorityInherited ? 'true' : 'false'}
  draggable={!isEditing}
  ondragstart={handleDragStart}
  ondragover={handleDragOver}
  ondrop={handleDrop}
  ondragend={() => store.endDrag()}
  onclick={() => {
    if (store.outlineMode && !isEditing) store.activeRowKey = row.rowKey;
  }}
  role="presentation"
>
  <span class="expand-slot">
    {#if row.hasChildren}
      <m3e-icon-button
        size="extra-small"
        aria-label={row.isExpanded ? '折叠子项' : '展开子项'}
        aria-expanded={row.isExpanded}
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          store.toggleExpand(expandKey);
        }}
      >
        <Icon name={row.isExpanded ? 'expandMore' : 'chevronRight'} size={18} />
      </m3e-icon-button>
    {/if}
  </span>

  <m3e-checkbox
    class="row-check"
    checked={isDone}
    aria-label={isDone ? `重新打开 ${row.task.title}` : `完成 ${row.task.title}`}
    onchange={handleCheckChange}
    onclick={(e: MouseEvent) => e.stopPropagation()}
  ></m3e-checkbox>

  <div class="row-body">
    {#if display.showBreadcrumb && row.breadcrumb.length > 0}
      <div class="row-breadcrumb">
        {row.breadcrumb.map((b) => b.title).join(' / ')}
      </div>
    {/if}

    <div class="row-title-line">
      {#if isEditing}
        <input
          bind:this={editInput}
          bind:value={draftTitle}
          type="text"
          class="inline-edit-input"
          aria-label="编辑待办标题"
          onblur={commitEdit}
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelEdit();
            }
          }}
        />
      {:else}
        <span
          class="row-title"
          onclick={(e) => {
            e.stopPropagation();
            if (store.outlineMode && store.activeRowKey !== row.rowKey) {
              store.activeRowKey = row.rowKey;
              return;
            }
            beginEdit();
          }}
          role="presentation"
        >
          {row.task.title}
        </span>
      {/if}

      <span class="row-meta-inline">
        {#each display.fieldOrder as field (field)}
          {#if display.visibleFields[field]}
            {#if field === 'pin' && row.task.isPinned && !isDone}
              <span class="meta-pill pin-mark" title="已置顶" aria-label="已置顶">
                <Icon name="keep" size={14} />
              </span>
            {:else if field === 'progress' && row.childTotal > 0}
              <span
                class="meta-pill"
                class:progress-full={row.childDone === row.childTotal}
                title={`子项进度 ${row.childDone}/${row.childTotal}`}
              >
                {row.childDone}/{row.childTotal}
              </span>
            {:else if field === 'priority' && showPrioPill && !isDone}
              <span
                class="meta-pill prio-pill"
                data-prio={row.effectivePriority}
                data-inherited={row.priorityInherited ? 'true' : 'false'}
                title={row.priorityInherited
                  ? `继承优先级：${prioMeta.label}`
                  : row.task.priority === 'none'
                    ? '显式无优先级（已阻断继承）'
                    : `优先级：${prioMeta.label}`}
              >
                <Icon name={prioMeta.icon} size={13} />
                {row.task.priority === 'none' ? '无' : prioMeta.label}
              </span>
            {:else if field === 'scheduled' && row.task.scheduledAt}
              <span class="meta-pill sched-pill" title="计划时间">
                <Icon name="schedule" size={12} />
                {formatScheduleLabel(
                  row.task.scheduledAt,
                  row.task.scheduledEndAt,
                  row.task.scheduledHasTime,
                  store.todayYmd,
                )}
              </span>
            {:else if field === 'due' && row.effectiveDue}
              <span
                class="meta-pill"
                class:due-overdue={row.overdue}
                title={row.effectiveDue.fromSchedule ? '计划 / 截止时间' : '截止时间'}
              >
                <Icon name={row.effectiveDue.fromSchedule ? 'schedule' : 'event'} size={12} />
                {formatDueLabel(row.effectiveDue, store.todayYmd)}
              </span>
            {:else if field === 'recurrence' && recurrenceLabel}
              <span class="meta-pill" title={`重复：${recurrenceLabel}`}>
                <Icon name="repeat" size={12} />
                {recurrenceLabel}
              </span>
            {:else if field === 'tags'}
              {#each taskTags as tag (tag.id)}
                <span class="meta-pill tag-pill" style={tag.color ? `--tag-color: ${tag.color};` : undefined}>
                  <span class="tag-dot"></span>
                  {tag.name}
                </span>
              {/each}
            {/if}
          {/if}
        {/each}

        {#if row.isCarriedFocus && context === 'focus'}
          <span class="meta-pill carried">延续</span>
        {/if}

        {#if row.task.childSortOverride !== null}
          <span class="meta-pill sort-mark" title={`子项排序：${SORT_LABELS[row.task.childSortOverride]}`}>
            <Icon name="sort" size={12} />
            {SORT_LABELS[row.task.childSortOverride]}
          </span>
        {/if}
      </span>
    </div>

    {#if display.visibleFields.note && noteSummary}
      <div
        class="row-note-summary"
        onclick={(e) => {
          e.stopPropagation();
          store.detailTaskId = row.task.id;
        }}
        role="presentation"
      >
        <Icon name="notes" size={13} />
        <span>{noteSummary}</span>
      </div>
    {/if}
  </div>

  <div class="row-actions" onclick={(e) => e.stopPropagation()} role="presentation">
    {#if onOpenBoardMove && row.depth === 0}
      <m3e-icon-button
        size="extra-small"
        aria-label="移至其他列"
        title="移至其他列"
        onclick={(e: MouseEvent) => onOpenBoardMove(row.task.id, e.currentTarget as HTMLElement)}
      >
        <Icon name="driveFileMove" size={17} />
      </m3e-icon-button>
    {/if}

    {#if display.showQuickActions && !boardColumnId}
      <m3e-icon-button
        class="row-action-secondary"
        size="extra-small"
        aria-label="添加子项"
        title="添加子项"
        onclick={() => store.startAddChild(row.task.id, context)}
      >
        <Icon name="subdirectory" size={17} />
      </m3e-icon-button>

      {#if !isDone}
        <m3e-icon-button
          class="row-action-secondary"
          size="extra-small"
          aria-label={row.task.isFocused ? '移出今日焦点' : '加入今日焦点'}
          title={row.task.isFocused ? '移出今日焦点' : '加入今日焦点'}
          onclick={() => store.toggleFocus(row.task.id)}
        >
          <Icon name={row.task.isFocused ? 'wbSunny' : 'wbSunnyOutline'} size={17} />
        </m3e-icon-button>

        <m3e-icon-button
          class="row-action-secondary"
          size="extra-small"
          aria-label="设置优先级"
          title="设置优先级"
          onclick={(e: MouseEvent) => store.openPriorityMenu(row.task.id, e.currentTarget as HTMLElement)}
        >
          <Icon name="flag" size={17} />
        </m3e-icon-button>

        <m3e-icon-button
          class="row-action-secondary"
          size="extra-small"
          aria-label="设置时间与详情"
          title="详情、计划与重复"
          onclick={() => (store.detailTaskId = row.task.id)}
        >
          <Icon name="event" size={17} />
        </m3e-icon-button>
      {/if}
    {/if}

    <m3e-icon-button
      size="extra-small"
      aria-label="更多操作"
      title="更多操作"
      onclick={(e: MouseEvent) => store.openTaskMenu(row.task.id, e.currentTarget as HTMLElement)}
    >
      <Icon name="moreVert" size={17} />
    </m3e-icon-button>
  </div>
</div>
