<script lang="ts">
  import {
    BUILTIN_VIEW_META,
    resolveNavEntryTarget,
    type BuiltinViewId,
    type NavEntryRef,
    type NavSurface,
  } from '@siutracker/core';
  import { asIconName } from '../lib/icons';
  import { generateId, store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let tab = $state<'desktop' | 'mobile' | 'menu'>(window.innerWidth <= 760 ? 'mobile' : 'desktop');
  let targetGroupId = $state('group-views');
  let newGroupTitle = $state('');
  let addKind = $state<'builtin' | 'action' | 'page' | 'tag' | 'task'>('builtin');
  let pickedBuiltin = $state<BuiltinViewId>('board');
  let pickedPageId = $state('');
  let pickedTagId = $state('');
  let pickedTaskId = $state('');

  const BUILTIN_IDS = Object.keys(BUILTIN_VIEW_META) as BuiltinViewId[];

  let activeTasks = $derived(
    addKind !== 'task' ? [] : Object.values(store.state.tasks)
      .filter((t) => t.deletedAt === null)
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  );

  $effect(() => {
    if (!store.viewConfig.menu.some((g) => g.id === targetGroupId) && store.viewConfig.menu[0]) {
      targetGroupId = store.viewConfig.menu[0].id;
    }
    if (addKind === 'page' && !store.viewConfig.customPages.some((page) => page.id === pickedPageId) && store.viewConfig.customPages[0]) {
      pickedPageId = store.viewConfig.customPages[0].id;
    }
    if (addKind === 'tag' && !store.tags.some((tag) => tag.id === pickedTagId) && store.tags[0]) {
      pickedTagId = store.tags[0].id;
    }
    if ((!pickedTaskId || !activeTasks.some((t) => t.id === pickedTaskId)) && activeTasks[0]) {
      pickedTaskId = activeTasks[0].id;
    }
  });

  function buildEntry(): NavEntryRef | null {
    if (addKind === 'builtin') {
      return { id: generateId(), kind: 'builtin-view', view: pickedBuiltin };
    }
    if (addKind === 'action') {
      return { id: generateId(), kind: 'action', action: 'quick-add', label: '新建' };
    }
    if (addKind === 'page') {
      const page = store.viewConfig.customPages.find((p) => p.id === pickedPageId);
      return page ? { id: generateId(), kind: 'custom-page', pageId: page.id } : null;
    }
    if (addKind === 'tag') {
      const tag = store.tags.find((t) => t.id === pickedTagId);
      return tag ? { id: generateId(), kind: 'tag', tagId: tag.id } : null;
    }
    const task = activeTasks.find((t) => t.id === pickedTaskId);
    return task ? { id: generateId(), kind: 'task', taskId: task.id } : null;
  }

  let missingTarget = $derived(
    addKind === 'page' && !store.viewConfig.customPages.length ? '请先从菜单新建页面'
      : addKind === 'tag' && !store.tags.length ? '请先新建标签'
      : addKind === 'task' && !activeTasks.length ? '请先添加待办或清单'
      : tab === 'menu' && !store.viewConfig.menu.length ? '请先添加菜单分组' : '',
  );

  function addEntry(): void {
    const entry = buildEntry();
    if (!entry) return;
    if (tab === 'menu') {
      store.pinEntryToMenu(targetGroupId, entry);
    } else {
      store.pinEntryToNav(tab, entry);
    }
  }

  function currentSlots(surface: NavSurface): NavEntryRef[] {
    return store.viewConfig.nav[surface];
  }
</script>

<m3e-dialog
  class="detail-dialog"
  open={store.navEditorOpen}
  onclosed={() => (store.navEditorOpen = false)}
>
  <span slot="header">编辑底栏与菜单</span>
  <div class="detail-body">
    <m3e-segmented-button class="nav-surfaces" aria-label="选择要编辑的区域">
      <m3e-button-segment value="desktop" checked={tab === 'desktop'} onclick={() => (tab = 'desktop')}>
        <span>桌面</span>
      </m3e-button-segment>
      <m3e-button-segment value="mobile" checked={tab === 'mobile'} onclick={() => (tab = 'mobile')}>
        <span>移动</span>
      </m3e-button-segment>
      <m3e-button-segment value="menu" checked={tab === 'menu'} onclick={() => (tab = 'menu')}>
        <span>菜单</span>
      </m3e-button-segment>
    </m3e-segmented-button>

    {#if tab === 'desktop' || tab === 'mobile'}
      {@const slots = currentSlots(tab)}
      <div class="editor-slot-list">
        {#each slots as entry, idx (entry.id)}
          {@const resolved = resolveNavEntryTarget(entry, store.state)}
          <div class="editor-slot-row">
            <span class="editor-entry-icon" style:color={resolved.status === 'ok' ? resolved.iconColor ?? undefined : undefined}>
              <Icon name={resolved.status === 'deleted' ? 'linkOff' : asIconName(resolved.icon)} size={18} />
            </span>
            <span class="editor-slot-label">
              {resolved.status === 'deleted' ? `目标已删除：${resolved.label}` : resolved.label}
              {#if entry.kind === 'persistent-menu'}
                <span class="trash-meta">（固定保留）</span>
              {/if}
            </span>
            <m3e-icon-button
              size="extra-small"
              disabled={idx === 0}
              aria-label="上移入口"
              onclick={() => store.moveNavSlot(tab as NavSurface, entry.id, -1)}
            >
              <Icon name="arrowUpward" size={16} />
            </m3e-icon-button>
            <m3e-icon-button
              size="extra-small"
              disabled={idx === slots.length - 1}
              aria-label="下移入口"
              onclick={() => store.moveNavSlot(tab as NavSurface, entry.id, 1)}
            >
              <Icon name="arrowDownward" size={16} />
            </m3e-icon-button>
            {#if entry.kind === 'persistent-menu'}
              <span class="expand-slot" title="「更多」菜单按钮不可删除">
                <Icon name="lock" size={15} />
              </span>
            {:else}
              <m3e-icon-button
                size="extra-small"
                aria-label={`移除 ${resolved.label}`}
                onclick={() => store.removeEntryFromNav(tab as NavSurface, entry.id)}
              >
                <Icon name="close" size={16} />
              </m3e-icon-button>
            {/if}
          </div>
        {/each}
      </div>

      <div class="triage-actions">
        <m3e-button variant="outlined" size="extra-small" onclick={() => store.clearNavSurface(tab as NavSurface)}>
          清空可移除项
        </m3e-button>
        <m3e-button variant="text" size="extra-small" onclick={() => store.resetNavSurface(tab as NavSurface)}>
          恢复此栏默认
        </m3e-button>
      </div>
    {:else}
      {#each store.viewConfig.menu as group (group.id)}
        <div class="editor-group-box">
          <div class="setting-row">
            <input
              type="text"
              class="native-input"
              style="flex: 1;"
              value={group.title}
              aria-label="分组名"
              onchange={(e) => store.renameMenuGroup(group.id, (e.currentTarget as HTMLInputElement).value)}
            />
            <m3e-icon-button
              size="extra-small"
              aria-label={`删除分组 ${group.title}`}
              onclick={() => store.deleteMenuGroup(group.id)}
            >
              <Icon name="delete" size={16} />
            </m3e-icon-button>
          </div>
          {#each group.items as entry, idx (entry.id)}
            {@const resolved = resolveNavEntryTarget(entry, store.state)}
            <div class="editor-slot-row">
              <span class="editor-entry-icon" style:color={resolved.status === 'ok' ? resolved.iconColor ?? undefined : undefined}>
                <Icon name={resolved.status === 'deleted' ? 'linkOff' : asIconName(resolved.icon)} size={17} />
              </span>
              <span class="editor-slot-label">
                {resolved.status === 'deleted' ? `目标已删除：${resolved.label}` : resolved.label}
              </span>
              <m3e-icon-button
                size="extra-small"
                disabled={idx === 0}
                aria-label="上移"
                onclick={() => store.moveMenuEntry(group.id, entry.id, -1)}
              >
                <Icon name="arrowUpward" size={15} />
              </m3e-icon-button>
              <m3e-icon-button
                size="extra-small"
                disabled={idx === group.items.length - 1}
                aria-label="下移"
                onclick={() => store.moveMenuEntry(group.id, entry.id, 1)}
              >
                <Icon name="arrowDownward" size={15} />
              </m3e-icon-button>
              <m3e-icon-button
                size="extra-small"
                aria-label={`移除 ${resolved.label}`}
                onclick={() => store.removeEntryFromMenu(group.id, entry.id)}
              >
                <Icon name="close" size={15} />
              </m3e-icon-button>
            </div>
          {/each}
        </div>
      {/each}

      <div class="setting-row">
        <input
          type="text"
          class="native-input"
          style="flex: 1;"
          bind:value={newGroupTitle}
          placeholder="新建菜单分组名…"
          aria-label="新建菜单分组名"
        />
        <m3e-button
          variant="tonal"
          size="small"
          disabled={!newGroupTitle.trim()}
          onclick={() => {
            store.addMenuGroup(newGroupTitle);
            newGroupTitle = '';
          }}
        >
          加分组
        </m3e-button>
        <m3e-button variant="text" size="small" onclick={() => store.resetMenuGroups()}>
          恢复默认
        </m3e-button>
      </div>
    {/if}

    <m3e-divider></m3e-divider>

    <div class="detail-section">
      <span class="setting-label">添加入口</span>
      <div class="time-grid-2">
        <select class="native-input" aria-label="入口类型" bind:value={addKind}>
          <option value="builtin">内置视图</option>
          <option value="action">快捷动作（新建待办）</option>
          <option value="page">自定义页面</option>
          <option value="tag">标签</option>
          <option value="task">任意待办 / 清单</option>
        </select>

        {#if addKind === 'builtin'}
          <select class="native-input" aria-label="选择内置视图" bind:value={pickedBuiltin}>
            {#each BUILTIN_IDS as id (id)}
              <option value={id}>{BUILTIN_VIEW_META[id].label}</option>
            {/each}
          </select>
        {:else if addKind === 'action'}
          <input class="native-input" value="快速新建待办" readonly />
        {:else if addKind === 'page'}
          <select class="native-input" aria-label="选择自定义页面" bind:value={pickedPageId}>
            {#each store.viewConfig.customPages as p (p.id)}
              <option value={p.id}>{p.title}</option>
            {/each}
          </select>
        {:else if addKind === 'tag'}
          <select class="native-input" aria-label="选择标签" bind:value={pickedTagId}>
            {#each store.tags as t (t.id)}
              <option value={t.id}>#{t.name}</option>
            {/each}
          </select>
        {:else}
          <select class="native-input" aria-label="选择待办或清单" bind:value={pickedTaskId}>
            {#each activeTasks as t (t.id)}
              <option value={t.id}>{t.title}</option>
            {/each}
          </select>
        {/if}
      </div>

      {#if tab === 'menu' && store.viewConfig.menu.length > 0}
        <select class="native-input" aria-label="目标分组" bind:value={targetGroupId}>
          {#each store.viewConfig.menu as g (g.id)}
            <option value={g.id}>放入分组：{g.title}</option>
          {/each}
        </select>
      {/if}

      <div>
        {#if missingTarget}<p role="status" class="setting-desc">{missingTarget}</p>{/if}
        <m3e-button variant="filled" size="small" disabled={Boolean(missingTarget)} onclick={addEntry}>
          <Icon slot="icon" name="add" size={18} />
          添加到{tab === 'desktop' ? '桌面侧栏' : tab === 'mobile' ? '移动底栏' : '「更多」菜单'}
        </m3e-button>
      </div>
    </div>
  </div>
  <div slot="actions">
    <m3e-button variant="filled" onclick={() => (store.navEditorOpen = false)}>完成</m3e-button>
  </div>
</m3e-dialog>

<style>
  .nav-surfaces {
    width: 100%;
    --m3e-segmented-button-height: max(48px, 3.25rem);
    --m3e-segmented-button-line-height: 1.25;
    --m3e-segmented-button-padding-start: 8px;
    --m3e-segmented-button-padding-end: 8px;
    --m3e-segmented-button-with-icon-padding-start: 8px;
    --m3e-segmented-button-spacing: 4px;
    --m3e-segmented-button-icon-size: 16px;
  }

  .nav-surfaces m3e-button-segment {
    flex: 1 1 0;
  }

  .nav-surfaces span {
    display: block;
    white-space: normal;
    text-align: center;
  }

  .editor-entry-icon {
    display: inline-flex;
    flex-shrink: 0;
  }
</style>
