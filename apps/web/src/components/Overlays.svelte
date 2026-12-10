<script lang="ts">
  import {
    countOutlineNodes,
    isDescendant,
    isInInboxScope,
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
  import QuickAdd from './QuickAdd.svelte';
  import TaskDetailDialog from './TaskDetailDialog.svelte';


  let aiDialogModulePromise: Promise<typeof import('./AiAssistantDialog.svelte')> | null = null;
  const loadAiDialog = () => (aiDialogModulePromise ??= import('./AiAssistantDialog.svelte'));
  let taskMenuEl = $state<M3eMenuElement | null>(null);
  let prioMenuEl = $state<M3eMenuElement | null>(null);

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
      queueMicrotask(() => void taskMenuEl?.show(req.anchor));
    }
  });

  let lastPrioNonce = 0;
  $effect(() => {
    const req = store.priorityMenu;
    if (req && req.nonce !== lastPrioNonce && prioMenuEl) {
      lastPrioNonce = req.nonce;
      queueMicrotask(() => void prioMenuEl?.show(req.anchor));
    }
  });

  $effect(() => {
    if (dueTask) {
      const resolved = resolveDue(dueTask);
      dueDateDraft = resolved ? resolved.value.slice(0, 10) : '';
      dueTimeDraft = resolved && resolved.hasTime && resolved.value.length >= 16 ? resolved.value.slice(11, 16) : '';
    }
  });

  $effect(() => {
    if (moveTaskItem) moveFilter = '';
  });

  $effect(() => {
    if (tagTask) quickTagDraft = '';
  });

  $effect(() => {
    if (renamingTag) tagRenameDraft = renamingTag.name;
  });

  let menuTaskHasUndoneChild = $derived(
    menuTask
      ? Object.values(store.state.tasks).some(
          (t) => t.deletedAt === null && t.parentId === menuTask.id && t.status !== 'done',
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

  let moveCandidates = $derived.by(() => {
    if (!moveTaskItem) return [];
    const needle = moveFilter.trim().toLocaleLowerCase();
    const byParent: Record<string, typeof moveTaskItem[]> = {};
    const keyOf = (pid: string | null) => pid ?? '__root__';
    for (const t of Object.values(store.state.tasks)) {
      if (t.deletedAt !== null) continue;
      if (t.id === moveTaskItem.id || isDescendant(store.state.tasks, moveTaskItem.id, t.id)) continue;
      const key = keyOf(t.parentId);
      (byParent[key] ??= []).push(t);
    }
    const list: Array<{ id: string; title: string; depth: number; inInbox: boolean }> = [];
    const walk = (parentId: string | null, depth: number, inInbox: boolean) => {
      const kids = (byParent[keyOf(parentId)] ?? []).sort((a, b) => a.order - b.order);
      for (const k of kids) {
        if (parentId === null && (k.status === 'inbox') !== inInbox) continue;
        if (!needle || k.title.toLocaleLowerCase().includes(needle)) {
          list.push({ id: k.id, title: k.title, depth, inInbox });
        }
        walk(k.id, depth + 1, inInbox);
      }
    };
    walk(null, 0, false);
    walk(null, 0, true);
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

  function saveDue(): void {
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
    if (!dueTask) return;
    store.patchTask(dueTask.id, { clearDue: true }, '已清除截止日期');
    store.dueDialogTaskId = null;
  }

  function pickMoveDestination(parentId: string | null, targetScope?: 'active' | 'inbox'): void {
    if (!moveTaskItem) return;
    const fromInbox = isInInboxScope(store.state.tasks, moveTaskItem.id);
    if (fromInbox && targetScope !== 'inbox' && (parentId === null || !isInInboxScope(store.state.tasks, parentId))) {
      const targetName = parentId ? `「${store.state.tasks[parentId]?.title ?? ''}」` : '待办主树';
      store.triage(moveTaskItem.id, { parentId }, `已归入${targetName}`);
    } else {
      store.move(moveTaskItem.id, parentId, { targetScope });
    }
    store.moveDialogTaskId = null;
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

  function currentContext() {
    return store.builtinRoute === 'inbox' && store.zoomTask === null ? 'inbox' : 'main';
  }
</script>

<!-- Shared row action menu -->
<m3e-menu bind:this={taskMenuEl} position-x="before" position-y="below">
  {#if menuTask}
    <m3e-menu-item
      onclick={() => {
        store.detailTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="notes" size={18} />
      详情 / 计划 / 备注…
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.startAddChild(menuTask.id, currentContext());
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="subdirectory" size={18} />
      添加子项
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.editingRowKey = `${currentKeyPrefix()}${menuTask.id}`;
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="edit" size={18} />
      重命名
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.zoomInto(menuTask.id);
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="openInFull" size={18} />
      进入此项 (Zoom-in)
    </m3e-menu-item>

    <m3e-divider></m3e-divider>

    <m3e-menu-item
      onclick={() => {
        store.togglePin(menuTask.id);
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name={menuTask.isPinned ? 'keep' : 'keepOutline'} size={18} />
      {menuTask.isPinned ? '取消置顶' : '置顶'}
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.toggleFocus(menuTask.id);
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name={menuTask.isFocused ? 'wbSunny' : 'wbSunnyOutline'} size={18} />
      {menuTask.isFocused ? '移出今日焦点' : '加入今日焦点'}
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        const anchor = store.taskMenu?.anchor;
        const id = menuTask.id;
        taskMenuEl?.hide();
        if (anchor) store.openPriorityMenu(id, anchor);
      }}
    >
      <Icon slot="icon" name="flag" size={18} />
      优先级…
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.dueDialogTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="event" size={18} />
      截止日期…
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.tagDialogTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="label" size={18} />
      标签…
    </m3e-menu-item>

    {#if menuTask.recurrence !== null && menuTask.status !== 'done'}
      <m3e-menu-item
        onclick={() => {
          store.toggleDone(menuTask.id, { stopRecurrence: true });
          taskMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name="stopCircle" size={18} />
        停止重复并完成
      </m3e-menu-item>
    {/if}

    <m3e-menu-item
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
      <Icon slot="icon" name="keep" size={18} />
      固定到桌面侧栏
    </m3e-menu-item>

    <m3e-menu-item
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
      <Icon slot="icon" name="keep" size={18} />
      固定到移动底栏
    </m3e-menu-item>

    <m3e-divider></m3e-divider>

    {#if menuTaskInInbox}
      <m3e-menu-item
        onclick={() => {
          store.triage(menuTask.id, { parentId: null }, `已移入待办主树「${menuTask.title}」`);
          taskMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name="checklist" size={18} />
        移入待办主树
      </m3e-menu-item>
    {/if}

    <m3e-menu-item
      onclick={() => {
        store.moveDialogTaskId = menuTask.id;
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="driveFileMove" size={18} />
      移动到父级…
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.nudgeSibling(menuTask.id, -1, currentActiveRows());
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="arrowUpward" size={18} />
      上移
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.nudgeSibling(menuTask.id, 1, currentActiveRows());
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="arrowDownward" size={18} />
      下移
    </m3e-menu-item>

    <m3e-menu-item
      onclick={() => {
        store.indentTask(menuTask.id, currentActiveRows(), currentKeyPrefix());
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="indentIncrease" size={18} />
      缩进为子项
    </m3e-menu-item>

    {#if menuTask.parentId !== null}
      <m3e-menu-item
        onclick={() => {
          store.outdentTask(menuTask.id);
          taskMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name="indentDecrease" size={18} />
        升级为同级
      </m3e-menu-item>
    {/if}

    <m3e-divider></m3e-divider>

    {#each [null, 'manual', 'priority', 'due'] as Array<SortField | null> as sortOpt (sortOpt ?? 'inherit')}
      <m3e-menu-item-radio
        checked={menuTask.childSortOverride === sortOpt}
        onclick={() => {
          store.patchTask(menuTask.id, { childSortOverride: sortOpt });
          taskMenuEl?.hide();
        }}
      >
        子项排序：{sortOpt === null ? '继承默认' : SORT_LABELS[sortOpt]}
      </m3e-menu-item-radio>
    {/each}

    {#if menuTaskHasUndoneChild}
      <m3e-divider></m3e-divider>
      <m3e-menu-item
        onclick={() => {
          store.finishAllChildren(menuTask.id);
          taskMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name="doneAll" size={18} />
        完成全部子项
      </m3e-menu-item>
    {/if}

    <m3e-divider></m3e-divider>

    <m3e-menu-item
      onclick={() => {
        store.softDelete(menuTask.id);
        taskMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="delete" size={18} />
      移入回收站
    </m3e-menu-item>
  {/if}
</m3e-menu>

<!-- Shared priority menu -->
<m3e-menu bind:this={prioMenuEl} position-x="before" position-y="below">
  {#if prioTask}
    {#each EXPLICIT_PRIORITY_OPTIONS as opt (opt.value)}
      <m3e-menu-item-radio
        checked={prioTask.priority === opt.value}
        onclick={() => {
          store.setTaskPriority(prioTask.id, opt.value);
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
  open={dueTask !== null}
  onclosed={() => (store.dueDialogTaskId = null)}
>
  <span slot="header">设置截止日期</span>
  {#if dueTask}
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

      {#if dueTask.dueAt === null && !dueTask.clearDue && dueTask.scheduledAt !== null}
        <span class="trash-meta">当前沿用计划时间；点击「清除」仅移除截止而不改动计划时间。</span>
      {/if}
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={clearDue}>清除</m3e-button>
    <m3e-button variant="text" onclick={() => (store.dueDialogTaskId = null)}>取消</m3e-button>
    <m3e-button variant="filled" onclick={saveDue}>保存</m3e-button>
  </div>
</m3e-dialog>

<!-- Tag picker dialog -->
<m3e-dialog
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
  open={moveTaskItem !== null}
  onclosed={() => (store.moveDialogTaskId = null)}
>
  <span slot="header">移动到…</span>
  {#if moveTaskItem}
    <div class="dialog-stack">
      <input
        type="text"
        class="native-input"
        bind:value={moveFilter}
        placeholder="筛选目标父级…"
        aria-label="筛选目标父级"
      />
      <div class="target-list">
        <m3e-button variant="text" onclick={() => pickMoveDestination(null, 'active')}>
          <Icon slot="icon" name="checklist" size={17} />
          待办主树（顶层）
        </m3e-button>
        <m3e-button variant="text" onclick={() => pickMoveDestination(null, 'inbox')}>
          <Icon slot="icon" name="inbox" size={17} />
          收集箱（顶层）
        </m3e-button>
        <m3e-divider></m3e-divider>
        {#each moveCandidates as cand (cand.id)}
          <div style={`padding-inline-start: ${Math.min(cand.depth, 6) * 14}px;`}>
            <m3e-button variant="text" size="small" onclick={() => pickMoveDestination(cand.id)}>
              {cand.title}{cand.inInbox ? '（收集箱）' : ''}
            </m3e-button>
          </div>
        {/each}
      </div>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.moveDialogTaskId = null)}>取消</m3e-button>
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

<!-- Global quick add dialog (triggered from persistent menu / nav) -->
<m3e-dialog
  open={store.globalQuickAddOpen}
  onclosed={() => (store.globalQuickAddOpen = false)}
>
  <span slot="header">
    快速添加（默认写入{store.createDefaults.defaultDestination === 'inbox' ? '收集箱' : '待办主树'}）
  </span>
  {#if store.globalQuickAddOpen}
    <div class="dialog-stack">
      <QuickAdd
        status={store.createDefaults.defaultDestination}
        autofocus
        placeholder="输入待办（支持 @明天 !高 #标签）…"
        onCancel={() => (store.globalQuickAddOpen = false)}
      />
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.globalQuickAddOpen = false)}>关闭</m3e-button>
  </div>
</m3e-dialog>

<TaskDetailDialog />
<PersistentMenuDialog />
<NavEditorDialog />

{#if aiController.dialogOpen}
  {#await loadAiDialog() then mod}
    <mod.default />
  {/await}
{/if}
