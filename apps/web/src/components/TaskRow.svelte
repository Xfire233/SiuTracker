<script lang="ts">
  import type { ProjectedTaskRow } from '@siutracker/core';
  import { formatDueLabel } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META, SORT_LABELS } from '../lib/priorityMeta';
  import { store, type DropPosition } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    row: ProjectedTaskRow;
    context: string;
    keyPrefix?: string;
  }

  let { row, context, keyPrefix = '' }: Props = $props();

  let draftTitle = $state('');
  let editInput = $state<HTMLInputElement | null>(null);

  let isEditing = $derived(store.editingRowKey === row.rowKey);
  let isActive = $derived(store.outlineMode && store.activeRowKey === row.rowKey);
  let isDone = $derived(row.task.status === 'done');
  let expandKey = $derived(`${keyPrefix}${row.task.id}`);
  let prioMeta = $derived(EFFECTIVE_PRIORITY_META[row.effectivePriority]);
  let showPrioPill = $derived(row.effectivePriority !== 'none' || row.task.priority === 'none');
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
    }
  }

  function handleDragStart(e: DragEvent): void {
    if (isEditing) {
      e.preventDefault();
      return;
    }
    store.draggingTaskId = row.task.id;
    store.draggingContext = context;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.task.id);
    }
  }

  function handleDragOver(e: DragEvent): void {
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
  class:tinted={store.state.prefs.priorityTint && !isDone}
  class:is-dragging={isDragging}
  class:drop-before={dropPos === 'before'}
  class:drop-inside={dropPos === 'inside'}
  class:drop-after={dropPos === 'after'}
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
    {#if row.breadcrumb.length > 0}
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
        {#if row.task.isPinned && !isDone}
          <span class="meta-pill pin-mark" title="已置顶" aria-label="已置顶">
            <Icon name="keep" size={14} />
          </span>
        {/if}

        {#if row.childTotal > 0}
          <span
            class="meta-pill"
            class:progress-full={row.childDone === row.childTotal}
            title={`子项进度 ${row.childDone}/${row.childTotal}`}
          >
            {row.childDone}/{row.childTotal}
          </span>
        {/if}

        {#if showPrioPill && !isDone}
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
        {/if}

        {#if row.effectiveDue}
          <span class="meta-pill" class:due-overdue={row.overdue}>
            <Icon name="event" size={12} />
            {formatDueLabel(row.effectiveDue, store.todayYmd)}
          </span>
        {/if}

        {#if row.isCarriedFocus && context === 'focus'}
          <span class="meta-pill carried">延期</span>
        {/if}

        {#if row.task.childSortOverride !== null}
          <span class="meta-pill sort-mark" title={`子项排序：${SORT_LABELS[row.task.childSortOverride]}`}>
            <Icon name="sort" size={12} />
            {SORT_LABELS[row.task.childSortOverride]}
          </span>
        {/if}

        {#each taskTags as tag (tag.id)}
          <span class="meta-pill tag-pill" style={tag.color ? `--tag-color: ${tag.color};` : undefined}>
            <span class="tag-dot"></span>
            {tag.name}
          </span>
        {/each}
      </span>
    </div>
  </div>

  <div class="row-actions" onclick={(e) => e.stopPropagation()} role="presentation">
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
        aria-label="设置截止日期"
        title="设置截止日期"
        onclick={() => (store.dueDialogTaskId = row.task.id)}
      >
        <Icon name="event" size={17} />
      </m3e-icon-button>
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
