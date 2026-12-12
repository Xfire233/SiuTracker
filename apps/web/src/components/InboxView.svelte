<script lang="ts">
  import { resolveDue, resolveEffectivePriority } from '@siutracker/core';
  import { formatDueLabel } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TreeList from './TreeList.svelte';

  let currentItem = $derived(store.inboxMode === 'process' ? store.inboxQueue[0] ?? null : null);
  let sourceTitle = $state('');
  let editingTitle = $state('');
  let lastItemId = $state<string | null>(null);

  $effect(() => {
    const id = currentItem?.id ?? null;
    if (id !== lastItemId || (editingTitle === sourceTitle && (currentItem?.title ?? '') !== sourceTitle)) {
      lastItemId = id;
      sourceTitle = currentItem?.title ?? '';
      editingTitle = sourceTitle;
    }
  });

  let directChildren = $derived(
    currentItem
      ? [...(store.treeIndex.childrenByParent.get(currentItem.id) ?? [])]
          .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      : [],
  );

  let recentChips = $derived.by(() => {
    const chips: Array<{ key: string; kind: 'parent' | 'tag'; id: string; label: string }> = [];
    for (const target of store.state.viewConfig.recentTargets) {
      if (target.kind === 'parent') {
        const p = store.state.tasks[target.id];
        if (p && p.deletedAt === null && p.status === 'active' && Boolean(p.isList || p.nonCompletable) && p.id !== currentItem?.id) {
          chips.push({ key: `p:${p.id}`, kind: 'parent', id: p.id, label: p.title });
        }
      } else {
        const tag = store.state.tags[target.id];
        if (tag && tag.deletedAt === null) {
          chips.push({ key: `t:${tag.id}`, kind: 'tag', id: tag.id, label: `#${tag.name}` });
        }
      }
      if (chips.length >= 5) break;
    }
    return chips;
  });

  function commitTitle(): void {
    if (!currentItem) return;
    const trimmed = editingTitle.trim();
    if (currentItem.id !== lastItemId || currentItem.title !== sourceTitle) {
      editingTitle = currentItem.title;
      sourceTitle = currentItem.title;
      return;
    }
    if (trimmed && trimmed !== currentItem.title) {
      sourceTitle = trimmed;
      store.patchTask(currentItem.id, { title: trimmed }, '重命名');
    } else {
      editingTitle = currentItem.title;
    }
  }
</script>

{#if store.inboxMode === 'list'}
  <div class="inline-quick-add-desktop">
    <QuickAdd
      status="inbox"
      placeholder="快速记下想法，回车继续，点开详情可设为清单…"
    />
  </div>

  {#if store.inboxRows.length > 0}
    <TreeList
      rows={store.inboxRows}
      context="inbox"
      keyPrefix="inbox:"
      footerAddLabel="记一条到收集箱"
      onFooterAdd={() => store.openQuickAdd({ parentId: null, status: 'inbox' })}
    />
  {:else}
    <div class="empty-state">
      <Icon name="inbox" size={32} />
      <p class="empty-title">收集箱已清空</p>
      <p class="empty-hint">先随手记在这里，有空再点右下角「开始整理」一条条放好。</p>
      <m3e-button
        variant="tonal"
        size="small"
        onclick={() => store.openQuickAdd({ parentId: null, status: 'inbox' })}
      >
        <Icon slot="icon" name="add" size={18} />
        记一条到收集箱
      </m3e-button>
    </div>
  {/if}
{:else if currentItem}
  {@const prio = resolveEffectivePriority(currentItem.id, store.state.tasks, store.treeIndex.priorityMemo)}
  {@const due = resolveDue(currentItem)}
  <div class="triage-shell">
    <div class="triage-progress">
      <span role="status">{store.taskDisplayMatches ? '符合筛选 · ' : ''}剩余 {store.inboxQueue.length} 条待整理</span>
      <m3e-button variant="text" size="extra-small" onclick={() => store.setInboxMode('list')}>
        返回列表
      </m3e-button>
    </div>

    <m3e-card variant="outlined" class="triage-card">
      <div class="triage-card-body">
        <input
          type="text"
          class="bare-input triage-title"
          bind:value={editingTitle}
          aria-label="收集箱条目标题"
          onblur={commitTitle}
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
        />

        {#if directChildren.length > 0}
          <div class="triage-sublist">
            {#each directChildren as child (child.id)}
              <div class="triage-subitem" class:done={child.status === 'done'}>
                <Icon name={child.status === 'done' ? 'check' : 'subdirectory'} size={15} />
                <span>{child.title}</span>
              </div>
            {/each}
          </div>
        {/if}

        <m3e-chip-set>
          <m3e-assist-chip
            onclick={(e: MouseEvent) => store.openPriorityMenu(currentItem.id, e.currentTarget as HTMLElement)}
          >
            <Icon slot="icon" name={prio.value === 'none' ? 'flag' : EFFECTIVE_PRIORITY_META[prio.value].icon} size={16} />
            {prio.value === 'none' ? '优先级' : EFFECTIVE_PRIORITY_META[prio.value].label}
          </m3e-assist-chip>

          {#if !currentItem.nonCompletable}
          <m3e-assist-chip onclick={() => (store.dueDialogTaskId = currentItem.id)}>
            <Icon slot="icon" name="event" size={16} />
            {due ? formatDueLabel(due, store.todayYmd) : '截止日期'}
          </m3e-assist-chip>
          {/if}

          <m3e-assist-chip onclick={() => (store.tagDialogTaskId = currentItem.id)}>
            <Icon slot="icon" name="label" size={16} />
            {currentItem.tagIds.length > 0 ? `标签 (${currentItem.tagIds.length})` : '标签'}
          </m3e-assist-chip>

          {#if !currentItem.nonCompletable}
          <m3e-assist-chip onclick={() => store.toggleFocus(currentItem.id)}>
            <Icon slot="icon" name={currentItem.isFocused ? 'star' : 'starOutline'} size={16} />
            {currentItem.isFocused ? '已设焦点' : '今日焦点'}
          </m3e-assist-chip>
          {/if}

          <m3e-assist-chip onclick={() => (store.detailTaskId = currentItem.id)}>
            <Icon slot="icon" name="notes" size={16} />
            详情 / 计划
          </m3e-assist-chip>
        </m3e-chip-set>

        {#if recentChips.length > 0}
          <div>
            <div class="triage-group-label">最近常用目标（点击即归类）</div>
            <m3e-chip-set>
              {#each recentChips as chip (chip.key)}
                <m3e-assist-chip
                  onclick={() => {
                    if (chip.kind === 'parent') {
                      store.triage(currentItem.id, { parentId: chip.id }, `已归入「${chip.label}」`);
                    } else {
                      store.triage(currentItem.id, { parentId: null, addTagId: chip.id }, `已放到待办并加上 ${chip.label}`);
                    }
                  }}
                >
                  <Icon slot="icon" name={chip.kind === 'parent' ? 'driveFileMove' : 'label'} size={16} />
                  {chip.label}
                </m3e-assist-chip>
              {/each}
            </m3e-chip-set>
          </div>
        {/if}

        <m3e-divider></m3e-divider>

        <div class="triage-actions">
          <m3e-button
            variant="filled"
            size="small"
            onclick={() => store.triage(currentItem.id, { parentId: null }, `已放到待办「${currentItem.title}」`)}
          >
            <Icon slot="icon" name="checklist" size={18} />
            放到待办
          </m3e-button>

          <m3e-button variant="tonal" size="small" onclick={() => (store.moveDialogTaskId = currentItem.id)}>
            <Icon slot="icon" name="driveFileMove" size={18} />
            放进清单
          </m3e-button>

          {#if !currentItem.nonCompletable}
          <m3e-button variant="outlined" size="small" onclick={() => store.toggleDone(currentItem.id)}>
            <Icon slot="icon" name="check" size={18} />
            已完成
          </m3e-button>
          {/if}

          <m3e-button variant="text" size="small" onclick={() => store.skipInboxTask(currentItem.id)}>
            <Icon slot="icon" name="skipNext" size={18} />
            跳过
          </m3e-button>

          <m3e-button class="triage-delete" variant="text" size="small" onclick={() => store.softDelete(currentItem.id)}>
            <Icon slot="icon" name="delete" size={18} />
            删除
          </m3e-button>
        </div>
      </div>
    </m3e-card>
  </div>
{:else}
  <div class="empty-state">
    <Icon name="check" size={34} />
    {#if store.inboxSkippedIds.length > 0}
      <p class="empty-title">本轮整理结束</p>
      <p class="empty-hint">跳过的待办仍在收集箱。</p>
      <m3e-button variant="tonal" size="small" onclick={() => store.setInboxMode('process')}>
        继续整理
      </m3e-button>
    {:else}
      <p class="empty-title">{store.taskDisplayMatches ? '筛选结果已整理完' : '全部整理完成'}</p>
    {/if}
    <m3e-button variant="text" size="small" onclick={() => store.setInboxMode('list')}>返回收集箱</m3e-button>
    <m3e-button variant="tonal" size="small" onclick={() => store.navigate('tasks')}>
      回到待办
    </m3e-button>
  </div>
{/if}
