<script lang="ts">
  import {
    countOutlineNodes,
    isDescendant,
    isInInboxScope,
    isTaskClosed,
    resolveDue,
    type OutlineNode,
    type SortField,
  } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { getQuickDatePresets } from '../lib/dateFormat';
  import { EXPLICIT_PRIORITY_OPTIONS, SORT_LABELS } from '../lib/priorityMeta';
  import { generateId, store } from '../lib/store.svelte';
  import { aiController } from '../lib/aiController.svelte';
  import Icon from './Icon.svelte';
  import NavEditorDialog from './NavEditorDialog.svelte';
  import PersistentMenuDialog from './PersistentMenuDialog.svelte';
  import OnboardingDialog from './OnboardingDialog.svelte';
  import QuickAddSheet from './QuickAddSheet.svelte';
  import TaskDetailDialog from './TaskDetailDialog.svelte';
  import TaskTemplatesDialog from './TaskTemplatesDialog.svelte';


  let aiDialogModulePromise: Promise<typeof import('./AiAssistantDialog.svelte')> | null = null;
  const loadAiDialog = () => (aiDialogModulePromise ??= import('./AiAssistantDialog.svelte'));
  let taskMenuEl = $state<M3eMenuElement | null>(null);
  let prioMenuEl = $state<M3eMenuElement | null>(null);
  let expandedGroup = $state<'organize' | 'sort' | 'pin' | null>(null);
  let activePrioMode = $state<'single' | 'batch' | null>(null);

  let menuTask = $derived(
    store.taskMenu ? (store.state.tasks[store.taskMenu.taskId] ?? null) : null,
  );
  let prioTask = $derived(
    store.priorityMenu ? (store.state.tasks[store.priorityMenu.taskId] ?? null) : null,
  );
  let dueTask = $derived(
    store.dueDialogTaskId ? (store.state.tasks[store.dueDialogTaskId] ?? null) : null,
  );
  let tagTask = $derived(
    store.tagDialogTaskId ? (store.state.tasks[store.tagDialogTaskId] ?? null) : null,
  );
  let moveTaskItem = $derived(
    store.moveDialogTaskId ? (store.state.tasks[store.moveDialogTaskId] ?? null) : null,
  );
  let renamingTag = $derived(
    store.renameTagId ? (store.state.tags[store.renameTagId] ?? null) : null,
  );

  let isBatchDue = $derived(dueTask === null && store.batchDialogMode === 'due');
  let dueDialogOpen = $derived(dueTask !== null || store.batchDialogMode === 'due');
  let isBatchMove = $derived(moveTaskItem === null && store.batchDialogMode === 'move');
  let moveDialogOpen = $derived(moveTaskItem !== null || store.batchDialogMode === 'move');

  let dueDateDraft = $state('');
  let dueTimeDraft = $state('');
  let quickTagDraft = $state('');
  let moveFilter = $state('');
  let tagRenameDraft = $state('');

  let lastTaskNonce = 0;
  $effect(() => {
    const req = store.taskMenu;
    if (req && req.nonce !== lastTaskNonce && taskMenuEl) {
      lastTaskNonce = req.nonce;
      expandedGroup = null;
      queueMicrotask(() => void taskMenuEl?.show(req.anchor));
    }
  });

  let lastSinglePrioNonce = 0;
  let lastBatchPrioNonce = 0;
  $effect(() => {
    const single = store.priorityMenu;
    const batch = store.batchPriorityMenu;
    if (batch && batch.nonce !== lastBatchPrioNonce && prioMenuEl) {
      lastBatchPrioNonce = batch.nonce;
      activePrioMode = 'batch';
      queueMicrotask(() => void prioMenuEl?.show(batch.anchor));
    } else if (single && single.nonce !== lastSinglePrioNonce && prioMenuEl) {
      lastSinglePrioNonce = single.nonce;
      activePrioMode = 'single';
      queueMicrotask(() => void prioMenuEl?.show(single.anchor));
    } else if (!single && !batch) {
      activePrioMode = null;
    }
  });

  $effect(() => {
    if (dueTask) {
      const resolved = resolveDue(dueTask);
      dueDateDraft = resolved ? resolved.value.slice(0, 10) : '';
      dueTimeDraft = resolved && resolved.hasTime && resolved.value.length >= 16 ? resolved.value.slice(11, 16) : '';
    } else if (store.batchDialogMode === 'due') {
      dueDateDraft = '';
      dueTimeDraft = '';
    }
  });

  $effect(() => {
    if (moveTaskItem || store.batchDialogMode === 'move') moveFilter = '';
  });

  $effect(() => {
    if (tagTask) quickTagDraft = '';
  });

  $effect(() => {
    if (renamingTag) tagRenameDraft = renamingTag.name;
  });

  let menuTaskIsAbandoned = $derived(menuTask ? menuTask.status === 'abandoned' : false);
  let menuTaskIsClosed = $derived(menuTask ? isTaskClosed(menuTask.status) : false);

  let menuTaskIsList = $derived(menuTask ? Boolean(menuTask.isList || menuTask.nonCompletable) : false);

  let menuTaskCanIndentIntoList = $derived.by(() => {
    if (!menuTask) return false;
    const rows = currentActiveRows();
    const idx = rows.findIndex((r) => r.kind === 'task' && r.task.id === menuTask.id);
    if (idx <= 0) return false;
    const myDepth = rows[idx]!.depth;
    for (let i = idx - 1; i >= 0; i -= 1) {
      const row = rows[i]!;
      if (row.kind !== 'task') continue;
      if (row.depth < myDepth) break;
      if (row.depth === myDepth) {
        return Boolean(row.task.isList || row.task.nonCompletable);
      }
    }
    return false;
  });

  let menuTaskHasUndoneCompletableChild = $derived(
    menuTask
      ? Object.values(store.state.tasks).some(
          (t) => t.deletedAt === null && t.parentId === menuTask.id && !isTaskClosed(t.status) && !t.nonCompletable,
        )
      : false,
  );

  let menuTaskInInbox = $derived(
    menuTask ? isInInboxScope(store.state.tasks, menuTask.id) : false,
  );

  let datePresets = $derived(getQuickDatePresets(store.todayYmd, store.createDefaults.quickDateDays));
  let boardDropDateDraft = $state('');

  $effect(() => {
    if (store.pendingBoardDateDrop) {
      boardDropDateDraft = store.pendingBoardDateDrop.suggestedYmd;
    }
  });

  let excludedMoveIds = $derived.by(() => {
    if (moveTaskItem) return [moveTaskItem.id];
    if (store.batchDialogMode === 'move') return [...store.selectedTaskIds];
    return [];
  });

  let moveCandidates = $derived.by(() => {
    if (!moveDialogOpen) return [];
    const needle = moveFilter.trim().toLocaleLowerCase();
    const byParent: Record<string, NonNullable<typeof moveTaskItem>[]> = {};
    const keyOf = (pid: string | null) => pid ?? '__root__';
    for (const t of Object.values(store.state.tasks)) {
      if (t.deletedAt !== null) continue;
      if (excludedMoveIds.some((id) => t.id === id || isDescendant(store.state.tasks, id, t.id))) {
        continue;
      }
      const key = keyOf(t.parentId);
      (byParent[key] ??= []).push(t);
    }
    const list: Array<{ id: string; title: string; depth: number; inInbox: boolean }> = [];
    const walk = (parentId: string | null, depth: number, inInbox: boolean) => {
      const kids = (byParent[keyOf(parentId)] ?? []).sort((a, b) => a.order - b.order);
      for (const k of kids) {
        if (parentId === null && (k.status === 'inbox') !== inInbox) continue;
        const isListTarget = Boolean(k.isList || k.nonCompletable);
        if (isListTarget && (!needle || k.title.toLocaleLowerCase().includes(needle))) {
          list.push({ id: k.id, title: k.title, depth, inInbox });
        }
        walk(k.id, isListTarget ? depth + 1 : depth, inInbox);
      }
    };
    walk(null, 0, false);
    if (!isBatchMove) walk(null, 0, true);
    return list;
  });

  function flattenOutline(nodes: readonly OutlineNode[], depth = 0): Array<{ title: string; depth: number; done: boolean }> {
    const out: Array<{ title: string; depth: number; done: boolean }> = [];
    for (const n of nodes) {
      out.push({ title: n.title, depth, done: n.done });
      if (n.children.length > 0) out.push(...flattenOutline(n.children, depth + 1));
    }
    return out;
  }

  function closeDueDialog(): void {
    store.dueDialogTaskId = null;
    if (store.batchDialogMode === 'due') store.batchDialogMode = null;
  }

  function saveDue(): void {
    if (isBatchDue) {
      if (!dueDateDraft) {
        store.batchSetDue(null, false, true);
      } else if (dueTimeDraft) {
        store.batchSetDue(`${dueDateDraft}T${dueTimeDraft}`, true, false);
      } else {
        store.batchSetDue(dueDateDraft, false, false);
      }
      store.batchDialogMode = null;
      return;
    }
    if (!dueTask) return;
    if (!dueDateDraft) {
      store.patchTask(dueTask.id, { clearDue: true }, '已清除截止日期');
    } else if (dueTimeDraft) {
      store.patchTask(
        dueTask.id,
        { dueAt: `${dueDateDraft}T${dueTimeDraft}`, dueHasTime: true, clearDue: false },
        '更新截止时间',
      );
    } else {
      store.patchTask(
        dueTask.id,
        { dueAt: dueDateDraft, dueHasTime: false, clearDue: false },
        '更新截止日期',
      );
    }
    store.dueDialogTaskId = null;
  }

  function clearDue(): void {
    if (isBatchDue) {
      store.batchSetDue(null, false, true);
      store.batchDialogMode = null;
      return;
    }
    if (!dueTask) return;
    store.patchTask(dueTask.id, { clearDue: true }, '已清除截止日期');
    store.dueDialogTaskId = null;
  }

  function closeMoveDialog(): void {
    store.moveDialogTaskId = null;
    if (store.batchDialogMode === 'move') store.batchDialogMode = null;
  }

  function pickMoveDestination(parentId: string | null, targetScope?: 'active' | 'inbox'): void {
    if (isBatchMove) {
      store.batchMove(parentId);
      store.batchDialogMode = null;
      return;
    }
    if (!moveTaskItem) return;
    const fromInbox = isInInboxScope(store.state.tasks, moveTaskItem.id);
    if (fromInbox && targetScope !== 'inbox' && (parentId === null || !isInInboxScope(store.state.tasks, parentId))) {
      const targetName = parentId ? `「${store.state.tasks[parentId]?.title ?? ''}」` : '待办';
      store.triage(moveTaskItem.id, { parentId }, `已放到${targetName}`);
    } else {
      store.move(moveTaskItem.id, parentId, { targetScope });
    }
    store.moveDialogTaskId = null;
  }

  function toggleMenuGroup(group: 'organize' | 'sort' | 'pin', e: Event): void {
    e.stopPropagation();
    expandedGroup = expandedGroup === group ? null : group;
  }

  function handleMenuGroupKeydown(group: 'organize' | 'sort' | 'pin', e: KeyboardEvent): void {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      expandedGroup = expandedGroup === group ? null : group;
    }
  }
  function addAndAttachTag(): void {
    if (!tagTask) return;
    const newId = store.addTag(quickTagDraft);
    if (newId && !tagTask.tagIds.includes(newId)) {
      store.toggleTaskTag(tagTask.id, newId);
    }
    quickTagDraft = '';
  }

  function currentActiveRows() {
    return store.builtinRoute === 'inbox' && store.zoomTask === null ? store.inboxRows : store.mainRows;
  }

  function currentKeyPrefix() {
    return store.builtinRoute === 'inbox' && store.zoomTask === null ? 'inbox:' : '';
  }
</script>

<!-- Shared row action menu -->
<m3e-menu
  bind:this={taskMenuEl}
  position-x="before"
  position-y="below"
  ontoggle={(e: ToggleEvent) => {
    if (e.newState === 'closed') expandedGroup = null;
  }}
>
  {#if menuTask}
    {#if menuTaskIsList && !(store.rowDisplay.rowActions ?? ['add-child', 'none']).includes('zoom')}
      <m3e-menu-item
        data-tone="list"
        onclick={() => {
          store.zoomInto(menuTask.id);
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="openInFull" size={16} /></span>
        进入清单
      </m3e-menu-item>
    {/if}

    {#if !menuTaskIsClosed && !menuTask.nonCompletable}
      <m3e-menu-item
        data-tone="due"
        onclick={() => {
          store.dueDialogTaskId = menuTask.id;
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="event" size={16} /></span>
        日期…
      </m3e-menu-item>
    {/if}

    {#if !menuTaskIsClosed}
      <m3e-menu-item
        data-tone="priority"
        onclick={() => {
          const anchor = store.taskMenu?.anchor;
          const id = menuTask.id;
          taskMenuEl?.hide();
          if (anchor) store.openPriorityMenu(id, anchor);
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="flag" size={16} /></span>
        优先级…
      </m3e-menu-item>
    {/if}

    <m3e-menu-item
      data-tone="tag"
      onclick={() => {
        store.tagDialogTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <span slot="icon" class="menu-tone-icon"><Icon name="label" size={16} /></span>
      标签…
    </m3e-menu-item>

    {#if !menuTaskIsClosed}
      <m3e-menu-item
        data-tone="pin"
        onclick={() => {
          store.togglePin(menuTask.id);
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name={menuTask.isPinned ? 'keep' : 'keepOutline'} size={16} /></span>
        {menuTask.isPinned ? '取消置顶' : '置顶'}
      </m3e-menu-item>
    {/if}

    {#if menuTaskInInbox}
      <m3e-menu-item
        data-tone="add"
        onclick={() => {
          store.triage(menuTask.id, { parentId: null }, `已放到待办「${menuTask.title}」`);
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="checklist" size={16} /></span>
        放到待办
      </m3e-menu-item>
    {/if}


    {#if menuTaskIsList && menuTaskHasUndoneCompletableChild}
      <m3e-menu-item
        data-tone="done"
        onclick={() => {
          store.finishAllChildren(menuTask.id);
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="doneAll" size={16} /></span>
        完成全部子项
      </m3e-menu-item>
    {/if}

    {#if !menuTask.nonCompletable}
      <m3e-menu-item
        data-tone={menuTaskIsAbandoned ? 'done' : 'sort'}
        onclick={() => {
          store.setAbandoned(menuTask.id, !menuTaskIsAbandoned);
          taskMenuEl?.hide();
        }}
      >
        <span slot="icon" class="menu-tone-icon">
          <Icon name={menuTaskIsAbandoned ? 'restartAlt' : 'stopCircle'} size={16} />
        </span>
        {menuTaskIsAbandoned ? '恢复为待办' : '不再做'}
      </m3e-menu-item>
    {/if}

    <m3e-menu-item
      data-tone="list"
      onclick={() => {
        store.saveTemplateTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <span slot="icon" class="menu-tone-icon"><Icon name="layers" size={16} /></span>
      存为模板…
    </m3e-menu-item>

    <m3e-divider></m3e-divider>

    <div
      class="menu-group-toggle"
      data-tone="move"
      role="button"
      tabindex="0"
      aria-expanded={expandedGroup === 'organize'}
      onclick={(e) => toggleMenuGroup('organize', e)}
      onkeydown={(e) => handleMenuGroupKeydown('organize', e)}
    >
      <span class="menu-tone-icon"><Icon name="driveFileMove" size={16} /></span>
      <span class="menu-group-toggle-label">整理位置</span>
      <span class="menu-group-chevron"><Icon name="chevronRight" size={18} /></span>
    </div>
    {#if expandedGroup === 'organize'}
      <div class="menu-group-children">
        <m3e-menu-item
          data-tone="move"
          onclick={() => {
            store.moveDialogTaskId = menuTask.id;
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="driveFileMove" size={16} /></span>
          移到清单…
        </m3e-menu-item>
        <m3e-menu-item
          data-tone="move"
          onclick={() => {
            store.nudgeSibling(menuTask.id, -1, currentActiveRows());
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="arrowUpward" size={16} /></span>
          上移
        </m3e-menu-item>
        <m3e-menu-item
          data-tone="move"
          onclick={() => {
            store.nudgeSibling(menuTask.id, 1, currentActiveRows());
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="arrowDownward" size={16} /></span>
          下移
        </m3e-menu-item>
        {#if menuTaskCanIndentIntoList}
          <m3e-menu-item
            data-tone="move"
            onclick={() => {
              store.indentTask(menuTask.id, currentActiveRows(), currentKeyPrefix());
              taskMenuEl?.hide();
            }}
          >
            <span slot="icon" class="menu-tone-icon"><Icon name="indentIncrease" size={16} /></span>
            缩进为子项
          </m3e-menu-item>
        {/if}
        {#if menuTask.parentId !== null}
          <m3e-menu-item
            data-tone="move"
            onclick={() => {
              store.outdentTask(menuTask.id);
              taskMenuEl?.hide();
            }}
          >
            <span slot="icon" class="menu-tone-icon"><Icon name="indentDecrease" size={16} /></span>
            移到上一层
          </m3e-menu-item>
        {/if}
        <m3e-menu-item
          data-tone="move"
          onclick={() => {
            store.toggleTaskSelected(menuTask.id, true);
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="selectAll" size={16} /></span>
          多选
        </m3e-menu-item>
      </div>
    {/if}

    {#if menuTaskIsList}
      <div
        class="menu-group-toggle"
        data-tone="sort"
        role="button"
        tabindex="0"
        aria-expanded={expandedGroup === 'sort'}
        onclick={(e) => toggleMenuGroup('sort', e)}
        onkeydown={(e) => handleMenuGroupKeydown('sort', e)}
      >
        <span class="menu-tone-icon"><Icon name="sort" size={16} /></span>
        <span class="menu-group-toggle-label">子项排序</span>
        <span class="menu-group-chevron"><Icon name="chevronRight" size={18} /></span>
      </div>
      {#if expandedGroup === 'sort'}
        <div class="menu-group-children">
          {#each [null, 'manual', 'priority', 'due'] as Array<SortField | null> as sortOpt (sortOpt ?? 'inherit')}
            <m3e-menu-item-radio
              checked={menuTask.childSortOverride === sortOpt}
              onclick={() => {
                store.patchTask(menuTask.id, { childSortOverride: sortOpt });
                taskMenuEl?.hide();
              }}
            >
              {sortOpt === null ? '跟随全局' : SORT_LABELS[sortOpt]}
            </m3e-menu-item-radio>
          {/each}
        </div>
      {/if}
    {/if}

    <div
      class="menu-group-toggle"
      data-tone="nav"
      role="button"
      tabindex="0"
      aria-expanded={expandedGroup === 'pin'}
      onclick={(e) => toggleMenuGroup('pin', e)}
      onkeydown={(e) => handleMenuGroupKeydown('pin', e)}
    >
      <span class="menu-tone-icon"><Icon name="keepOutline" size={16} /></span>
      <span class="menu-group-toggle-label">固定到导航</span>
      <span class="menu-group-chevron"><Icon name="chevronRight" size={18} /></span>
    </div>
    {#if expandedGroup === 'pin'}
      <div class="menu-group-children">
        <m3e-menu-item
          data-tone="nav"
          onclick={() => {
            store.pinEntryToNav('mobile', {
              id: generateId(),
              kind: 'task',
              taskId: menuTask.id,
              label: menuTask.title,
            });
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="keep" size={16} /></span>
          固定到底栏
        </m3e-menu-item>
        <m3e-menu-item
          class="desktop-only-menu-item"
          data-tone="nav"
          onclick={() => {
            store.pinEntryToNav('desktop', {
              id: generateId(),
              kind: 'task',
              taskId: menuTask.id,
              label: menuTask.title,
            });
            taskMenuEl?.hide();
          }}
        >
          <span slot="icon" class="menu-tone-icon"><Icon name="layers" size={16} /></span>
          固定到侧栏
        </m3e-menu-item>
      </div>
    {/if}

    <m3e-divider></m3e-divider>

    <m3e-menu-item
      data-tone="danger"
      onclick={() => {
        store.softDelete(menuTask.id);
        taskMenuEl?.hide();
      }}
    >
      <span slot="icon" class="menu-tone-icon"><Icon name="delete" size={16} /></span>
      移入回收站
    </m3e-menu-item>
  {/if}
</m3e-menu>

<!-- Shared priority menu -->
<m3e-menu bind:this={prioMenuEl} position-x="before" position-y="below">
  {#if activePrioMode === 'batch'}
    {#each EXPLICIT_PRIORITY_OPTIONS as opt (opt.value)}
      <m3e-menu-item
        onclick={() => {
          store.batchSetPriority(opt.value);
          store.batchPriorityMenu = null;
          prioMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name={opt.icon} size={18} />
        {opt.label}
      </m3e-menu-item>
    {/each}
  {:else if prioTask}
    {#each EXPLICIT_PRIORITY_OPTIONS as opt (opt.value)}
      <m3e-menu-item-radio
        checked={prioTask.priority === opt.value}
        onclick={() => {
          store.setTaskPriority(prioTask.id, opt.value);
          store.priorityMenu = null;
          prioMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name={opt.icon} size={18} />
        {opt.label}
      </m3e-menu-item-radio>
    {/each}
  {/if}
</m3e-menu>

<!-- Due date dialog -->
<m3e-dialog
  class="compact-dialog"
  open={dueDialogOpen}
  onclosed={closeDueDialog}
>
  <span slot="header">{isBatchDue ? '批量设置截止日期' : '设置截止日期'}</span>
  {#if dueDialogOpen}
    <div class="dialog-stack">
      <m3e-chip-set>
        {#each datePresets as preset (preset.ymd)}
          <m3e-assist-chip onclick={() => (dueDateDraft = preset.ymd)}>
            {preset.label}
          </m3e-assist-chip>
        {/each}
      </m3e-chip-set>

      <label class="field-group">
        <span>日期</span>
        <input class="native-input" type="date" bind:value={dueDateDraft} />
      </label>

      <label class="field-group">
        <span>时刻（可选，留空表示全天有效）</span>
        <input class="native-input" type="time" bind:value={dueTimeDraft} disabled={!dueDateDraft} />
      </label>

      {#if dueTask && dueTask.dueAt === null && !dueTask.clearDue && dueTask.scheduledAt !== null}
        <span class="trash-meta">当前沿用计划时间；点击「清除」仅移除截止而不改动计划时间。</span>
      {/if}
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={clearDue}>清除</m3e-button>
    <m3e-button variant="text" onclick={closeDueDialog}>取消</m3e-button>
    <m3e-button variant="filled" onclick={saveDue}>保存</m3e-button>
  </div>
</m3e-dialog>

<!-- Tag picker dialog -->
<m3e-dialog
  class="compact-dialog"
  open={tagTask !== null}
  onclosed={() => (store.tagDialogTaskId = null)}
>
  <span slot="header">选择标签</span>
  {#if tagTask}
    <div class="dialog-stack">
      <div class="quick-add compact">
        <div class="quick-add-main">
          <input
            type="text"
            class="bare-input"
            bind:value={quickTagDraft}
            placeholder="新建并附加标签…"
            onkeydown={(e) => {
              if (e.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                addAndAttachTag();
              }
            }}
          />
          <m3e-button variant="tonal" size="extra-small" disabled={!quickTagDraft.trim()} onclick={addAndAttachTag}>
            添加
          </m3e-button>
        </div>
      </div>

      {#if store.tags.length > 0}
        <m3e-filter-chip-set multi>
          {#each store.tags as tag (tag.id)}
            <m3e-filter-chip
              value={tag.id}
              selected={tagTask.tagIds.includes(tag.id)}
              onclick={() => store.toggleTaskTag(tagTask.id, tag.id)}
            >
              {tag.name}
            </m3e-filter-chip>
          {/each}
        </m3e-filter-chip-set>
      {:else}
        <span class="trash-meta">还没有标签，可在上方直接新建。</span>
      {/if}
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="filled" onclick={() => (store.tagDialogTaskId = null)}>完成</m3e-button>
  </div>
</m3e-dialog>

<!-- Move to parent dialog -->
<m3e-dialog
  class="compact-dialog"
  open={moveDialogOpen}
  onclosed={closeMoveDialog}
>
  <span slot="header">{isBatchMove ? '批量移到清单' : '移到清单'}</span>
  {#if moveDialogOpen}
    <div class="dialog-stack">
      <input
        type="text"
        class="native-input"
        bind:value={moveFilter}
        placeholder="搜索清单…"
        aria-label="搜索要放入的清单"
      />
      <div class="target-list">
        <m3e-button variant="text" onclick={() => pickMoveDestination(null, 'active')}>
          <Icon slot="icon" name="checklist" size={17} />
          待办（最外层）
        </m3e-button>
        {#if !isBatchMove}
          <m3e-button variant="text" onclick={() => pickMoveDestination(null, 'inbox')}>
            <Icon slot="icon" name="inbox" size={17} />
            收集箱（最外层）
          </m3e-button>
        {/if}
        <m3e-divider></m3e-divider>
        {#if moveCandidates.length === 0 && !moveFilter.trim()}
          <span class="trash-meta" style="padding: 8px 10px;">还没有清单，点开任意待办开启「设为清单」即可。</span>
        {:else}
          {#each moveCandidates as cand (cand.id)}
            <div style={`padding-inline-start: ${Math.min(cand.depth, 6) * 14}px;`}>
              <m3e-button variant="text" size="small" onclick={() => pickMoveDestination(cand.id)}>
                {cand.title}{cand.inInbox ? '（收集箱）' : ''}
              </m3e-button>
            </div>
          {/each}
        {/if}
      </div>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={closeMoveDialog}>取消</m3e-button>
  </div>
</m3e-dialog>

<!-- Multi-line outline paste dialog -->
<m3e-dialog
  open={store.pendingOutlinePaste !== null}
  onclosed={() => (store.pendingOutlinePaste = null)}
>
  <span slot="header">检测到多行内容</span>
  {#if store.pendingOutlinePaste}
    {@const flat = flattenOutline(store.pendingOutlinePaste.nodes)}
    <div class="dialog-stack">
      <span class="setting-desc">是否按缩进拆分为 {countOutlineNodes(store.pendingOutlinePaste.nodes)} 条待办？</span>
      <div class="outline-preview-box">
        {#each flat as item, idx (idx)}
          <div style={`padding-inline-start: ${item.depth * 16}px;`}>
            {item.done ? '☑ ' : '• '}{item.title}
          </div>
        {/each}
      </div>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.pendingOutlinePaste = null)}>取消</m3e-button>
    <m3e-button variant="outlined" onclick={() => store.pasteOutlineAsSingle()}>作为单条</m3e-button>
    <m3e-button variant="filled" onclick={() => store.confirmOutlinePaste()}>
      拆分创建
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Rename tag dialog -->
<m3e-dialog
  open={renamingTag !== null}
  onclosed={() => (store.renameTagId = null)}
>
  <span slot="header">重命名标签</span>
  {#if renamingTag}
    <div class="dialog-stack">
      <input
        type="text"
        class="native-input"
        bind:value={tagRenameDraft}
        aria-label="标签名称"
        onkeydown={(e) => {
          if (e.isComposing || e.keyCode === 229) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            store.renameTagById(renamingTag.id, tagRenameDraft);
            store.renameTagId = null;
          }
        }}
      />
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.renameTagId = null)}>取消</m3e-button>
    <m3e-button
      variant="filled"
      disabled={!tagRenameDraft.trim()}
      onclick={() => {
        if (renamingTag) store.renameTagById(renamingTag.id, tagRenameDraft);
        store.renameTagId = null;
      }}
    >
      保存
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Destructive confirmation dialog -->
<m3e-dialog
  alert
  open={store.confirmDialog !== null}
  onclosed={() => (store.confirmDialog = null)}
>
  <span slot="header">{store.confirmDialog?.title ?? ''}</span>
  {#if store.confirmDialog}
    <p style="margin: 0;">{store.confirmDialog.message}</p>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.confirmDialog = null)}>取消</m3e-button>
    <m3e-button
      variant="filled"
      onclick={() => {
        const fn = store.confirmDialog?.onConfirm;
        store.confirmDialog = null;
        fn?.();
      }}
    >
      {store.confirmDialog?.confirmLabel ?? '确认'}
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Ambiguous due-bucket board drop date prompt -->
<m3e-dialog
  open={store.pendingBoardDateDrop !== null}
  onclosed={() => (store.pendingBoardDateDrop = null)}
>
  <span slot="header">选择具体截止日期</span>
  <div class="dialog-stack">
    <p class="empty-hint">
      目标列（{store.pendingBoardDateDrop?.bucket ?? ''}）涵盖多天，请选择明确截止日期：
    </p>
    <input class="native-input" type="date" bind:value={boardDropDateDraft} />
  </div>
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.pendingBoardDateDrop = null)}>取消</m3e-button>
    <m3e-button
      variant="filled"
      disabled={!boardDropDateDraft}
      onclick={() => {
        if (boardDropDateDraft) store.confirmPendingBoardDateDrop(boardDropDateDraft);
      }}
    >
      确认
    </m3e-button>
  </div>
</m3e-dialog>

<QuickAddSheet />
<TaskTemplatesDialog />
<TaskDetailDialog />
<PersistentMenuDialog />
<NavEditorDialog />
<OnboardingDialog />
{#if aiController.dialogOpen}
  {#await loadAiDialog() then mod}
    <mod.default />
  {/await}
{/if}
