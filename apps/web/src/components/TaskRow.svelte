<script module lang="ts">
  import { MediaQuery } from 'svelte/reactivity';

  const coarsePointer = new MediaQuery('(pointer: coarse)');

  interface ScrollTracker {
    lastScrollAt: number;
    count: number;
    onScroll: () => void;
  }

  const scrollTrackers = new WeakMap<HTMLElement, ScrollTracker>();
  let activeCancelHold: (() => void) | null = null;

  function acquireScrollTracker(el: HTMLElement): () => void {
    let tracker = scrollTrackers.get(el);
    if (!tracker) {
      const created: ScrollTracker = {
        lastScrollAt: 0,
        count: 0,
        onScroll: () => {
          created.lastScrollAt = Date.now();
          activeCancelHold?.();
        },
      };
      el.addEventListener('scroll', created.onScroll, { passive: true });
      scrollTrackers.set(el, created);
      tracker = created;
    }
    tracker.count += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = scrollTrackers.get(el);
      if (!cur) return;
      cur.count -= 1;
      if (cur.count <= 0) {
        el.removeEventListener('scroll', cur.onScroll);
        scrollTrackers.delete(el);
      }
    };
  }

  function getLastScrollAt(el: HTMLElement | null): number {
    if (!el) return 0;
    return scrollTrackers.get(el)?.lastScrollAt ?? 0;
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    formatRecurrenceLabel,
    resolveEffectiveRowDisplay,
    stripMarkdownSummary,
    type ProjectedTaskRow,
    type RowDisplayOverride,
    type RowQuickAction,
  } from '@siutracker/core';
  import { formatDueLabel, formatScheduleLabel } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META, SORT_LABELS } from '../lib/priorityMeta';
  import { store, type DropPosition } from '../lib/store.svelte';
  import { checkmarkColor } from '../lib/taskIconColor';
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

  type PointerMode = 'idle' | 'swipe-open-idle' | 'scroll' | 'swipe' | 'hold' | 'drag';

  let draftTitle = $state('');
  let editInput = $state<HTMLInputElement | null>(null);
  let rowEl = $state<HTMLElement | null>(null);
  let shellEl = $state<HTMLElement | null>(null);
  let isCoarsePointer = $derived(coarsePointer.current);

  let swipeX = $state(0);
  let isSwiping = $state(false);
  let isHoldArmed = $state(false);

  let pointerMode: PointerMode = 'idle';
  let activePointerId: number | null = null;
  let gripPointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let swipeBaseX = 0;
  let scrollTopAtDown = 0;
  let suppressClickUntil = 0;
  let mouseLongPressTriggered = false;
  let hadSelectionBeforeHold = false;
  let holdSelectedThisPress = false;
  let longPressTimer: number | null = null;
  let mouseLongPressTimer: number | null = null;
  let cancelHoldFn: (() => void) | null = null;
  let scrollElRef: HTMLElement | null = null;
  let dragFrame: number | null = null;
  let dragX = 0;
  let dragY = 0;
  let display = $derived(resolveEffectiveRowDisplay(store.rowDisplay, rowDisplayOverride));
  let isPlain = $derived(row.plainSource !== undefined);
  let isEditing = $derived(store.editingRowKey === row.rowKey);
  let isActive = $derived(store.outlineMode && store.activeRowKey === row.rowKey);
  let isDone = $derived(row.task.status === 'done');
  let isAbandoned = $derived(row.task.status === 'abandoned');
  let isClosed = $derived(isDone || isAbandoned);
  let isNonCompletable = $derived(Boolean(row.task.nonCompletable));
  let isList = $derived(Boolean(row.task.isList || row.task.nonCompletable || row.hasChildren));
  let taskIconColor = $derived(row.task.iconColor ?? undefined);
  let configuredSlots = $derived(store.rowDisplay.rowActions ?? ['add-child', 'none']);
  let quickActionSlots = $derived.by(() => {
    const out: RowQuickAction[] = [];
    for (const action of configuredSlots) {
      if (action === 'none' || out.includes(action)) continue;
      out.push(action);
    }
    return out;
  });
  let isSelected = $derived(store.selectedTaskIds.has(row.task.id));
  let expandKey = $derived(`${keyPrefix}${row.task.id}`);
  let prioMeta = $derived(EFFECTIVE_PRIORITY_META[row.effectivePriority]);
  let showPrioPill = $derived(row.effectivePriority !== 'none' || row.task.priority === 'none');
  let noteSummary = $derived(row.task.note ? stripMarkdownSummary(row.task.note, 56) : '');
  let recurrenceLabel = $derived(row.task.recurrence ? formatRecurrenceLabel(row.task.recurrence) : '');
  let isDragging = $derived(!isPlain && store.draggingTaskId === row.task.id && store.draggingContext === context);
  let dropPos = $derived(
    !isPlain && store.dropTarget?.rowKey === row.rowKey && store.dropTarget.context === context
      ? store.dropTarget.position
      : null,
  );
  let taskTags = $derived(
    row.task.tagIds
      .map((id) => store.state.tags[id])
      .filter((t): t is NonNullable<typeof t> => Boolean(t && t.deletedAt === null)),
  );

  let showSwipeAddChild = $derived(Boolean(store.rowDisplay.addChildInSwipe) && isList && !isClosed);
  let leftCount = $derived(
    (showSwipeAddChild ? 1 : 0) + 1 + (!isClosed ? 1 : 0) + (!isClosed && !isNonCompletable ? 1 : 0),
  );
  let rightCount = $derived((!isClosed && !isNonCompletable ? 1 : 0) + (!isClosed ? 1 : 0) + 1);
  let leftTrayWidth = $derived(leftCount * 62);
  let rightTrayWidth = $derived(rightCount * 62);

  $effect(() => {
    if (isEditing) {
      draftTitle = row.task.title;
      queueMicrotask(() => {
        editInput?.focus();
        editInput?.select();
      });
    }
  });

  $effect(() => {
    if ((store.selectionMode || store.activeSwipeRowKey !== row.rowKey) && !isSwiping && swipeX !== 0) {
      swipeX = 0;
    }
  });

  $effect(() => {
    const el = shellEl;
    if (!el) {
      scrollElRef = null;
      return;
    }
    const scrollEl = el.closest('.scroll-body') as HTMLElement | null;
    scrollElRef = scrollEl;
    const releaseScrollTracker = scrollEl ? acquireScrollTracker(scrollEl) : null;
    return () => {
      releaseScrollTracker?.();
      if (scrollElRef === scrollEl) scrollElRef = null;
    };
  });

  // Let vertical scrolling stay on the compositor. Block scrolling only while
  // a long press actually owns the gesture; horizontal swipes use touch-action.
  function blockHeldScroll(e: TouchEvent): void {
    if (e.cancelable) e.preventDefault();
  }

  function clearTimers(): void {
    if (longPressTimer !== null) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    if (mouseLongPressTimer !== null) {
      window.clearTimeout(mouseLongPressTimer);
      mouseLongPressTimer = null;
    }
  }

  function resetPointerState(): void {
    clearTimers();
    if (pointerMode === 'hold' || pointerMode === 'drag') {
      document.removeEventListener('touchmove', blockHeldScroll, true);
    }
    if (dragFrame !== null) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    if (cancelHoldFn && activeCancelHold === cancelHoldFn) {
      activeCancelHold = null;
    }
    cancelHoldFn = null;
    hadSelectionBeforeHold = false;
    holdSelectedThisPress = false;
    pointerMode = 'idle';
    activePointerId = null;
    mouseLongPressTriggered = false;
    isHoldArmed = false;
    isSwiping = false;
  }

  onDestroy(() => {
    const wasDragging = pointerMode === 'drag' || gripPointerId !== null;
    gripPointerId = null;
    resetPointerState();
    if (wasDragging && store.draggingTaskId === row.task.id) {
      store.endDrag();
    }
  });

  function closeSwipe(): void {
    swipeX = 0;
    if (store.activeSwipeRowKey === row.rowKey) {
      store.activeSwipeRowKey = null;
    }
  }

  function resolveSwipeSnap(currentX: number, baseX: number): number {
    if (baseX < 0) {
      const pulledRight = currentX - baseX;
      if (currentX > 44 && leftTrayWidth > 0) return leftTrayWidth;
      if (pulledRight > 28 || currentX > -rightTrayWidth * 0.72) return 0;
      return -rightTrayWidth;
    }
    if (baseX > 0) {
      const pulledLeft = baseX - currentX;
      if (currentX < -44 && rightTrayWidth > 0) return -rightTrayWidth;
      if (pulledLeft > 28 || currentX < leftTrayWidth * 0.72) return 0;
      return leftTrayWidth;
    }
    if (currentX > 44 && leftTrayWidth > 0) return leftTrayWidth;
    if (currentX < -44 && rightTrayWidth > 0) return -rightTrayWidth;
    return 0;
  }

  function handleShellClickCapture(e: MouseEvent): void {
    // m3e-checkbox changes checked in its own click listener, before a bubbling row handler.
    if (e.detail > 0 && Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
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
      if (wantDone && store.getTaskById(row.task.id)?.status !== 'done') {
        queueMicrotask(() => {
          target.checked = false;
        });
      }
    }
  }

  function computeDropPosition(ratio: number, targetIsList: boolean): DropPosition {
    if (context === 'focus' || !targetIsList) {
      return ratio < 0.5 ? 'before' : 'after';
    }
    if (ratio < 0.25) return 'before';
    if (ratio > 0.75) return 'after';
    return 'inside';
  }

  function commitTaskDrop(): void {
    const draggedId = store.draggingTaskId;
    const target = store.dropTarget;
    store.endDrag();
    if (isPlain || !draggedId || !target || draggedId === target.taskId) return;

    if (target.context === 'focus') {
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

    const targetTask = store.state.tasks[target.taskId];
    if (!targetTask) return;
    const targetExpandKey = keyPrefix ? `${keyPrefix}${target.taskId}` : target.taskId;
    if (target.position === 'inside') {
      store.move(draggedId, target.taskId, {}, targetExpandKey);
    } else if (target.position === 'before') {
      store.move(draggedId, targetTask.parentId, { beforeId: target.taskId });
    } else {
      store.move(draggedId, targetTask.parentId, { afterId: target.taskId });
    }
  }

  function queuePointerDropTarget(e: PointerEvent): void {
    dragX = e.clientX;
    dragY = e.clientY;
    if (dragFrame !== null) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = null;
      updatePointerDropTarget(dragX, dragY);
    });
  }

  function updatePointerDropTarget(clientX: number, clientY: number): void {
    const scrollBody = scrollElRef;
    if (scrollBody) {
      const bodyRect = scrollBody.getBoundingClientRect();
      const edge = 56;
      if (clientY < bodyRect.top + edge) {
        scrollBody.scrollTop -= Math.ceil(((bodyRect.top + edge - clientY) / edge) * 14);
      } else if (clientY > bodyRect.bottom - edge) {
        scrollBody.scrollTop += Math.ceil(((clientY - (bodyRect.bottom - edge)) / edge) * 14);
      }
    }

    const elements = document.elementsFromPoint(clientX, clientY);
    let targetEl: HTMLElement | null = null;
    for (const el of elements) {
      const candidate = (el as HTMLElement).closest?.('[data-row-key][data-task-id]') as HTMLElement | null;
      if (candidate) {
        targetEl = candidate;
        break;
      }
    }
    // Custom sections can share a drag context even when only one is flat.
    if (!targetEl || targetEl.dataset.plain === 'true') {
      store.dropTarget = null;
      return;
    }
    const targetTaskId = targetEl.dataset.taskId;
    const targetRowKey = targetEl.dataset.rowKey;
    const targetContext = targetEl.dataset.context;
    const targetDepth = Number(targetEl.dataset.depth ?? '0');
    if (!targetTaskId || !targetRowKey || targetTaskId === row.task.id) {
      store.dropTarget = null;
      return;
    }
    if (targetContext !== context) {
      store.dropTarget = null;
      return;
    }
    if (context === 'focus' && targetDepth > 0) {
      store.dropTarget = null;
      return;
    }
    const targetIsList = targetEl.dataset.isList === 'true';
    const rect = targetEl.getBoundingClientRect();
    const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
    const position = computeDropPosition(ratio, targetIsList);
    if (store.dropTarget?.rowKey === targetRowKey && store.dropTarget.position === position) return;
    store.dropTarget = { rowKey: targetRowKey, taskId: targetTaskId, position, context };
  }

  function handleDragStart(e: DragEvent): void {
    if (isPlain) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    clearTimers();
    activePointerId = null;
    mouseLongPressTriggered = false;
    if (isEditing || store.selectionMode || isCoarsePointer) {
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
    if (isPlain) {
      e.stopPropagation();
      store.dropTarget = null;
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      return;
    }
    if (boardColumnId) return;
    if (!store.draggingTaskId || store.draggingTaskId === row.task.id) return;
    if (context === 'focus' && store.draggingContext !== 'focus') return;
    if (context === 'focus' && row.depth > 0) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    store.dropTarget = {
      rowKey: row.rowKey,
      taskId: row.task.id,
      position: computeDropPosition(ratio, isList),
      context,
    };
  }

  function handleDrop(e: DragEvent): void {
    if (isPlain) {
      e.preventDefault();
      e.stopPropagation();
      store.endDrag();
      return;
    }
    if (boardColumnId) return;
    e.preventDefault();
    commitTaskDrop();
  }

  function handleShellPointerDown(e: PointerEvent): void {
    if (boardColumnId || isEditing || !e.isPrimary || e.button !== 0) return;
    if (activePointerId === null && gripPointerId === null) suppressClickUntil = 0;
    // Pointer events from m3e's shadow DOM are retargeted to the checkbox host.
    const target = e.target instanceof Element ? e.target : null;
    const onControl = Boolean(target?.closest('button:not(.row-title), m3e-icon-button, m3e-checkbox, input, a, .row-drag-handle'));

    if (e.pointerType === 'mouse') {
      if (onControl) return;
      clearTimers();
      activePointerId = e.pointerId;
      mouseLongPressTriggered = false;
      startX = e.clientX;
      startY = e.clientY;
      mouseLongPressTimer = window.setTimeout(() => {
        mouseLongPressTimer = null;
        if (activePointerId === e.pointerId && !isEditing) {
          mouseLongPressTriggered = true;
          suppressClickUntil = Date.now() + 450;
          store.toggleTaskSelected(row.task.id, true);
        }
      }, 440);
      return;
    }

    if (activePointerId !== null || gripPointerId !== null) return;
    if (store.activeSwipeRowKey && store.activeSwipeRowKey !== row.rowKey) {
      store.activeSwipeRowKey = null;
    }

    const onStatus = Boolean(target?.closest('m3e-checkbox, .list-kind-btn'));
    if (onControl && !onStatus) return;

    clearTimers();
    if (cancelHoldFn && activeCancelHold === cancelHoldFn) {
      activeCancelHold = null;
    }
    cancelHoldFn = null;
    activePointerId = e.pointerId;
    pointerMode = swipeX === 0 ? 'idle' : 'swipe-open-idle';
    startX = e.clientX;
    startY = e.clientY;
    swipeBaseX = swipeX;
    hadSelectionBeforeHold = false;
    holdSelectedThisPress = false;
    isHoldArmed = false;
    isSwiping = false;
    const scrollEl = scrollElRef ?? (rowEl?.closest('.scroll-body') as HTMLElement | null);
    scrollTopAtDown = scrollEl?.scrollTop ?? 0;
    if (!onStatus && pointerMode === 'idle' && Date.now() - getLastScrollAt(scrollEl) >= 180) {
      const cancelHold = () => {
        if (pointerMode === 'idle') {
          clearTimers();
          pointerMode = 'scroll';
        }
        if (activeCancelHold === cancelHold) activeCancelHold = null;
      };
      cancelHoldFn = cancelHold;
      activeCancelHold = cancelHold;

      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        if (activeCancelHold === cancelHold) activeCancelHold = null;
        const currentScrollTop = scrollEl?.scrollTop ?? 0;
        if (
          pointerMode === 'idle' &&
          activePointerId === e.pointerId &&
          Math.abs(currentScrollTop - scrollTopAtDown) <= 2
        ) {
          pointerMode = 'hold';
          document.addEventListener('touchmove', blockHeldScroll, { capture: true, passive: false });
          isHoldArmed = true;
          suppressClickUntil = Date.now() + 500;
          hadSelectionBeforeHold = store.selectionMode;
          store.toggleTaskSelected(row.task.id, true);
          holdSelectedThisPress = true;
          navigator.vibrate?.(18);
        }
      }, 450);
    }
  }

  function handlePointerMove(e: PointerEvent): void {
    if (e.pointerId !== activePointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (e.pointerType === 'mouse') {
      if (mouseLongPressTimer !== null && Math.hypot(dx, dy) >= 6) {
        window.clearTimeout(mouseLongPressTimer);
        mouseLongPressTimer = null;
      }
      return;
    }

    if (pointerMode === 'idle' || pointerMode === 'swipe-open-idle') {
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      const horizontal = absX > (pointerMode === 'idle' ? 14 : 10) && absX > absY * 1.25;
      const scrollEl = scrollElRef ?? (rowEl?.closest('.scroll-body') as HTMLElement | null);
      if (
        (scrollEl && Math.abs(scrollEl.scrollTop - scrollTopAtDown) > 2) ||
        (absY > 8 && absY >= absX) ||
        (horizontal && store.selectionMode)
      ) {
        clearTimers();
        if (activeCancelHold === cancelHoldFn) activeCancelHold = null;
        pointerMode = 'scroll';
        return;
      }
      if (horizontal) {
        clearTimers();
        if (activeCancelHold === cancelHoldFn) activeCancelHold = null;
        pointerMode = 'swipe';
        isSwiping = true;
        store.activeSwipeRowKey = row.rowKey;
        if (shellEl?.isConnected) shellEl.setPointerCapture(e.pointerId);
        swipeX = Math.max(-rightTrayWidth, Math.min(leftTrayWidth, swipeBaseX + dx));
        return;
      }
      if (Math.hypot(dx, dy) > 8) {
        clearTimers();
        if (cancelHoldFn && activeCancelHold === cancelHoldFn) activeCancelHold = null;
      }
      return;
    }

    if (pointerMode === 'swipe') {
      swipeX = Math.max(-rightTrayWidth, Math.min(leftTrayWidth, swipeBaseX + dx));
      return;
    }

    if (pointerMode === 'hold') {
      if (!isPlain && !hadSelectionBeforeHold && Math.hypot(dx, dy) >= 12) {
        if (holdSelectedThisPress) {
          store.clearSelection();
          holdSelectedThisPress = false;
        }
        pointerMode = 'drag';
        isHoldArmed = false;
        try {
          rowEl?.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture failures on detached pointers.
        }
        store.draggingTaskId = row.task.id;
        store.draggingContext = context;
        store.draggingBoardColId = null;
        queuePointerDropTarget(e);
      }
      return;
    }

    if (pointerMode === 'drag') {
      if (e.cancelable) e.preventDefault();
      queuePointerDropTarget(e);
    }
  }

  function handlePointerUp(e: PointerEvent): void {
    if (e.pointerId !== activePointerId) return;
    if (e.pointerType === 'mouse') {
      clearTimers();
      activePointerId = null;
      if (mouseLongPressTriggered) {
        mouseLongPressTriggered = false;
        suppressClickUntil = Date.now() + 450;
      }
      return;
    }

    const mode = pointerMode;
    const baseX = swipeBaseX;
    if (mode === 'drag') updatePointerDropTarget(e.clientX, e.clientY);
    resetPointerState();
    if (mode === 'hold' || mode === 'scroll') {
      suppressClickUntil = Date.now() + 450;
    } else if (mode === 'drag') {
      suppressClickUntil = Date.now() + 450;
      commitTaskDrop();
    } else if (mode === 'swipe') {
      suppressClickUntil = Date.now() + 350;
      if (store.selectionMode) {
        closeSwipe();
      } else {
        swipeX = resolveSwipeSnap(swipeX, baseX);
        store.activeSwipeRowKey = swipeX !== 0 ? row.rowKey : null;
      }
    }
  }

  function handlePointerCancel(e: PointerEvent): void {
    if (e.pointerId !== activePointerId) return;
    const wasDrag = pointerMode === 'drag';
    const wasSwipe = pointerMode === 'swipe';
    const baseX = swipeBaseX;
    resetPointerState();
    if (wasDrag) {
      store.endDrag();
    }
    if (wasSwipe) {
      swipeX = store.selectionMode ? 0 : baseX;
      store.activeSwipeRowKey = swipeX !== 0 ? row.rowKey : null;
    }
  }

  function handleGripPointerDown(e: PointerEvent): void {
    if (isPlain || boardColumnId || isEditing) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    clearTimers();
    gripPointerId = e.pointerId;
    pointerMode = 'drag';
    const gripEl = e.currentTarget as HTMLElement;
    try {
      gripEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failures on detached pointers.
    }
    store.draggingTaskId = row.task.id;
    store.draggingContext = context;
    store.draggingBoardColId = null;
    queuePointerDropTarget(e);
  }

  function handleGripPointerMove(e: PointerEvent): void {
    if (e.pointerId !== gripPointerId) return;
    e.stopPropagation();
    if (e.cancelable) e.preventDefault();
    queuePointerDropTarget(e);
  }

  function handleGripPointerUp(e: PointerEvent): void {
    if (e.pointerId !== gripPointerId) return;
    e.stopPropagation();
    gripPointerId = null;
    updatePointerDropTarget(e.clientX, e.clientY);
    resetPointerState();
    suppressClickUntil = Date.now() + 350;
    const gripEl = e.currentTarget as HTMLElement;
    try {
      if (gripEl.hasPointerCapture?.(e.pointerId)) {
        gripEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release failures.
    }
    commitTaskDrop();
  }

  function handleGripPointerCancel(e: PointerEvent): void {
    if (e.pointerId !== gripPointerId) return;
    e.stopPropagation();
    gripPointerId = null;
    resetPointerState();
    const gripEl = e.currentTarget as HTMLElement;
    try {
      if (gripEl.hasPointerCapture?.(e.pointerId)) {
        gripEl.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release failures.
    }
    store.endDrag();
  }

  function handleRowClick(): void {
    if (store.selectionMode) {
      store.toggleTaskSelected(row.task.id);
      return;
    }
    if (store.activeSwipeRowKey === row.rowKey) {
      closeSwipe();
      return;
    }
    if (store.outlineMode && !isEditing) {
      store.activeRowKey = row.rowKey;
    }
  }

  function handleRowBodyClick(e: MouseEvent): void {
    if (isEditing) return;
    if (store.selectionMode) {
      e.stopPropagation();
      store.toggleTaskSelected(row.task.id);
      return;
    }
    if (store.activeSwipeRowKey === row.rowKey) {
      e.stopPropagation();
      closeSwipe();
      return;
    }
    if (store.outlineMode && store.activeRowKey !== row.rowKey) {
      e.stopPropagation();
      store.activeRowKey = row.rowKey;
      return;
    }
    e.stopPropagation();
    store.detailTaskId = row.task.id;
  }
</script>

{#snippet taskRowContent()}
  <div
    bind:this={rowEl}
    class="task-row"
    class:is-done={isDone}
    class:is-abandoned={isAbandoned}
    class:is-context-done={row.isContextOnlyDone}
    class:is-active={isActive}
    class:is-selected={isSelected}
    class:is-hold-armed={isHoldArmed}
    class:is-swiping={isSwiping}
    class:is-swipe-open={swipeX !== 0 && !isSwiping}
    class:tinted={display.priorityTint && !isClosed}
    class:is-dragging={isDragging}
    class:drop-before={dropPos === 'before'}
    class:drop-inside={dropPos === 'inside'}
    class:drop-after={dropPos === 'after'}
    data-density={display.density}
    style={swipeX !== 0 ? `--depth: ${row.depth}; transform: translateX(${swipeX}px);` : `--depth: ${row.depth};`}
    style:--task-icon-color={taskIconColor}
    data-row-key={row.rowKey}
    data-task-id={row.task.id}
    data-context={context}
    data-plain={isPlain ? 'true' : undefined}
    data-depth={row.depth}
    data-is-list={isList ? 'true' : 'false'}
    data-prio={isClosed ? 'none' : row.effectivePriority}
    data-prio-inherited={row.priorityInherited ? 'true' : 'false'}
    draggable={!isPlain && !isEditing && !store.selectionMode && !isCoarsePointer}
    ondragstart={handleDragStart}
    ondragover={handleDragOver}
    ondrop={handleDrop}
    ondragend={() => store.endDrag()}
    onclick={handleRowClick}
    role="presentation"
  >
    {#if !isPlain}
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
            <Icon name="chevronRight" class="disclosure-icon" size={18} />
          </m3e-icon-button>
        {/if}
      </span>
    {/if}

    {#if store.selectionMode}
      <m3e-checkbox
        class="row-check"
        checked={isSelected}
        aria-label={isSelected ? `取消选中 ${row.task.title}` : `选中 ${row.task.title}`}
        onchange={() => store.toggleTaskSelected(row.task.id)}
        onclick={(e: MouseEvent) => e.stopPropagation()}
      ></m3e-checkbox>
    {:else if isNonCompletable}
      <button
        type="button"
        class="list-kind-btn"
        aria-label={row.hasChildren
          ? row.isExpanded
            ? `折叠清单 ${row.task.title}`
            : `展开清单 ${row.task.title}`
          : '查看清单 ' + row.task.title}
        aria-expanded={row.hasChildren ? row.isExpanded : undefined}
        title={row.hasChildren ? '展开或折叠清单' : '查看清单'}
        onclick={(e) => {
          e.stopPropagation();
          if (row.hasChildren) store.toggleExpand(expandKey);
          else store.detailTaskId = row.task.id;
        }}
      >
        <Icon name={row.isExpanded ? 'folderOpen' : 'folder'} size={18} />
      </button>
    {:else if isAbandoned}
      <button
        type="button"
        class="list-kind-btn row-abandoned-btn"
        aria-label="恢复为待办"
        title="已标记不再做（点击恢复为待办）"
        onclick={(e) => {
          e.stopPropagation();
          store.setAbandoned(row.task.id, false);
        }}
      >
        <Icon name="stopCircle" size={18} />
      </button>
    {:else}
      <m3e-checkbox
        class="row-check task-status-check"
        style:--m3e-checkbox-selected-icon-color={isDone && taskIconColor ? checkmarkColor(taskIconColor) : undefined}
        checked={isDone}
        aria-label={isDone ? `重新打开 ${row.task.title}` : `完成 ${row.task.title}`}
        onchange={handleCheckChange}
        onclick={(e: MouseEvent) => e.stopPropagation()}
      ></m3e-checkbox>
    {/if}

    <div class="row-body" onclick={handleRowBodyClick} role="presentation">
      {#if !isPlain && display.showBreadcrumb && row.breadcrumb.length > 0}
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
            onclick={(e) => e.stopPropagation()}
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
          <button
            type="button"
            class="row-title"
            aria-label={(store.selectionMode ? '切换选择 ' : '查看详情 ') + row.task.title}
            onkeydown={(event) => {
              if (event.key === 'F2' && !store.selectionMode) {
                event.preventDefault();
                store.editingRowKey = row.rowKey;
              }
            }}
          >{row.task.title}</button>
        {/if}

        <span class="row-meta-inline">
          {#if isPlain && row.task.isFocused && !isClosed && (store.selectionMode || !display.showQuickActions || !quickActionSlots.includes('focus'))}
            <span class="plain-focus" role="img" aria-label="今日焦点" title="今日焦点">
              <Icon name="star" size={17} />
            </span>
          {/if}
          {#each display.fieldOrder as field (field)}
            {#if display.visibleFields[field]}
              {#if field === 'pin' && row.task.isPinned && !isClosed}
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
              {:else if field === 'priority' && showPrioPill && !isClosed}
                <button
                  type="button"
                  class="meta-pill prio-pill"
                  disabled={store.selectionMode}
                  aria-label={'修改优先级，当前' + (row.priorityInherited ? '继承' : '') + prioMeta.label}
                  onclick={(event) => {
                    event.stopPropagation();
                    store.openPriorityMenu(row.task.id, event.currentTarget);
                  }}
                  data-prio={row.effectivePriority}
                  data-inherited={row.priorityInherited ? 'true' : 'false'}
                  title={row.priorityInherited
                    ? `跟随上级优先级：${prioMeta.label}`
                    : row.task.priority === 'none'
                      ? '无（不随上级）'
                      : `优先级：${prioMeta.label}`}
                >
                  <Icon name={prioMeta.icon} size={13} />
                  {row.task.priority === 'none' ? '无' : prioMeta.label}
                </button>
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
              {:else if field === 'due' && row.effectiveDue && !(row.effectiveDue.fromSchedule && display.visibleFields.scheduled)}
                <button
                  type="button"
                  disabled={isClosed || isNonCompletable || store.selectionMode}
                  aria-label={'修改截止日期，当前' + formatDueLabel(row.effectiveDue, store.todayYmd)}
                  onclick={(event) => {
                    event.stopPropagation();
                    store.dueDialogTaskId = row.task.id;
                  }}
                  class="meta-pill"
                  class:due-overdue={row.overdue}
                  title={row.effectiveDue.fromSchedule ? '计划 / 截止时间' : '截止时间'}
                >
                  <Icon name={row.effectiveDue.fromSchedule ? 'schedule' : 'event'} size={12} />
                  {formatDueLabel(row.effectiveDue, store.todayYmd)}
                </button>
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

          {#if isAbandoned}
            <span class="meta-pill abandoned-pill">不再做</span>
          {/if}
          {#if row.task.snoozedUntil && !isClosed}
            <span class="meta-pill" title="已稍后提醒"><Icon name="notifications" size={11} /> 延至 {row.task.snoozedUntil.slice(11, 16)}</span>
          {/if}


          {#if isList && !isNonCompletable && row.childTotal === 0}
            <span class="meta-pill list-kind-pill" title="清单">
              <Icon name="layers" size={12} />
              清单
            </span>
          {/if}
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

      {#if isPlain}
        <div class="row-plain-source" role="group" title={row.plainSource} aria-label={`来源：${row.plainSource}`}>
          <Icon name="folder" size={14} />
          <span><bdi dir="ltr">{row.plainSource}</bdi></span>
        </div>
      {/if}

      {#if display.visibleFields.note && noteSummary}
        <div class="row-note-summary">
          <Icon name="notes" size={13} />
          <span>{noteSummary}</span>
        </div>
      {/if}
    </div>

    {#if store.selectionMode}
      {#if !isPlain && !boardColumnId}
        <div class="row-actions" onclick={(e) => e.stopPropagation()} role="presentation">
          <span
            class="row-drag-handle"
            aria-label="拖动排序"
            title="拖动排序"
            onpointerdown={handleGripPointerDown}
            onpointermove={handleGripPointerMove}
            onpointerup={handleGripPointerUp}
            onpointercancel={handleGripPointerCancel}
            onclick={(e) => e.stopPropagation()}
            role="presentation"
          >
            <Icon name="dragIndicator" size={18} />
          </span>
        </div>
      {/if}
    {:else}
      <div class="row-actions" onclick={(e) => e.stopPropagation()} role="presentation">
        {#if boardColumnId}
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
        {:else if display.showQuickActions}
          {#each quickActionSlots as action (action)}
            {#if action === 'add-child' && isList && !isClosed}
              <m3e-icon-button
                size="extra-small"
                aria-label="添加子项"
                title="添加子项"
                onclick={() => store.requestAddChild(row.task.id, context)}
              >
                <Icon name="add" size={18} />
              </m3e-icon-button>
            {:else if action === 'zoom' && isList}
              <m3e-icon-button
                size="extra-small"
                aria-label="进入清单"
                title="只看这项"
                onclick={() => store.zoomInto(row.task.id)}
              >
                <Icon name="openInFull" size={16} />
              </m3e-icon-button>
            {:else if action === 'focus' && !isClosed && !isNonCompletable}
              <m3e-icon-button
                size="extra-small"
                aria-label={row.task.isFocused ? '移出今日焦点' : '加入今日焦点'}
                title={row.task.isFocused ? '移出今日焦点' : '加入今日焦点'}
                aria-pressed={row.task.isFocused}
                onclick={() => store.toggleFocus(row.task.id)}
              >
                <Icon name={row.task.isFocused ? 'star' : 'starOutline'} class="focus-star-icon" size={17} />
              </m3e-icon-button>
            {:else if action === 'pin' && !isClosed}
              <m3e-icon-button
                size="extra-small"
                aria-label={row.task.isPinned ? '取消置顶' : '置顶'}
                title={row.task.isPinned ? '取消置顶' : '置顶'}
                onclick={() => store.togglePin(row.task.id)}
              >
                <Icon name={row.task.isPinned ? 'keep' : 'keepOutline'} size={17} />
              </m3e-icon-button>
            {:else if action === 'due' && !isClosed && !isNonCompletable}
              <m3e-icon-button
                size="extra-small"
                aria-label="截止日期"
                title="截止日期"
                onclick={() => (store.dueDialogTaskId = row.task.id)}
              >
                <Icon name="event" size={17} />
              </m3e-icon-button>
            {:else if action === 'priority' && !isClosed}
              <m3e-icon-button
                size="extra-small"
                aria-label="优先级"
                title="优先级"
                onclick={(e: MouseEvent) => store.openPriorityMenu(row.task.id, e.currentTarget as HTMLElement)}
              >
                <Icon name="flag" size={17} />
              </m3e-icon-button>
            {/if}
          {/each}
        {/if}

        <m3e-icon-button
          size="extra-small"
          aria-label="更多操作"
          title="更多操作"
          aria-haspopup="menu"
          onclick={(e: MouseEvent) => store.openTaskMenu(row.task.id, e.currentTarget as HTMLElement)}
        >
          <Icon name="moreVert" size={18} />
        </m3e-icon-button>
      </div>
    {/if}
  </div>
{/snippet}

{#if !boardColumnId && !isEditing}
  <div
    bind:this={shellEl}
    class="task-row-swipe-shell"
    class:is-swiping={isSwiping}
    onpointerdowncapture={handleShellPointerDown}
    onpointermovecapture={handlePointerMove}
    onpointerupcapture={handlePointerUp}
    onpointercancelcapture={handlePointerCancel}
    onclickcapture={handleShellClickCapture}
    oncontextmenu={(e: MouseEvent) => {
      if (!isEditing && !boardColumnId && (activePointerId !== null || Date.now() < suppressClickUntil)) {
        e.preventDefault();
      }
    }}
    role="presentation"
  >
    {#if swipeX > 0}
      <div class="swipe-tray swipe-tray-left" style={`width: ${leftTrayWidth}px;`}>
        {#if showSwipeAddChild}
          <button
            type="button"
            class="swipe-action-btn"
            data-tone="add"
            onclick={(e) => {
              e.stopPropagation();
              closeSwipe();
              store.requestAddChild(row.task.id, context);
            }}
          >
            <Icon name="add" size={18} />
            <span>子项</span>
          </button>
        {/if}
        <button
          type="button"
          class="swipe-action-btn"
          data-tone="move"
          onclick={(e) => {
            e.stopPropagation();
            closeSwipe();
            store.moveDialogTaskId = row.task.id;
          }}
        >
          <Icon name="driveFileMove" size={18} />
          <span>归类</span>
        </button>
        {#if !isClosed}
          <button
            type="button"
            class="swipe-action-btn"
            data-tone="pin"
            onclick={(e) => {
              e.stopPropagation();
              closeSwipe();
              store.togglePin(row.task.id);
            }}
          >
            <Icon name={row.task.isPinned ? 'keep' : 'keepOutline'} size={18} />
            <span>{row.task.isPinned ? '取消置顶' : '置顶'}</span>
          </button>
        {/if}
        {#if !isClosed && !isNonCompletable}
          <button
            type="button"
            class="swipe-action-btn"
            data-tone="focus"
            aria-pressed={row.task.isFocused}
            onclick={(e) => {
              e.stopPropagation();
              closeSwipe();
              store.toggleFocus(row.task.id);
            }}
          >
            <Icon name={row.task.isFocused ? 'star' : 'starOutline'} size={18} />
            <span>{row.task.isFocused ? '取消焦点' : '焦点'}</span>
          </button>
        {/if}
      </div>
    {/if}

    {#if swipeX < 0}
      <div class="swipe-tray swipe-tray-right" style={`width: ${rightTrayWidth}px;`}>
        {#if !isClosed && !isNonCompletable}
          <button
            type="button"
            class="swipe-action-btn"
            data-tone="due"
            onclick={(e) => {
              e.stopPropagation();
              closeSwipe();
              store.dueDialogTaskId = row.task.id;
            }}
          >
            <Icon name="event" size={18} />
            <span>日期</span>
          </button>
        {/if}
        {#if !isClosed}
          <button
            type="button"
            class="swipe-action-btn"
            data-tone="priority"
            onclick={(e) => {
              e.stopPropagation();
              const anchor = rowEl ?? (e.currentTarget as HTMLElement);
              closeSwipe();
              store.openPriorityMenu(row.task.id, anchor);
            }}
          >
            <Icon name="flag" size={18} />
            <span>优先级</span>
          </button>
        {/if}
        <button
          type="button"
          class="swipe-action-btn"
          data-tone="danger"
          onclick={(e) => {
            e.stopPropagation();
            closeSwipe();
            store.softDelete(row.task.id);
          }}
        >
          <Icon name="delete" size={18} />
          <span>删除</span>
        </button>
      </div>
    {/if}

    {@render taskRowContent()}
  </div>
{:else}
  {@render taskRowContent()}
{/if}

<style>
  .plain-focus {
    display: inline-flex;
    color: var(--tone-focus-fg);
  }

  .row-plain-source {
    display: flex;
    align-items: center;
    gap: 0.3em;
    min-width: 0;
    overflow: hidden;
    color: var(--md-sys-color-on-surface-variant, #404945);
    font-size: 0.75rem;
    line-height: 1.35;
  }

  .row-plain-source :global(.siu-icon) {
    flex: none;
    width: 1.15em;
    height: 1.15em;
  }

  .row-plain-source > span {
    /* Keep the nearest parent visible; bdi preserves the path's reading order. */
    direction: rtl;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .task-status-check {
    --_status-color: var(--task-icon-color, var(--md-sys-color-on-surface-variant, #404945));
    --m3e-checkbox-unselected-outline-color: var(--_status-color);
    --m3e-checkbox-unselected-hover-outline-color: var(--_status-color);
    --m3e-checkbox-selected-container-color: var(--_status-color);
    --m3e-checkbox-selected-icon-color: var(--md-sys-color-surface, #fafcfa);
    --m3e-checkbox-selected-hover-color: var(--_status-color);
    --m3e-checkbox-selected-focus-color: var(--_status-color);
    --m3e-checkbox-selected-ripple-color: var(--_status-color);
  }
</style>
