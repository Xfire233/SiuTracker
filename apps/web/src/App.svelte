<script lang="ts">
  import type { SortField } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { onMount } from 'svelte';
  import Icon from './components/Icon.svelte';
  import InboxView from './components/InboxView.svelte';
  import Overlays from './components/Overlays.svelte';
  import QuickAdd from './components/QuickAdd.svelte';
  import SettingsView from './components/SettingsView.svelte';
  import TagsView from './components/TagsView.svelte';
  import TrashView from './components/TrashView.svelte';
  import TreeList from './components/TreeList.svelte';
  import type { IconName } from './lib/icons';
  import { SORT_LABELS } from './lib/priorityMeta';
  import { store, type AppRoute } from './lib/store.svelte';

  let sortMenuEl = $state<M3eMenuElement | null>(null);

  const NAV_ITEMS: readonly { route: AppRoute; label: string; icon: IconName }[] = [
    { route: 'tasks', label: '待办', icon: 'checklist' },
    { route: 'inbox', label: '收集箱', icon: 'inbox' },
    { route: 'tags', label: '标签', icon: 'label' },
    { route: 'trash', label: '回收站', icon: 'delete' },
    { route: 'settings', label: '设置', icon: 'settings' },
  ];

  const ROUTE_TITLES: Record<AppRoute, string> = {
    tasks: '待办',
    inbox: '收集箱',
    tags: '标签',
    trash: '回收站',
    settings: '设置',
  };

  let supportsTreeToolbar = $derived(
    store.zoomTask !== null ||
      store.route === 'tasks' ||
      (store.route === 'inbox' && store.inboxMode === 'list'),
  );

  function isEditableElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function hasOpenDialog(): boolean {
    return (
      store.dueDialogTaskId !== null ||
      store.tagDialogTaskId !== null ||
      store.moveDialogTaskId !== null ||
      store.renameTagId !== null ||
      store.pendingOutlinePaste !== null ||
      store.confirmDialog !== null
    );
  }

  function handleGlobalKeydown(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
    if (hasOpenDialog()) return;

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      store.undoLast();
      return;
    }

    if (!store.outlineMode || !supportsTreeToolbar) return;

    const taskRows = store.visibleOutlineRows.filter((r) => r.kind === 'task');
    if (e.key === 'Escape') {
      e.preventDefault();
      store.toggleOutlineMode(false);
      return;
    }
    if (taskRows.length === 0) return;

    let idx = taskRows.findIndex((r) => r.rowKey === store.activeRowKey);
    if (idx === -1) idx = 0;
    const active = taskRows[idx]!;
    const keyPrefix = store.route === 'inbox' && store.zoomTask === null ? 'inbox:' : '';

    if (e.key === 'ArrowDown' && !e.altKey) {
      e.preventDefault();
      store.activeRowKey = taskRows[Math.min(taskRows.length - 1, idx + 1)]!.rowKey;
    } else if (e.key === 'ArrowUp' && !e.altKey) {
      e.preventDefault();
      store.activeRowKey = taskRows[Math.max(0, idx - 1)]!.rowKey;
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (active.hasChildren && !active.isExpanded) {
        store.toggleExpand(`${keyPrefix}${active.task.id}`, true);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (active.hasChildren && active.isExpanded) {
        store.toggleExpand(`${keyPrefix}${active.task.id}`, false);
      } else if (active.task.parentId) {
        const parentKey = `${keyPrefix}${active.task.parentId}`;
        if (taskRows.some((r) => r.rowKey === parentKey)) {
          store.activeRowKey = parentKey;
        }
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) store.outdentTask(active.task.id);
      else store.indentTask(active.task.id, store.visibleOutlineRows, keyPrefix);
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      store.nudgeSibling(active.task.id, e.key === 'ArrowUp' ? -1 : 1, store.visibleOutlineRows);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      store.editingRowKey = active.rowKey;
    } else if (e.key === ' ') {
      e.preventDefault();
      store.toggleDone(active.task.id);
    }
  }

  function syncSelected(node: HTMLElement & { selected?: boolean }, active: boolean) {
    const apply = (val: boolean) => {
      node.selected = val;
      node.toggleAttribute('selected', val);
    };
    apply(active);
    return {
      update(next: boolean) {
        queueMicrotask(() => apply(next));
      },
    };
  }

  $effect(() => {
    document.documentElement.dataset.scheme = store.themeScheme;
  });

  onMount(() => {
    void store.init();
    const onVis = () => {
      if (document.visibilityState === 'visible') store.refreshClock();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      store.dispose();
    };
  });
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<m3e-theme
  class="theme-root"
  data-scheme={store.themeScheme}
  color="#2A6558"
  scheme={store.themeScheme}
  variant="tonal-spot"
  motion="expressive"
>
  <div class="app-shell">
    <!-- Desktop navigation rail -->
    <aside class="rail-wrap" aria-label="主导航">
      <div class="brand-mark" title="SiuTracker">
        <img src="/icon.svg" alt="SiuTracker" width="36" height="36" />
      </div>
      <m3e-nav-rail class="rail-nav" mode="compact">
        {#each NAV_ITEMS as item (item.route)}
          <m3e-nav-item
            use:syncSelected={store.route === item.route}
            onclick={() => store.navigate(item.route)}
          >
            <span slot="icon" class="nav-icon-box">
              <Icon name={item.icon} size={22} />
              {#if item.route === 'inbox' && store.counts.inboxRoots > 0}
                <m3e-badge class="nav-count-badge" size="medium">{store.counts.inboxRoots}</m3e-badge>
              {/if}
            </span>
            {item.label}
          </m3e-nav-item>
        {/each}
      </m3e-nav-rail>
    </aside>

    <!-- Primary canvas -->
    <main class="canvas-pane">
      <header class="top-header">
        <div class="header-leading">
          {#if store.zoomTask}
            <m3e-icon-button
              aria-label="返回上一级"
              onclick={() => store.zoomInto(store.zoomTask?.parentId ?? null)}
            >
              <Icon name="arrowBack" size={22} />
            </m3e-icon-button>
          {/if}

          <div class="title-stack">
            {#if store.zoomTask}
              <nav class="breadcrumb-line" aria-label="路径">
                <m3e-button variant="text" size="extra-small" onclick={() => store.zoomInto(null)}>
                  {store.route === 'inbox' ? '收集箱' : '待办'}
                </m3e-button>
                {#each store.zoomBreadcrumb as crumb (crumb.id)}
                  <span class="crumb-sep">/</span>
                  <m3e-button variant="text" size="extra-small" onclick={() => store.zoomInto(crumb.id)}>
                    {crumb.title}
                  </m3e-button>
                {/each}
              </nav>
              <h1 class="page-title">{store.zoomTask.title}</h1>
            {:else}
              <h1 class="page-title">
                {ROUTE_TITLES[store.route]}
                {#if store.route === 'tasks' && store.counts.active > 0}
                  <span class="title-count">{store.counts.active}</span>
                {:else if store.route === 'inbox' && store.counts.inboxRoots > 0}
                  <span class="title-count">{store.counts.inboxRoots}</span>
                {/if}
              </h1>
            {/if}
          </div>
        </div>

        <div class="header-actions">
          {#if store.route === 'inbox' && store.zoomTask === null && store.counts.inboxRoots > 0 && store.inboxMode === 'list'}
            <m3e-button
              variant="filled"
              size="small"
              onclick={() => store.setInboxMode('process')}
            >
              <Icon slot="icon" name="playArrow" size={18} />
              开始整理 ({store.counts.inboxRoots})
            </m3e-button>
          {/if}

          {#if supportsTreeToolbar}
            <m3e-icon-button
              variant={store.currentLevelSort !== 'manual' ? 'tonal' : 'standard'}
              aria-label={`排序：${SORT_LABELS[store.currentLevelSort]}`}
              title={`排序：${SORT_LABELS[store.currentLevelSort]}`}
              onclick={(e: MouseEvent) => void sortMenuEl?.toggle(e.currentTarget as HTMLElement)}
            >
              <Icon name="sort" size={20} />
            </m3e-icon-button>

            <m3e-icon-button
              variant={store.outlineMode ? 'tonal' : 'standard'}
              aria-label={store.outlineMode ? '退出键盘大纲态' : '进入键盘大纲态'}
              title={store.outlineMode ? '退出键盘大纲态 (Esc)' : '键盘大纲态 (Tab/Shift+Tab/方向键)'}
              onclick={() => store.toggleOutlineMode()}
            >
              <Icon name="keyboard" size={20} />
            </m3e-icon-button>

            <m3e-icon-button
              aria-label={store.state.prefs.showCompleted ? '隐藏已完成' : '显示已完成'}
              title={store.state.prefs.showCompleted ? '隐藏已完成' : '显示已完成'}
              onclick={() => store.setPrefs({ showCompleted: !store.state.prefs.showCompleted })}
            >
              <Icon name={store.state.prefs.showCompleted ? 'visibility' : 'visibilityOff'} size={20} />
            </m3e-icon-button>
          {/if}

          {#if store.route === 'trash' && store.trashItems.length > 0}
            <m3e-button variant="outlined" size="small" onclick={() => store.requestEmptyTrash()}>
              <Icon slot="icon" name="deleteForever" size={18} />
              清空回收站
            </m3e-button>
          {/if}
        </div>
      </header>

      <div class="scroll-body">
        <div class="content-column">
          {#if !store.ready}
            <div class="empty-state" aria-busy="true">
              <p class="empty-hint">正在读取本地待办…</p>
            </div>
          {:else}
            {#if store.outlineMode && supportsTreeToolbar}
              <div class="outline-bar" role="status">
                <div class="outline-bar-info">
                  <strong>大纲态</strong>
                  <span><span class="kbd">↑</span><span class="kbd">↓</span> 移动</span>
                  <span><span class="kbd">←</span><span class="kbd">→</span> 折展</span>
                  <span><span class="kbd">Tab</span> / <span class="kbd">Shift+Tab</span> 缩进升级</span>
                  <span><span class="kbd">Alt+↑↓</span> 调序</span>
                  <span><span class="kbd">Enter</span> 编辑</span>
                  <span><span class="kbd">Esc</span> 退出</span>
                </div>
                <m3e-button variant="text" size="extra-small" onclick={() => store.toggleOutlineMode(false)}>
                  退出
                </m3e-button>
              </div>
            {/if}

            {#if store.zoomTask}
              <QuickAdd
                parentId={store.zoomTask.id}
                expandParentKey={store.zoomTask.id}
                placeholder={`在「${store.zoomTask.title}」下添加子项…`}
              />
              {#if store.mainRows.length > 0}
                <TreeList rows={store.mainRows} context="main" />
              {:else}
                <div class="empty-state">
                  <p class="empty-title">暂无子项</p>
                  <p class="empty-hint">直接输入即可在此项下无限拆分。</p>
                </div>
              {/if}
            {:else if store.route === 'tasks'}
              <QuickAdd status="active" placeholder="添加待办，回车连续录入…" />

              {#if store.focusRows.length > 0}
                <section class="focus-band" aria-label="今日焦点">
                  <div class="section-bar">
                    <div class="section-heading">
                      <m3e-icon-button
                        size="extra-small"
                        aria-label={store.focusCollapsed ? '展开今日焦点' : '折叠今日焦点'}
                        onclick={() => (store.focusCollapsed = !store.focusCollapsed)}
                      >
                        <Icon name={store.focusCollapsed ? 'chevronRight' : 'expandMore'} size={18} />
                      </m3e-icon-button>
                      <span class="focus-sun-icon"><Icon name="wbSunny" size={17} /></span>
                      <span>今日焦点</span>
                      <span class="title-count">{store.counts.focused}</span>
                    </div>
                    <div class="section-heading-actions">
                      {#if store.carriedFocusCount > 0}
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => store.clearFocusItems('carried')}
                        >
                          清理延期 ({store.carriedFocusCount})
                        </m3e-button>
                      {/if}
                      <m3e-button
                        variant="text"
                        size="extra-small"
                        onclick={() => store.clearFocusItems('all')}
                      >
                        清空
                      </m3e-button>
                    </div>
                  </div>
                  {#if !store.focusCollapsed}
                    <TreeList rows={store.focusRows} context="focus" keyPrefix="focus:" />
                  {/if}
                </section>
              {/if}

              {#if store.mainRows.length > 0}
                <TreeList rows={store.mainRows} context="main" />
              {:else}
                <div class="empty-state">
                  <Icon name="checklist" size={32} />
                  <p class="empty-title">待办列表为空</p>
                  <p class="empty-hint">在上方输入第一条任务，或按缩进粘贴多行清单自动拆树。</p>
                </div>
              {/if}
            {:else if store.route === 'inbox'}
              <InboxView />
            {:else if store.route === 'tags'}
              <TagsView />
            {:else if store.route === 'trash'}
              <TrashView />
            {:else if store.route === 'settings'}
              <SettingsView />
            {/if}
          {/if}
        </div>
      </div>
    </main>

    <!-- Mobile bottom navigation bar -->
    <nav class="bottom-nav-wrap" aria-label="底部导航">
      <m3e-nav-bar class="bottom-nav" mode="compact">
        {#each NAV_ITEMS as item (item.route)}
          <m3e-nav-item
            use:syncSelected={store.route === item.route}
            onclick={() => store.navigate(item.route)}
          >
            <span slot="icon" class="nav-icon-box">
              <Icon name={item.icon} size={22} />
              {#if item.route === 'inbox' && store.counts.inboxRoots > 0}
                <m3e-badge class="nav-count-badge" size="medium">{store.counts.inboxRoots}</m3e-badge>
              {/if}
            </span>
            {item.label}
          </m3e-nav-item>
        {/each}
      </m3e-nav-bar>
    </nav>
  </div>

  <!-- Sort menu -->
  <m3e-menu bind:this={sortMenuEl} position-x="before" position-y="below">
    {#each ['manual', 'priority', 'due'] as SortField[] as field (field)}
      <m3e-menu-item-radio
        checked={store.currentLevelSort === field}
        onclick={() => {
          store.setCurrentLevelSort(field);
          sortMenuEl?.hide();
        }}
      >
        {SORT_LABELS[field]}
      </m3e-menu-item-radio>
    {/each}
  </m3e-menu>

  <Overlays />
</m3e-theme>
