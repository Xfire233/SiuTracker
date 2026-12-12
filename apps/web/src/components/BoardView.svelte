<script lang="ts">
  import { onDestroy } from 'svelte';
  import { M3eSnackbar } from '@m3e/web/snackbar';
  import {
    BOARD_TEMPLATES,
    getEffectiveSort,
    isTaskClosed,
    projectBoardColumns,
    resolveEffectiveRowDisplay,
    stripMarkdownSummary,
    type BoardColumn,
    type BoardDimension,
    type BoardProjection,
    type BoardTemplateId,
    type CreateTaskInput,
    type RowDisplayOverride,
    type SortField,
    type Tag,
    type Task,
  } from '@siutracker/core';
  import { aiController } from '../lib/aiController.svelte';
  import { formatDueLabel, formatScheduleLabel } from '../lib/dateFormat';
  import { asIconName } from '../lib/icons';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import { checkmarkColor } from '../lib/taskIconColor';
  import DeletedTargetView from './DeletedTargetView.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';

  interface Props {
    embedded?: boolean;
    tasks?: readonly Task[];
    projected?: BoardProjection;
    contextDefaults?: Omit<CreateTaskInput, 'title'>;
    forcedDimension?: BoardDimension;
    forcedParentId?: string | null;
    sortField?: SortField;
    rowDisplayOverride?: RowDisplayOverride;
    keyPrefix?: string;
  }

  let {
    embedded = false,
    tasks,
    projected,
    contextDefaults,
    forcedDimension,
    forcedParentId,
    sortField,
    rowDisplayOverride,
    keyPrefix,
  }: Props = $props();

  const GUIDE_STORAGE_KEY = 'siutracker.boardGuideDismissed';
  const DIMENSIONS: readonly { value: BoardDimension; label: string }[] = [
    { value: 'due-bucket', label: '按日期' },
    { value: 'priority', label: '按优先级' },
    { value: 'parent', label: '按子清单' },
    { value: 'tag', label: '按标签' },
  ];

  function readGuideDismissed(): boolean {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(GUIDE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function persistGuideDismissed(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(GUIDE_STORAGE_KEY, '1');
      }
    } catch {
      // Ignore restricted storage.
    }
  }

  let dimension = $derived(forcedDimension ?? store.boardDimension);
  let parentId = $derived(forcedDimension === 'parent' ? (forcedParentId ?? null) : store.boardParentId);
  let effectiveSort = $derived(sortField ?? store.viewConfig.defaultSort);
  let effectiveRowDisplay = $derived(resolveEffectiveRowDisplay(store.rowDisplay, rowDisplayOverride));
  let effectiveKeyPrefix = $derived(keyPrefix ?? `board:${dimension}:`);
  let dragContext = $derived(`${effectiveKeyPrefix}${dimension}`);

  let guideOpen = $state(!readGuideDismissed());
  let hideEmpty = $derived(!embedded && store.boardHideEmpty);
  let activeJumpColId = $state<string | null>(null);

  let dragOverColId = $state<string | null>(null);
  let cardDropTarget = $state<{ taskId: string; colId: string; position: 'before' | 'after' } | null>(null);
  let addingColId = $state<string | null>(null);
  let addingNewCol = $state(false);
  let newColTitle = $state('');
  let newColInputEl = $state<HTMLInputElement | null>(null);
  let trackEl = $state<HTMLDivElement | null>(null);

  let actionCard = $state<{ taskId: string; colId: string; title: string } | null>(null);
  let actionTask = $derived(actionCard ? (store.state.tasks[actionCard.taskId] ?? null) : null);

  let touchDragTaskId = $state<string | null>(null);
  let touchDragFromColId = $state<string | null>(null);
  let touchDragPointerId = $state<number | null>(null);
  let touchDragLabel = $state('');
  let touchDragPos = $state<{ x: number; y: number } | null>(null);

  let parentOptions = $derived(
    store.treeIndex.liveTasks
      .filter(
        (t) =>
          ((t.status !== 'inbox' && Boolean(t.isList || t.nonCompletable)) ||
            (parentId !== null && t.id === parentId)),
      )
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  );

  let projection = $derived(
    projected ?? projectBoardColumns(store.state, {
      index: store.treeIndex,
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
      keyPrefix: effectiveKeyPrefix,
      matchesTask: store.taskDisplayMatches,
    }),
  );
  let actionCardOtherCols = $derived(
    actionCard && actionTask && !isTaskClosed(actionTask.status)
      ? projection.columns.filter((c) => c.id !== actionCard?.colId) : [],
  );

  let nonEmptyColumns = $derived(projection.columns.filter((c) => c.rows.length > 0));
  let allColumnsEmpty = $derived(projection.columns.length > 0 && nonEmptyColumns.length === 0);
  let noMatches = $derived(Boolean(store.taskDisplayMatches) && nonEmptyColumns.length === 0);
  let visibleColumns = $derived(
    !embedded && hideEmpty && !allColumnsEmpty ? nonEmptyColumns : projection.columns,
  );
  let hiddenEmptyCount = $derived(
    !embedded && hideEmpty && !allColumnsEmpty
      ? projection.columns.length - nonEmptyColumns.length
      : 0,
  );

  $effect(() => {
    if (!addingNewCol || !newColInputEl) return;
    const el = newColInputEl;
    queueMicrotask(() => el.focus());
  });

  $effect(() => {
    if (touchDragTaskId === null || typeof window === 'undefined') return;
    const onTouchMove = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => window.removeEventListener('touchmove', onTouchMove);
  });

  onDestroy(() => {
    resetTouchDrag();
    if (store.draggingBoardColId !== null && store.draggingContext === dragContext) {
      store.endDrag();
    }
  });

  function columnAccent(col: BoardColumn, dim: BoardDimension): string {
    if (dim === 'due-bucket') {
      switch (col.id) {
        case 'overdue':
          return '#b85450';
        case 'today':
          return 'var(--md-sys-color-primary)';
        case 'week':
          return '#3d6b99';
        case 'later':
          return '#6d6a85';
        case 'none':
        default:
          return '#8a9693';
      }
    }
    if (dim === 'priority') {
      switch (col.priority) {
        case 'urgent':
          return 'var(--prio-urgent)';
        case 'high':
          return 'var(--prio-high)';
        case 'medium':
          return 'var(--prio-medium)';
        case 'low':
          return 'var(--prio-low)';
        default:
          return '#8a9693';
      }
    }
    if (dim === 'tag') {
      return col.accent ?? 'var(--md-sys-color-on-surface-variant)';
    }
    return store.state.tasks[col.id]?.iconColor ?? 'var(--md-sys-color-on-surface-variant)';
  }

  function selectDimension(dim: BoardDimension): void {
    store.boardDimension = dim;
    addingColId = null;
    addingNewCol = false;
    activeJumpColId = null;
    cardDropTarget = null;
  }

  function toggleTagFilter(tagId: string): void {
    if (store.boardTagFilter.includes(tagId)) {
      store.boardTagFilter = store.boardTagFilter.filter((id) => id !== tagId);
    } else {
      store.boardTagFilter = [...store.boardTagFilter, tagId];
    }
  }

  function dismissGuide(): void {
    guideOpen = false;
    persistGuideDismissed();
  }

  function applyBoardTemplate(templateId: BoardTemplateId): void {
    store.createBoardFromTemplate(templateId);
    persistGuideDismissed();
    guideOpen = false;
    addingColId = null;
    addingNewCol = false;
  }

  function jumpToColumn(colId: string): void {
    activeJumpColId = colId;
    if (!trackEl) return;
    const cols = trackEl.querySelectorAll<HTMLElement>('section.kb-col[data-board-col-id]');
    for (const el of cols) {
      if (el.dataset.boardColId === colId) {
        el.scrollIntoView({
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          inline: 'start', block: 'nearest',
        });
        break;
      }
    }
  }

  function openNewColumnForm(): void {
    addingNewCol = true;
    newColTitle = '';
  }

  function cancelNewColumn(): void {
    addingNewCol = false;
    newColTitle = '';
  }

  function submitNewColumn(): void {
    if (!store.createBoardColumn(newColTitle)) return;
    newColTitle = '';
    addingNewCol = false;
  }

  function getCardTags(task: Task, colId: string, dim: BoardDimension) {
    const visible: Tag[] = [];
    let hidden = 0;
    for (const id of task.tagIds) {
      if (dim === 'tag' && id === colId) continue;
      const tag = store.state.tags[id];
      if (tag?.deletedAt !== null) continue;
      if (visible.length < 3) visible.push(tag);
      else hidden++;
    }
    return { visible, hidden };
  }

  function handleCardCheckChange(e: Event, task: Task): void {
    const target = e.currentTarget as HTMLElement & { checked?: boolean };
    const wantDone = Boolean(target.checked);
    const wasDone = task.status === 'done';
    if (wantDone === wasDone) return;
    store.toggleDone(task.id);
    if (task.recurrence !== null && wantDone) {
      queueMicrotask(() => {
        target.checked = store.state.tasks[task.id]?.status === 'done';
      });
    }
  }

  function commitIntraColumnMove(
    draggedId: string,
    targetTaskId: string,
    position: 'before' | 'after',
  ): void {
    if (draggedId === targetTaskId) return;
    const dragged = store.state.tasks[draggedId];
    const target = store.state.tasks[targetTaskId];
    if (
      !dragged ||
      !target ||
      dragged.deletedAt !== null ||
      target.deletedAt !== null ||
      isTaskClosed(dragged.status) ||
      isTaskClosed(target.status)
    ) {
      return;
    }
    if (dragged.parentId !== target.parentId) {
      M3eSnackbar.open('仅可在同一父级内调序。要更换父级，请跨列移动或在详情中选择清单。', {
        duration: 2800,
      });
      return;
    }
    if (dragged.isPinned !== target.isPinned) {
      M3eSnackbar.open('置顶待办和普通待办分别排序。', { duration: 2600 });
      return;
    }
    const sort = dimension === 'parent' ? getEffectiveSort(target.parentId, store.state.tasks, effectiveSort) : effectiveSort;
    if (!dragged.isPinned && sort !== 'manual') {
      M3eSnackbar.open('请先将卡片排序改为手动排序。', { duration: 2600 });
      return;
    }
    store.move(
      draggedId,
      target.parentId,
      position === 'before' ? { beforeId: targetTaskId } : { afterId: targetTaskId },
    );
  }

  function handleCardDragStart(e: DragEvent, taskId: string, colId: string): void {
    if (touchDragTaskId !== null) {
      e.preventDefault();
      return;
    }
    cardDropTarget = null;
    store.draggingTaskId = taskId;
    store.draggingContext = dragContext;
    store.draggingBoardColId = colId;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', taskId);
    }
  }

  function handleCardDragOver(
    e: DragEvent,
    taskId: string,
    colId: string,
    isClosed: boolean,
  ): void {
    if (
      !store.draggingTaskId ||
      store.draggingContext !== dragContext ||
      store.draggingBoardColId !== colId ||
      store.draggingTaskId === taskId ||
      isClosed
    ) {
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    const position: 'before' | 'after' = ratio < 0.5 ? 'before' : 'after';
    if (
      cardDropTarget?.taskId !== taskId ||
      cardDropTarget.colId !== colId ||
      cardDropTarget.position !== position
    ) {
      cardDropTarget = { taskId, colId, position };
    }
  }

  function handleCardDragLeave(e: DragEvent, taskId: string, colId: string): void {
    if (
      !(e.currentTarget as HTMLElement | null)?.contains(e.relatedTarget as Node | null) &&
      cardDropTarget?.taskId === taskId &&
      cardDropTarget.colId === colId
    ) {
      cardDropTarget = null;
    }
  }

  function handleCardDrop(
    e: DragEvent,
    taskId: string,
    colId: string,
    isClosed: boolean,
  ): void {
    const draggedId = store.draggingTaskId;
    const sourceColId = store.draggingBoardColId;
    if (!draggedId || store.draggingContext !== dragContext || sourceColId !== colId) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    const position: 'before' | 'after' =
      cardDropTarget?.taskId === taskId && cardDropTarget.colId === colId
        ? cardDropTarget.position
        : ratio < 0.5
          ? 'before'
          : 'after';
    dragOverColId = null;
    cardDropTarget = null;
    store.endDrag();
    if (draggedId === taskId || isClosed) return;
    commitIntraColumnMove(draggedId, taskId, position);
  }

  function handleCardDragEnd(): void {
    dragOverColId = null;
    cardDropTarget = null;
    store.endDrag();
  }

  function handleColumnDragOver(e: DragEvent, colId: string): void {
    if (!store.draggingTaskId || !store.draggingBoardColId || store.draggingContext !== dragContext) return;
    if (store.draggingBoardColId === colId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    cardDropTarget = null;
    dragOverColId = colId;
  }

  function handleColumnDragLeave(e: DragEvent, colId: string): void {
    if (!(e.currentTarget as HTMLElement | null)?.contains(e.relatedTarget as Node | null) && dragOverColId === colId) {
      dragOverColId = null;
    }
  }

  function handleColumnDrop(e: DragEvent, colId: string): void {
    if (store.draggingContext !== dragContext) return;
    e.preventDefault();
    const taskId = store.draggingTaskId;
    const sourceColumnId = store.draggingBoardColId;
    dragOverColId = null;
    cardDropTarget = null;
    store.endDrag();
    if (!taskId || !sourceColumnId || sourceColumnId === colId) return;
    store.dropOnBoard({ dimension, taskId, sourceColumnId, targetColumnId: colId });
  }

  function resetTouchDrag(): void {
    touchDragTaskId = null;
    touchDragFromColId = null;
    touchDragPointerId = null;
    touchDragLabel = '';
    touchDragPos = null;
    dragOverColId = null;
    cardDropTarget = null;
  }

  function updateTouchDragTarget(clientX: number, clientY: number): void {
    touchDragPos = { x: clientX, y: clientY };
    if (trackEl) {
      const rect = trackEl.getBoundingClientRect();
      const edge = 48;
      if (clientX < rect.left + edge) {
        trackEl.scrollLeft -= 12;
      } else if (clientX > rect.right - edge) {
        trackEl.scrollLeft += 12;
      }
    }
    const elements = document.elementsFromPoint(clientX, clientY);
    let hitColId: string | null = null;
    for (const el of elements) {
      const colHost = (el as HTMLElement).closest?.('[data-board-col-id]') as HTMLElement | null;
      if (colHost?.dataset.boardColId && trackEl?.contains(colHost)) {
        hitColId = colHost.dataset.boardColId;
        break;
      }
    }
    dragOverColId = hitColId;
    let nextCardTarget: { taskId: string; colId: string; position: 'before' | 'after' } | null = null;
    if (hitColId !== null && hitColId === touchDragFromColId) {
      for (const el of elements) {
        const cardEl = (el as HTMLElement).closest?.('.kb-card[data-task-id]') as HTMLElement | null;
        if (!cardEl || !trackEl?.contains(cardEl)) continue;
        const targetTaskId = cardEl.dataset.taskId;
        const targetColId = cardEl.dataset.boardColId;
        if (!targetTaskId || targetColId !== hitColId || targetTaskId === touchDragTaskId) {
          break;
        }
        const targetTask = store.state.tasks[targetTaskId];
        if (!targetTask || targetTask.deletedAt !== null || isTaskClosed(targetTask.status)) {
          break;
        }
        const rect = cardEl.getBoundingClientRect();
        const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
        nextCardTarget = {
          taskId: targetTaskId,
          colId: hitColId,
          position: ratio < 0.5 ? 'before' : 'after',
        };
        break;
      }
    }
    cardDropTarget = nextCardTarget;
  }

  function handleTouchGripPointerDown(e: PointerEvent, task: Task, colId: string): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    const gripEl = e.currentTarget as HTMLElement;
    try {
      gripEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failures on detached pointers.
    }
    touchDragTaskId = task.id;
    touchDragFromColId = colId;
    touchDragPointerId = e.pointerId;
    touchDragLabel = task.title;
    touchDragPos = { x: e.clientX, y: e.clientY };
    dragOverColId = colId;
    cardDropTarget = null;
    navigator.vibrate?.(12);
  }

  function handleTouchGripPointerMove(e: PointerEvent): void {
    if (touchDragPointerId !== e.pointerId || touchDragTaskId === null) return;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    updateTouchDragTarget(e.clientX, e.clientY);
  }

  function handleTouchGripPointerUp(e: PointerEvent): void {
    if (touchDragPointerId !== e.pointerId) return;
    e.stopPropagation();
    const gripEl = e.currentTarget as HTMLElement;
    try {
      if (gripEl.hasPointerCapture?.(e.pointerId)) {
        gripEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release failures.
    }
    const taskId = touchDragTaskId;
    const fromColId = touchDragFromColId;
    const toColId = dragOverColId;
    const dropCard = cardDropTarget;
    resetTouchDrag();
    if (taskId && fromColId && toColId) {
      if (toColId !== fromColId) {
        store.dropOnBoard({
          dimension,
          taskId,
          sourceColumnId: fromColId,
          targetColumnId: toColId,
        });
      } else if (dropCard && dropCard.colId === fromColId) {
        commitIntraColumnMove(taskId, dropCard.taskId, dropCard.position);
      }
    }
  }

  function handleTouchGripPointerCancel(e: PointerEvent): void {
    if (touchDragPointerId !== e.pointerId) return;
    e.stopPropagation();
    const gripEl = e.currentTarget as HTMLElement;
    try {
      if (gripEl.hasPointerCapture?.(e.pointerId)) {
        gripEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release failures.
    }
    resetTouchDrag();
  }
</script>

{#if !embedded}
  <div class="kb-toolbar">
    <div class="kb-dim-row">
      <div class="kb-dim-tabs" role="tablist" aria-label="看板分列方式">
        {#each DIMENSIONS as dim (dim.value)}
          <button
            type="button"
            role="tab"
            aria-selected={dimension === dim.value}
            class="kb-dim-tab"
            class:is-active={dimension === dim.value}
            onclick={() => selectDimension(dim.value)}
          >
            {dim.label}
          </button>
        {/each}
      </div>
    </div>

    <div class="kb-util-row">
      {#if dimension === 'parent'}
        <select
          class="native-input kb-parent-select"
          aria-label="选择父清单"
          value={parentId ?? ''}
          onchange={(e) => {
            const val = (e.currentTarget as HTMLSelectElement).value;
            store.boardParentId = val || null;
            addingColId = null;
            addingNewCol = false;
          }}
        >
          <option value="">全部顶层清单</option>
          {#each parentOptions as opt (opt.id)}
            <option value={opt.id}>{opt.title}</option>
          {/each}
        </select>
      {/if}

      <select
        class="native-input kb-sort-select"
        aria-label="卡片排序"
        value={store.viewConfig.defaultSort}
        onchange={(e) => {
          const next = (e.currentTarget as HTMLSelectElement).value as SortField;
          store.patchViewConfig({ defaultSort: next });
        }}
      >
        <option value="manual">手动排序</option>
        <option value="due">按截止日期</option>
        <option value="priority">按优先级</option>
      </select>

      <button
        type="button"
        class="kb-util-chip"
        class:is-active={hideEmpty}
        aria-pressed={hideEmpty}
        onclick={() => store.setBoardHideEmpty(!store.boardHideEmpty)}
      >
        <Icon name={hideEmpty && !allColumnsEmpty ? 'visibilityOff' : 'visibility'} size={15} />
        <span>
          {hideEmpty && hiddenEmptyCount > 0 ? `隐藏空列 (${hiddenEmptyCount})` : '隐藏空列'}
        </span>
      </button>

      <button
        type="button"
        class="kb-util-chip"
        class:is-active={guideOpen}
        aria-pressed={guideOpen}
        onclick={() => (guideOpen = !guideOpen)}
      >
        <Icon name="info" size={15} />
        <span>模板与引导</span>
      </button>

      {#if aiController.enabled}
        <button
          type="button"
          class="kb-util-chip kb-ai-chip"
          onclick={() => aiController.openDialog('board-design')}
        >
          <Icon name="autoAwesome" size={15} />
          <span>AI 设计</span>
        </button>
      {/if}
    </div>

    {#if store.tags.length > 0 && dimension === 'tag'}
      <div class="kb-tag-strip" role="group" aria-label="选择标签列">
        {#each store.tags as tag (tag.id)}
          {@const active = store.boardTagFilter.includes(tag.id)}
          <button
            type="button"
            class="kb-tag-pill"
            class:is-active={active}
            aria-pressed={active}
            style={tag.color ? `--tag-color: ${tag.color};` : undefined}
            onclick={() => toggleTagFilter(tag.id)}
          >
            <span class="tag-dot"></span>
            <span>{tag.name}</span>
          </button>
        {/each}
        {#if store.boardTagFilter.length > 0}
          <button
            type="button"
            class="kb-tag-clear"
            onclick={() => (store.boardTagFilter = [])}
          >
            <Icon name="close" size={13} />
            <span>重置标签列</span>
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

{#if projection.missingParent}
  <DeletedTargetView
    label="看板所属清单"
    fallbackKind="task"
    canDetach={!embedded}
    onDetach={() => (store.boardParentId = null)}
  />
{:else}
  {#if !embedded && !noMatches && (guideOpen || projection.columns.length === 0)}
    <section class="kb-guide" aria-label="看板引导与模板">
      <div class="kb-guide-head">
        <div class="kb-guide-title-wrap">
          <Icon name="viewKanban" size={18} />
          <h2 class="kb-guide-title">快速用好看板</h2>
        </div>
        {#if guideOpen}
          <button type="button" class="kb-guide-dismiss" onclick={dismissGuide}>
            知道了
          </button>
        {/if}
      </div>
      <p class="kb-guide-copy">
        看板按上方方式自动分列；切到「按子清单」后，可以点末尾「新建列」搭自己的流程阶段。
      </p>
      <div class="kb-template-grid">
        {#each BOARD_TEMPLATES as tpl (tpl.id)}
          <button
            type="button"
            class="kb-template-card"
            onclick={() => applyBoardTemplate(tpl.id)}
          >
            <div class="kb-template-head">
              <span class="kb-template-icon">
                <Icon name={asIconName(tpl.icon, 'viewKanban')} size={17} />
              </span>
              <span class="kb-template-title">{tpl.title}</span>
            </div>
            <p class="kb-template-desc">{tpl.description}</p>
            <div class="kb-template-steps">
              {#each tpl.columns as step (step)}
                <span class="kb-template-step">{step}</span>
              {/each}
            </div>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  {#if !embedded && !noMatches && visibleColumns.length >= 2}
    <nav class="kb-jumper" aria-label="快速跳转到列">
      {#each visibleColumns as col (col.id)}
        {@const accent = columnAccent(col, dimension)}
        <button
          type="button"
          class="kb-jump-pill"
          class:is-active={activeJumpColId === col.id}
          onclick={() => jumpToColumn(col.id)}
        >
          <span class="kb-jump-dot" style={`background: ${accent};`}></span>
          <span class="kb-jump-title">{col.title}</span>
          <span class="kb-jump-count">{col.count}</span>
        </button>
      {/each}
    </nav>
  {/if}

  {#if noMatches}
    <div class="setting-row">
      <span class="trash-meta" role="status">当前看板没有符合筛选条件的待办。</span>
      <m3e-button variant="text" size="extra-small" onclick={() => store.setTaskDisplayFilter({})}>清除筛选</m3e-button>
    </div>
  {:else if visibleColumns.length === 0 && (embedded || (dimension !== 'parent' && dimension !== 'tag'))}
    <div class="empty-state">
      <Icon name="viewKanban" size={32} />
      <p class="empty-title">当前维度没有可显示的列</p>
      <p class="empty-hint">
        {dimension === 'parent' ? '请先在这个清单里加几条子项，或换选其他清单。' : '新建待办后将自动落入对应列。'}
      </p>
    </div>
  {:else}
    <div bind:this={trackEl} class="kb-track" role="region" aria-label="看板列表">
      {#each visibleColumns as col (col.id)}
        {@const accent = columnAccent(col, dimension)}
        <section
          role="group"
          aria-label={col.title}
          class="kb-col"
          class:drop-inside={dragOverColId === col.id &&
            dragOverColId !== (touchDragFromColId ?? store.draggingBoardColId)}
          data-board-col-id={col.id}
          style={`--col-accent: ${accent};`}
          ondragover={(e) => handleColumnDragOver(e, col.id)}
          ondragleave={(e) => handleColumnDragLeave(e, col.id)}
          ondrop={(e) => handleColumnDrop(e, col.id)}
        >
          <header class="kb-col-head">
            {#if dimension === 'priority' && col.priority}
              <span class="kb-col-icon" style={`color: ${accent};`}>
                <Icon name={EFFECTIVE_PRIORITY_META[col.priority].icon} size={16} />
              </span>
            {:else if dimension === 'parent'}
              <span class="kb-col-icon" style={`color: ${accent};`}>
                <Icon name="folder" size={16} />
              </span>
            {:else}
              <span class="kb-col-dot" style={`background: ${accent};`}></span>
            {/if}
            <h3 class="kb-col-title">{col.title}</h3>
            <span class="kb-col-count">{col.count}</span>
            <m3e-icon-button
              size="extra-small"
              aria-label={`在「${col.title}」添加任务`}
              onclick={() => (addingColId = addingColId === col.id ? null : col.id)}
            >
              <Icon name="add" size={17} />
            </m3e-icon-button>
          </header>

          <div class="kb-col-body" class:long-list={col.rows.length > 50}>
            {#if col.rows.length === 0}
              <div class="kb-empty-slot">{store.taskDisplayMatches ? '没有符合筛选条件的待办' : '暂无待办'}</div>
            {:else}
              {#each col.rows as row (row.rowKey)}
                {#if row.kind === 'done-toggle'}
                  <button
                    type="button"
                    class="kb-done-toggle"
                    aria-expanded={row.isExpanded}
                    onclick={() => store.toggleDoneGroup(row.parentKey)}
                  >
                    <Icon name={row.isExpanded ? 'expandMore' : 'chevronRight'} size={15} />
                    <span>已完成 {row.count}</span>
                  </button>
                {:else}
                  {@const isDone = row.task.status === 'done'}
                  {@const isAbandoned = row.task.status === 'abandoned'}
                  {@const isClosed = isDone || isAbandoned}
                  {@const isNonCompletable = Boolean(row.task.nonCompletable)}
                  {@const noteSummary =
                    effectiveRowDisplay.visibleFields.note && row.task.note.trim().length > 0
                      ? stripMarkdownSummary(row.task.note, 72)
                      : ''}
                  {@const showDue = effectiveRowDisplay.visibleFields.due && row.effectiveDue !== null}
                  {@const showScheduled =
                    effectiveRowDisplay.visibleFields.scheduled && row.task.scheduledAt !== null &&
                    (!showDue || !row.effectiveDue?.fromSchedule)}
                  {@const showPriority =
                    effectiveRowDisplay.visibleFields.priority && !isClosed && row.effectivePriority !== 'none' &&
                    (dimension !== 'priority' || row.effectivePriority !== col.priority)}
                  {@const cardTags = effectiveRowDisplay.visibleFields.tags && row.task.tagIds.length
                    ? getCardTags(row.task, col.id, dimension) : null}
                  {@const showPin = effectiveRowDisplay.visibleFields.pin && row.task.isPinned && !isClosed}
                  {@const showFocus = row.task.isFocused && !isClosed}
                  {@const showBreadcrumb = effectiveRowDisplay.showBreadcrumb && row.breadcrumb.length > 0}
                  {@const hasMeta =
                    showDue ||
                    showScheduled ||
                    showPriority ||
                    isAbandoned ||
                    row.hasChildren ||
                    cardTags?.visible.length ||
                    showPin ||
                    showFocus ||
                    showBreadcrumb}
                  <article
                    class="kb-card"
                    class:is-done={isDone}
                    class:is-abandoned={isAbandoned}
                    class:is-subcard={row.depth > 0}
                    class:is-touch-dragging={touchDragTaskId === row.task.id &&
                      touchDragFromColId === col.id}
                    class:drop-before={cardDropTarget?.taskId === row.task.id &&
                      cardDropTarget.colId === col.id &&
                      cardDropTarget.position === 'before'}
                    class:drop-after={cardDropTarget?.taskId === row.task.id &&
                      cardDropTarget.colId === col.id &&
                      cardDropTarget.position === 'after'}
                    data-task-id={row.task.id}
                    data-board-col-id={col.id}
                    data-prio={isClosed ? 'none' : row.effectivePriority}
                    style:--task-icon-color={row.task.iconColor ?? undefined}
                    style={row.depth > 0
                      ? `--card-indent: ${Math.min(row.depth, 3)};`
                      : undefined}
                    draggable={!isClosed}
                    ondragstart={(e) => handleCardDragStart(e, row.task.id, col.id)}
                    ondragover={(e) => handleCardDragOver(e, row.task.id, col.id, isClosed)}
                    ondragleave={(e) => handleCardDragLeave(e, row.task.id, col.id)}
                    ondrop={(e) => handleCardDrop(e, row.task.id, col.id, isClosed)}
                    ondragend={handleCardDragEnd}
                  >
                    <div class="kb-card-top">
                      {#if isNonCompletable || isAbandoned}
                        <span class="kb-card-list-icon" aria-label={isAbandoned ? '不再做' : '持久清单'}>
                          <Icon name={isAbandoned ? 'stopCircle' : 'folder'} size={16} />
                        </span>
                      {:else}
                        <m3e-checkbox
                          class="kb-card-check"
                          style:--m3e-checkbox-selected-icon-color={isDone && row.task.iconColor ? checkmarkColor(row.task.iconColor) : undefined}
                          checked={isDone}
                          aria-label={isDone ? `重新打开 ${row.task.title}` : `完成 ${row.task.title}`}
                          onclick={(e: MouseEvent) => e.stopPropagation()}
                          onchange={(e: Event) => handleCardCheckChange(e, row.task)}
                        ></m3e-checkbox>
                      {/if}

                      <button
                        type="button"
                        class="kb-card-title"
                        onclick={() => (store.detailTaskId = row.task.id)}
                      >
                        {row.task.title}
                      </button>

                      <div class="kb-card-actions">
                        {#if !isClosed}
                          <button
                            type="button"
                            class="kb-drag-grip"
                            aria-label="拖动排序或移到其他列"
                            title="拖动排序或移到其他列"
                            onclick={(e) => e.stopPropagation()}
                            onpointerdown={(e) => handleTouchGripPointerDown(e, row.task, col.id)}
                            onpointermove={handleTouchGripPointerMove}
                            onpointerup={handleTouchGripPointerUp}
                            onpointercancel={handleTouchGripPointerCancel}
                          >
                            <Icon name="dragIndicator" size={16} />
                          </button>
                        {/if}
                        <m3e-icon-button
                          size="extra-small"
                          aria-label="更多操作"
                          onclick={(e: MouseEvent) => {
                            e.stopPropagation();
                            actionCard = { taskId: row.task.id, colId: col.id, title: row.task.title };
                          }}
                        >
                          <Icon name="moreVert" size={16} />
                        </m3e-icon-button>
                      </div>
                    </div>

                    {#if noteSummary}
                      <p
                        class="kb-card-note"
                        role="presentation"
                        onclick={() => (store.detailTaskId = row.task.id)}
                      >
                        {noteSummary}
                      </p>
                    {/if}

                    {#if hasMeta}
                      <div class="kb-card-meta">
                        {#if isAbandoned}
                          <span class="meta-pill abandoned-pill" title="已不再做">
                            <Icon name="stopCircle" size={12} />
                            <span>不再做</span>
                          </span>
                        {/if}

                        {#if showDue && row.effectiveDue}
                          <span
                            class="meta-pill"
                            class:due-overdue={row.overdue && !isClosed}
                            title={row.effectiveDue.fromSchedule ? '计划 / 截止时间' : '截止时间'}
                          >
                            <Icon
                              name={row.effectiveDue.fromSchedule ? 'schedule' : 'event'}
                              size={12}
                            />
                            <span>{formatDueLabel(row.effectiveDue, store.todayYmd)}</span>
                          </span>
                        {/if}

                        {#if showScheduled && row.task.scheduledAt}
                          <span class="meta-pill sched-pill" title="计划时间">
                            <Icon name="schedule" size={12} />
                            <span>
                              {formatScheduleLabel(
                                row.task.scheduledAt,
                                row.task.scheduledEndAt,
                                row.task.scheduledHasTime,
                                store.todayYmd,
                              )}
                            </span>
                          </span>
                        {/if}

                        {#if showPriority}
                          <span
                            class="meta-pill prio-pill"
                            data-prio={row.effectivePriority}
                            data-inherited={row.priorityInherited ? 'true' : 'false'}
                            title={`优先级：${EFFECTIVE_PRIORITY_META[row.effectivePriority].label}`}
                          >
                            <Icon
                              name={EFFECTIVE_PRIORITY_META[row.effectivePriority].icon}
                              size={12}
                            />
                            <span>{EFFECTIVE_PRIORITY_META[row.effectivePriority].label}</span>
                          </span>
                        {/if}

                        {#if row.hasChildren}
                          <button
                            type="button"
                            class="meta-pill kb-sub-toggle"
                            class:progress-full={row.childTotal > 0 && row.childDone === row.childTotal}
                            aria-label={row.isExpanded ? '收起子任务' : '展开子任务'}
                            aria-expanded={row.isExpanded}
                            onclick={(e) => {
                              e.stopPropagation();
                              store.toggleExpand(row.rowKey);
                            }}
                          >
                            <Icon name={row.isExpanded ? 'expandMore' : 'chevronRight'} size={13} />
                            {#if effectiveRowDisplay.visibleFields.progress}
                              <span>{row.childDone}/{row.childTotal}</span>
                            {/if}
                          </button>
                        {/if}

                        {#each cardTags?.visible ?? [] as tag (tag.id)}
                          <span
                            class="meta-pill tag-pill"
                            style={tag.color ? `--tag-color: ${tag.color};` : undefined}
                          >
                            <span class="tag-dot"></span>
                            <span>{tag.name}</span>
                          </span>
                        {/each}

                        {#if cardTags?.hidden}
                          <span class="meta-pill kb-tag-more">+{cardTags.hidden}</span>
                        {/if}

                        {#if showPin}
                          <span class="meta-pill pin-mark" title="已置顶" aria-label="已置顶">
                            <Icon name="keep" size={12} />
                          </span>
                        {/if}

                        {#if showFocus}
                          <span
                            class="meta-pill kb-focus-mark"
                            title="今日焦点"
                            aria-label="今日焦点"
                          >
                            <Icon name="star" size={12} />
                          </span>
                        {/if}

                        {#if showBreadcrumb}
                          {@const parent = row.breadcrumb[row.breadcrumb.length - 1]!}
                          {@const path = row.breadcrumb.map((b) => b.title).join(' / ')}
                          <span
                            class="meta-pill kb-crumb-pill"
                            title={path}
                          >
                            <span class="kb-crumb-icon" style:color={store.state.tasks[parent.id]?.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}>
                              <Icon name="folder" size={11} />
                            </span>
                            <span class="kb-crumb-text">
                              {path}
                            </span>
                          </span>
                        {/if}
                      </div>
                    {/if}
                  </article>
                {/if}
              {/each}
            {/if}
          </div>

          <footer class="kb-col-foot">
            {#if addingColId === col.id}
              {@const defaults = col.createDefaults}
              <QuickAdd
                compact
                autofocus
                parentId={defaults.parentId ?? contextDefaults?.parentId ?? null}
                status={contextDefaults?.status ?? defaults.status ?? 'active'}
                tagIds={contextDefaults?.tagIds ? [...new Set([...contextDefaults.tagIds, ...(defaults.tagIds ?? [])])] : defaults.tagIds ?? []}
                defaultPriority={defaults.priority ?? contextDefaults?.priority ?? 'inherit'}
                defaultDueAt={defaults.dueAt ?? contextDefaults?.dueAt ?? null}
                defaultFocused={Boolean(contextDefaults?.isFocused ?? defaults.isFocused)}
                defaultPinned={Boolean(contextDefaults?.isPinned)}
                expandParentKey={defaults.parentId ?? contextDefaults?.parentId ?? undefined}
                placeholder={`添加到「${col.title}」，回车继续…`}
                onCancel={() => (addingColId = null)}
              />
            {:else}
              <button
                type="button"
                class="kb-col-add-btn"
                onclick={() => (addingColId = col.id)}
              >
                <Icon name="add" size={16} />
                <span>添加任务</span>
              </button>
            {/if}
          </footer>
        </section>
      {/each}

      {#if !embedded && (dimension === 'parent' || dimension === 'tag')}
        <div class="kb-add-col">
          {#if addingNewCol}
            <div class="kb-add-col-form">
              <input
                bind:this={newColInputEl}
                type="text"
                class="native-input kb-add-col-input"
                bind:value={newColTitle}
                placeholder={dimension === 'parent' ? '输入新阶段名称…' : '输入新标签名称…'}
                aria-label={dimension === 'parent' ? '新建子清单列' : '新建标签列'}
                onkeydown={(e) => {
                  if (e.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitNewColumn();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    cancelNewColumn();
                  }
                }}
              />
              <div class="kb-add-col-actions">
                <button type="button" class="kb-add-col-submit" onclick={submitNewColumn}>
                  添加
                </button>
                <button type="button" class="kb-add-col-cancel" onclick={cancelNewColumn}>
                  取消
                </button>
              </div>
            </div>
          {:else}
            <button type="button" class="kb-add-col-btn" onclick={openNewColumnForm}>
              <Icon name="add" size={18} />
              <span>{dimension === 'parent' ? '新建子清单列' : '新建标签列'}</span>
            </button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
{/if}

{#if touchDragTaskId && touchDragPos}
  <div
    class="kb-drag-ghost"
    style={`left: ${touchDragPos.x}px; top: ${touchDragPos.y}px;`}
    aria-hidden="true"
  >
    <Icon name="dragIndicator" size={15} />
    <span>{touchDragLabel}</span>
  </div>
{/if}

<m3e-dialog
  class="kb-move-dialog"
  open={actionCard !== null && actionTask !== null}
  onclosed={() => (actionCard = null)}
>
  <span slot="header">{actionCard?.title ?? '操作'}</span>
  {#if actionCard && actionTask}
    <div class="dialog-stack">
      {#if actionCardOtherCols.length > 0}
        <div class="kb-move-section">
          <span class="kb-move-label">移到其他列</span>
          <div class="kb-move-list">
            {#each actionCardOtherCols as target (target.id)}
              <button
                type="button"
                class="kb-move-item"
                onclick={() => {
                  const current = actionCard;
                  actionCard = null;
                  if (current) {
                    store.dropOnBoard({
                      dimension,
                      taskId: current.taskId,
                      sourceColumnId: current.colId,
                      targetColumnId: target.id,
                    });
                  }
                }}
              >
                <span
                  class="kb-move-dot"
                  style={`background: ${columnAccent(target, dimension)};`}
                ></span>
                <span class="kb-move-title">{target.title}</span>
                <span class="kb-move-count">{target.count}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <div class="kb-move-section">
        <span class="kb-move-label">快捷操作</span>
        <div class="kb-move-actions">
          <button
            type="button"
            class="kb-move-action"
            onclick={() => {
              const id = actionCard?.taskId;
              actionCard = null;
              if (id) store.detailTaskId = id;
            }}
          >
            <Icon name="openInFull" size={16} />
            <span>打开详情</span>
          </button>

          <button
            type="button"
            class="kb-move-action"
            onclick={() => {
              const id = actionCard?.taskId;
              actionCard = null;
              if (id) store.togglePin(id);
            }}
          >
            <Icon name={actionTask.isPinned ? 'keepOutline' : 'keep'} size={16} />
            <span>{actionTask.isPinned ? '取消置顶' : '置顶'}</span>
          </button>

          {#if !actionTask.nonCompletable}
            <button
              type="button"
              class="kb-move-action"
              onclick={() => {
                const id = actionCard?.taskId;
                actionCard = null;
                if (id) store.toggleFocus(id);
              }}
            >
              <Icon name={actionTask.isFocused ? 'starOutline' : 'star'} size={16} />
              <span>{actionTask.isFocused ? '取消焦点' : '今日焦点'}</span>
            </button>
          {/if}

          {#if !actionTask.nonCompletable}
            <button
              type="button"
              class="kb-move-action"
              onclick={() => {
                const id = actionTask.id;
                const nextAbandoned = actionTask.status !== 'abandoned';
                actionCard = null;
                store.setAbandoned(id, nextAbandoned);
              }}
            >
              <Icon name={actionTask.status === 'abandoned' ? 'restartAlt' : 'stopCircle'} size={16} />
              <span>{actionTask.status === 'abandoned' ? '恢复待办' : '标为不再做'}</span>
            </button>
          {/if}

          <button
            type="button"
            class="kb-move-action"
            onclick={() => {
              const id = actionTask.id;
              actionCard = null;
              store.saveTemplateTaskId = id;
            }}
          >
            <Icon name="layers" size={16} />
            <span>存为模板</span>
          </button>

          <button
            type="button"
            class="kb-move-action is-danger"
            onclick={() => {
              const id = actionCard?.taskId;
              actionCard = null;
              if (id) store.softDelete(id);
            }}
          >
            <Icon name="delete" size={16} />
            <span>移入回收站</span>
          </button>
        </div>
      </div>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (actionCard = null)}>关闭</m3e-button>
  </div>
</m3e-dialog>

<style>
  .long-list > .kb-card:not(.drop-before, .drop-after, .is-touch-dragging) {
    content-visibility: auto;
    contain-intrinsic-block-size: auto 76px;
    flex-shrink: 0;
  }

  .kb-card-check {
    --_status-color: var(--task-icon-color, var(--md-sys-color-on-surface-variant));
    --m3e-checkbox-unselected-outline-color: var(--_status-color);
    --m3e-checkbox-unselected-hover-outline-color: var(--_status-color);
    --m3e-checkbox-selected-container-color: var(--_status-color);
    --m3e-checkbox-selected-icon-color: var(--md-sys-color-surface);
    --m3e-checkbox-selected-hover-color: var(--_status-color);
    --m3e-checkbox-selected-focus-color: var(--_status-color);
    --m3e-checkbox-selected-ripple-color: var(--_status-color);
  }

  .kb-crumb-icon {
    display: inline-flex;
    flex-shrink: 0;
  }
</style>
