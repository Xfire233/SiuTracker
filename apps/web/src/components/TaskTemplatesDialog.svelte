<script lang="ts">
  import { isInInboxScope, isTaskClosed, type Task, type TaskTemplateNode } from '@siutracker/core';
  import { formatShortDate } from '../lib/dateFormat';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  function countNodes(node: TaskTemplateNode): number {
    let total = 1;
    for (const child of node.children) {
      total += countNodes(child);
    }
    return total;
  }

  let saveSourceTask = $derived(
    store.saveTemplateTaskId && store.state.tasks[store.saveTemplateTaskId]?.deletedAt === null
      ? store.state.tasks[store.saveTemplateTaskId]!
      : null,
  );

  let templateName = $state('');
  let lastSaveTaskId: string | null = null;
  $effect(() => {
    const id = store.saveTemplateTaskId;
    if (id !== null && id !== lastSaveTaskId) {
      const task = store.state.tasks[id];
      templateName = task && task.deletedAt === null ? task.title : '';
    } else if (id === null) {
      templateName = '';
    }
    lastSaveTaskId = id;
  });

  function submitSaveTemplate(): void {
    if (!saveSourceTask || !templateName.trim()) return;
    store.saveTaskAsTemplate(saveSourceTask.id, templateName);
  }

  function encodeTarget(target: { parentId: string | null; status: 'inbox' | 'active' } | null): string {
    if (target?.parentId) {
      const parent = store.state.tasks[target.parentId];
      if (parent && parent.deletedAt === null) {
        return `parent:${parent.id}`;
      }
    }
    const status = target?.status ?? store.createDefaults.defaultDestination;
    return status === 'inbox' ? 'root:inbox' : 'root:active';
  }

  function parseTarget(value: string): { parentId: string | null; status: 'inbox' | 'active' } {
    if (value.startsWith('parent:')) {
      const parentId = value.slice('parent:'.length);
      const parent = store.state.tasks[parentId];
      if (parent && parent.deletedAt === null) {
        return {
          parentId,
          status: isInInboxScope(store.state.tasks, parentId) ? 'inbox' : 'active',
        };
      }
    }
    return {
      parentId: null,
      status: value === 'root:inbox' ? 'inbox' : 'active',
    };
  }

  let targetValue = $state('root:active');
  let wasTemplatesOpen = false;
  $effect(() => {
    if (store.templatesDialogOpen && !wasTemplatesOpen) {
      targetValue = encodeTarget(store.templatesDialogTarget);
    }
    wasTemplatesOpen = store.templatesDialogOpen;
  });

  let listTargets = $derived.by(() => {
    if (!store.templatesDialogOpen) {
      return [] as Array<{ id: string; title: string; depth: number; inInbox: boolean }>;
    }
    const byParent: Record<string, Task[]> = {};
    const keyOf = (pid: string | null) => pid ?? '__root__';
    for (const t of Object.values(store.state.tasks)) {
      if (t.deletedAt !== null || isTaskClosed(t.status)) continue;
      const key = keyOf(t.parentId);
      (byParent[key] ??= []).push(t);
    }
    const out: Array<{ id: string; title: string; depth: number; inInbox: boolean }> = [];
    const seen: Record<string, true> = {};
    const walk = (parentId: string | null, depth: number, inInbox: boolean) => {
      const kids = (byParent[keyOf(parentId)] ?? []).sort(
        (a, b) => a.order - b.order || a.id.localeCompare(b.id),
      );
      for (const k of kids) {
        if (parentId === null && (k.status === 'inbox') !== inInbox) continue;
        const isDeclaredList = Boolean(k.isList || k.nonCompletable);
        if (isDeclaredList) {
          seen[k.id] = true;
          out.push({ id: k.id, title: k.title, depth, inInbox });
        }
        walk(k.id, isDeclaredList ? depth + 1 : depth, inInbox);
      }
    };
    walk(null, 0, false);
    walk(null, 0, true);

    const presetParentId = store.templatesDialogTarget?.parentId;
    if (presetParentId && !seen[presetParentId]) {
      const presetTask = store.state.tasks[presetParentId];
      if (presetTask && presetTask.deletedAt === null) {
        out.unshift({
          id: presetTask.id,
          title: presetTask.title,
          depth: 0,
          inInbox: isInInboxScope(store.state.tasks, presetTask.id),
        });
      }
    }
    return out;
  });
</script>

<!-- Dialog 1: Save task subtree as template -->
<m3e-dialog
  class="compact-dialog"
  open={store.saveTemplateTaskId !== null}
  onclosed={() => (store.saveTemplateTaskId = null)}
>
  <span slot="header">存为模板</span>
  {#if saveSourceTask}
    <div class="dialog-stack">
      <p class="setting-desc" style="margin: 0;">
        会连同下面所有子待办、优先级、标签和重复规则一起保存为模板，之后可随时一键复制。
      </p>
      <label class="field-group">
        <span>模板名称</span>
        <input
          type="text"
          class="native-input"
          bind:value={templateName}
          placeholder="输入模板名称…"
          aria-label="模板名称"
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              submitSaveTemplate();
            }
          }}
        />
      </label>
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.saveTemplateTaskId = null)}>取消</m3e-button>
    <m3e-button
      variant="filled"
      disabled={!saveSourceTask || !templateName.trim()}
      onclick={submitSaveTemplate}
    >
      保存模板
    </m3e-button>
  </div>
</m3e-dialog>

<!-- Dialog 2: Create tasks from saved templates -->
<m3e-dialog
  class="compact-dialog"
  open={store.templatesDialogOpen}
  onclosed={() => {
    store.templatesDialogOpen = false;
    store.templatesDialogTarget = null;
  }}
>
  <span slot="header">从模板新建</span>
  {#if store.templatesDialogOpen}
    <div class="dialog-stack">
      <label class="field-group">
        <span>创建到</span>
        <select class="native-input task-tpl-target" aria-label="导入位置" bind:value={targetValue}>
          <option value="root:active">待办（最外层）</option>
          <option value="root:inbox">收集箱（最外层）</option>
          {#each listTargets as item (item.id)}
            <option value={`parent:${item.id}`}>
              {'　'.repeat(Math.min(item.depth, 4))}{item.title}{item.inInbox ? '（收集箱）' : ''}
            </option>
          {/each}
        </select>
      </label>

      {#if store.taskTemplates.length === 0}
        <div class="empty-state" style="padding: 18px 10px;">
          <Icon name="layers" size={28} />
          <p class="empty-hint" style="margin: 6px 0 0;">
            还没有保存任何模板。在任意待办或清单右侧点「⋮ → 存为模板…」，就能把出差打包、发版检查这类常用清单存下来反复用。
          </p>
        </div>
      {:else}
        <div class="task-tpl-list">
          {#each store.taskTemplates as tpl (tpl.id)}
            <div class="task-tpl-item">
              <div class="setting-copy">
                <span class="setting-label">{tpl.name}</span>
                <span class="task-tpl-meta">
                  共 {countNodes(tpl.root)} 项
                  {#if tpl.createdAt}
                    · {formatShortDate(tpl.createdAt.slice(0, 10), store.todayYmd)}
                  {/if}
                </span>
              </div>
              <div class="section-heading-actions">
                <m3e-button
                  variant="tonal"
                  size="extra-small"
                  onclick={() => store.applyTaskTemplate(tpl.id, parseTarget(targetValue))}
                >
                  使用
                </m3e-button>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  onclick={() => store.removeTaskTemplate(tpl.id)}
                >
                  删除
                </m3e-button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.templatesDialogOpen = false)}>关闭</m3e-button>
  </div>
</m3e-dialog>
