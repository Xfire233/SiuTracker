<script lang="ts">
  import { isInInboxScope, type TaskTemplateNode } from '@siutracker/core';
  import { formatShortDate } from '../lib/dateFormat';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let { listTargets }: {
    listTargets: { id: string; title: string; depth: number; inInbox: boolean }[];
  } = $props();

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

  let templateName = $state(store.saveTemplateTaskId ? store.getTaskById(store.saveTemplateTaskId)?.title ?? '' : '');
  let composing = false;
  let applyError = $state('');

  function submitSaveTemplate(): void {
    if (composing || !saveSourceTask || !templateName.trim()) return;
    store.saveTaskAsTemplate(saveSourceTask.id, templateName);
  }

  const target = store.templatesDialogTarget;
  const originalParentId = target?.parentId;
  let targetValue = $state(originalParentId
    ? `parent:${originalParentId}` : `root:${target?.status ?? store.createDefaults.defaultDestination}`);
  let selectedParentId = $derived(targetValue.startsWith('parent:') ? targetValue.slice(7) : null);
  let missingTarget = $derived(Boolean(selectedParentId && !store.getTaskById(selectedParentId)));
  let extraTarget = $derived(originalParentId && !listTargets.some((item) => item.id === originalParentId)
    ? store.getTaskById(originalParentId) : null);

  function closeTemplates(): void {
    store.templatesDialogOpen = false;
    store.templatesDialogTarget = null;
  }

  function applyTemplate(templateId: string): void {
    if (!store.templatesDialogOpen || missingTarget) return;
    const inbox = selectedParentId
      ? isInInboxScope(store.state.tasks, selectedParentId) : targetValue === 'root:inbox';
    if (!store.applyTaskTemplate(templateId, { parentId: selectedParentId, status: inbox ? 'inbox' : 'active' })) {
      applyError = '未能创建待办，请检查模板和保存位置。';
    }
  }

  function confirmRemove(id: string, name: string): void {
    store.confirmDialog = {
      title: '删除模板？',
      message: `删除「${name}」不会影响已创建的待办。此操作无法撤销。`,
      confirmLabel: '删除模板',
      onConfirm: () => store.removeTaskTemplate(id),
    };
  }
</script>

<!-- Dialog 1: Save task subtree as template -->
{#if store.saveTemplateTaskId !== null}
<m3e-dialog
  class="compact-dialog"
  open
  onclosed={() => (store.saveTemplateTaskId = null)}
>
  <span slot="header">存为模板</span>
  {#if saveSourceTask}
    <div class="dialog-stack">
      <p class="setting-desc" style="margin: 0;">
        保存当前待办及最多 20 层子项，保留备注、优先级、标签和重复规则，不复制日期。
      </p>
      <label class="field-group">
        <span>模板名称</span>
        <input
          type="text"
          class="native-input"
          bind:value={templateName}
          placeholder="输入模板名称…"
          aria-label="模板名称"
          autocomplete="off"
          oncompositionstart={() => (composing = true)}
          oncompositionend={() => (composing = false)}
          onblur={() => (composing = false)}
          onkeydown={(e) => {
            if (composing || e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) submitSaveTemplate();
            }
          }}
        />
      </label>
    </div>
  {:else}
    <span role="alert">这条待办已删除，无法存为模板。</span>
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
{/if}

<!-- Dialog 2: Create tasks from saved templates -->
{#if store.templatesDialogOpen}
<m3e-dialog
  class="compact-dialog"
  open
  onclosed={closeTemplates}
>
  <span slot="header">从模板新建</span>
    <div class="dialog-stack">

      {#if store.taskTemplates.length === 0}
        <div class="empty-state" style="padding: 18px 10px;">
          <Icon name="layers" size={28} />
          <p class="empty-hint" style="margin: 6px 0 0;">
            还没有保存任何模板。在任意待办或清单右侧点「⋮ → 存为模板…」，就能把出差打包、发版检查这类常用清单存下来反复用。
          </p>
        </div>
      {:else}
      <label class="field-group">
        <span>创建到</span>
        <select class="native-input task-tpl-target" aria-label="导入位置" bind:value={targetValue}>
          {#if missingTarget}
            <option value={targetValue} disabled>原清单已删除</option>
          {/if}
          {#if extraTarget}
            <option value={`parent:${extraTarget.id}`}>{extraTarget.title}</option>
          {/if}
          <option value="root:active">待办（最外层）</option>
          <option value="root:inbox">收集箱（最外层）</option>
          {#each listTargets as item (item.id)}
            <option value={`parent:${item.id}`}>
              {'　'.repeat(Math.min(item.depth, 4))}{item.title}{item.inInbox ? '（收集箱）' : ''}
            </option>
          {/each}
        </select>
      </label>
        {#if missingTarget}
          <span role="alert">原清单已删除，请重新选择保存位置。</span>
        {:else if applyError}
          <span role="alert">{applyError}</span>
        {/if}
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
                  aria-label={`使用模板「${tpl.name}」`}
                  disabled={missingTarget}
                  onclick={() => applyTemplate(tpl.id)}
                >
                  使用
                </m3e-button>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  aria-label={`删除模板「${tpl.name}」`}
                  onclick={() => confirmRemove(tpl.id, tpl.name)}
                >
                  删除
                </m3e-button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  <div slot="actions">
    <m3e-button variant="text" onclick={closeTemplates}>关闭</m3e-button>
  </div>
</m3e-dialog>
{/if}
