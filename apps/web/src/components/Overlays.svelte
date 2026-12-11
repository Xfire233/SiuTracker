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
  let expandedGroup = $state<'sort' | 'pin' | null>(null);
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
    const menu = taskMenuEl;
    if (!menu) return;
    if (!req) {
      if (menu.isOpen) menu.hide(true);
      return;
    }
    if (req.nonce === lastTaskNonce) return;
    lastTaskNonce = req.nonce;
    expandedGroup = null;
    const releaseBounds = bindTaskMenuBounds(menu);
    queueMicrotask(async () => {
      if (store.taskMenu?.nonce !== req.nonce) return;
      await menu.show(req.anchor);
      menu.scrollTop = 0;
    });
    return releaseBounds;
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
  let menuChildren = $derived.by(() => {
    if (!menuTask) return 'none';
    let hasChildren = false;
    const tasks = store.state.tasks;
    for (const id in tasks) {
      const child = tasks[id];
      if (!child || child.deletedAt !== null || child.parentId !== menuTask.id) continue;
      if (!isTaskClosed(child.status) && !child.nonCompletable) return 'actionable';
      hasChildren = true;
    }
    return hasChildren ? 'present' : 'none';
  });
  let menuTaskIsList = $derived(Boolean(menuTask?.isList || menuTask?.nonCompletable || menuChildren !== 'none'));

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

  function bindTaskMenuBounds(menu: M3eMenuElement): () => void {
    const viewport = window.visualViewport;
    const updateViewport = () => {
      const top = viewport?.pageTop ?? window.scrollY;
      const height = viewport?.height ?? document.documentElement.clientHeight;
      menu.style.setProperty('--task-menu-viewport-top', `${top}px`);
      menu.style.setProperty('--task-menu-viewport-bottom', `${top + height}px`);
    };
    // m3e flips above/below and recalculates on resize, but shifts only horizontally.
    // Its inline top remains the anchor preference; CSS clamps that position using the current menu height.
    let lastTop = '';
    const updateAnchor = () => {
      const top = menu.style.top;
      if (lastTop === top) return;
      lastTop = top;
      menu.style.setProperty('--task-menu-anchor-top', top);
    };
    const positionObserver = new MutationObserver(updateAnchor);
    positionObserver.observe(menu, { attributes: true, attributeFilter: ['style'] });
    updateViewport();
    updateAnchor();
    window.addEventListener('resize', updateViewport);
    window.addEventListener('scroll', updateViewport, { passive: true });
    viewport?.addEventListener('resize', updateViewport);
    viewport?.addEventListener('scroll', updateViewport, { passive: true });
    return () => {
      positionObserver.disconnect();
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('scroll', updateViewport);
      viewport?.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('scroll', updateViewport);
    };
  }

  function toggleMenuGroup(group: 'sort' | 'pin', e: Event): void {
    // Keep this menu open instead of taking the usual m3e-menu-item auto-close path.
    e.preventDefault();
    expandedGroup = expandedGroup === group ? null : group;
  }

  function addAndAttachTag(): void {
    if (!tagTask) return;
    const newId = store.addTag(quickTagDraft);
    if (newId && !tagTask.tagIds.includes(newId)) {
      store.toggleTaskTag(tagTask.id, newId);
    }
    quickTagDraft = '';
  }

  function toggleTaskList(): void {
    if (!menuTask || menuChildren !== 'none') return;
    store.patchTask(
      menuTask.id,
      menuTaskIsList ? { isList: false, nonCompletable: false } : { isList: true },
      menuTaskIsList ? '已取消清单' : '已设为清单',
      true,
    );
  }
</script>

<!-- Shared row action menu -->
<m3e-menu
  bind:this={taskMenuEl}
  class="task-overflow"
  position-x="before"
  position-y="below"
  onkeydown={(e: KeyboardEvent) => e.stopPropagation()}
  ontoggle={(e: ToggleEvent) => {
    if (e.newState === 'closed' && !taskMenuEl?.isOpen) {
      store.taskMenu = null;
      expandedGroup = null;
    }
  }}
>
  {#if menuTask}
    <m3e-menu-item onclick={() => (store.detailTaskId = menuTask.id)}>
      <Icon slot="icon" name="edit" size={16} />
      查看详情
    </m3e-menu-item>

    {#if menuTask.status !== 'done'}
      <m3e-menu-item
        data-tone="list"
        disabled={menuChildren !== 'none'}
        title={menuChildren !== 'none' ? '请先移走或删除子项后再取消清单' : ''}
        onclick={toggleTaskList}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="checklist" size={16} /></span>
        {menuTaskIsList ? '取消清单' : '设为清单'}
      </m3e-menu-item>
    {/if}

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

    {#if menuChildren === 'actionable'}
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

    <m3e-menu-item data-tone="move" onclick={() => store.toggleTaskSelected(menuTask.id, true)}>
      <span slot="icon" class="menu-tone-icon"><Icon name="selectAll" size={16} /></span>
      多选
    </m3e-menu-item>

    {#if menuTaskIsList}
      <m3e-menu-item
        data-tone="sort"
        aria-expanded={expandedGroup === 'sort'}
        onclickcapture={(e: MouseEvent) => toggleMenuGroup('sort', e)}
      >
        <span slot="icon" class="menu-tone-icon"><Icon name="sort" size={16} /></span>
        子项排序
        <Icon slot="trailing-icon" name={expandedGroup === 'sort' ? 'expandMore' : 'chevronRight'} size={18} />
      </m3e-menu-item>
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

    <m3e-menu-item data-tone="nav" aria-expanded={expandedGroup === 'pin'} onclickcapture={(e: MouseEvent) => toggleMenuGroup('pin', e)}>
      <span slot="icon" class="menu-tone-icon"><Icon name="keepOutline" size={16} /></span>
      固定到导航
      <Icon slot="trailing-icon" name={expandedGroup === 'pin' ? 'expandMore' : 'chevronRight'} size={18} />
    </m3e-menu-item>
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
          <span class="trash-meta" style="padding: 8px 10px;">还没有清单，可以在待办的更多操作里选择「设为清单」。</span>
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

<style>
  .task-overflow {
    --_menu-top: calc(var(--task-menu-viewport-top, 0px) + max(8px, env(safe-area-inset-top, 0px)));
    --_menu-bottom: calc(var(--task-menu-viewport-bottom, 100dvh) - max(8px, env(safe-area-inset-bottom, 0px)));
    --m3e-menu-container-max-height: min(520px, calc(var(--_menu-bottom) - var(--_menu-top)));
    max-height: var(--m3e-menu-container-max-height);
    overscroll-behavior-y: contain;
    translate: 0 clamp(
      calc(var(--_menu-top) - var(--task-menu-anchor-top, 0px)),
      0px,
      calc(var(--_menu-bottom) - var(--task-menu-anchor-top, 0px) - 100%)
    );
  }
</style>
