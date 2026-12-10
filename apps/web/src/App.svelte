<script lang="ts">
  import {
    BUILTIN_VIEW_META,
    projectFilteredTasks,
    resolveNavEntryTarget,
    type NavSurface,
    type SortField,
  } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { onMount } from 'svelte';
  import DeletedTargetView from './components/DeletedTargetView.svelte';
  import Icon from './components/Icon.svelte';
  import InboxView from './components/InboxView.svelte';
  import Overlays from './components/Overlays.svelte';
  import QuickAdd from './components/QuickAdd.svelte';
  import SettingsView from './components/SettingsView.svelte';
  import TagsView from './components/TagsView.svelte';
  import TrashView from './components/TrashView.svelte';
  import TreeList from './components/TreeList.svelte';
  import { asIconName } from './lib/icons';
  import { aiController } from './lib/aiController.svelte';
  import { SORT_LABELS } from './lib/priorityMeta';
  import { generateId, store } from './lib/store.svelte';

  // Cached lazy chunks for secondary M2 views so default home transfer stays minimal.
  let boardModulePromise: Promise<typeof import('./components/BoardView.svelte')> | null = null;
  let calendarModulePromise: Promise<typeof import('./components/CalendarView.svelte')> | null = null;
  let searchModulePromise: Promise<typeof import('./components/SearchView.svelte')> | null = null;
  let customPageModulePromise: Promise<typeof import('./components/CustomPageView.svelte')> | null = null;

  const loadBoard = () => (boardModulePromise ??= import('./components/BoardView.svelte'));
  const loadCalendar = () => (calendarModulePromise ??= import('./components/CalendarView.svelte'));
  const loadSearch = () => (searchModulePromise ??= import('./components/SearchView.svelte'));
  const loadCustomPage = () => (customPageModulePromise ??= import('./components/CustomPageView.svelte'));

  let sortMenuEl = $state<M3eMenuElement | null>(null);

  let supportsTreeToolbar = $derived(
    store.pinnedTargetStatus.status === 'ok' &&
      (store.zoomTask !== null ||
        store.builtinRoute === 'tasks' ||
        (store.builtinRoute === 'inbox' && store.inboxMode === 'list')),
  );

  let isWideView = $derived(
    store.pinnedTargetStatus.status === 'ok' &&
      (store.builtinRoute === 'board' ||
        store.builtinRoute === 'calendar' ||
        store.activeCustomPage !== null),
  );

  let pinnedTagProjection = $derived(
    store.activePinnedTag
      ? projectFilteredTasks(store.state, {
          source: { kind: 'tag', tagId: store.activePinnedTag.id },
          filter: {},
          sortField: store.viewConfig.defaultSort,
          expandedIds: store.expandedIds,
          expandedDoneGroupKeys: store.expandedDoneGroupKeys,
          showCompleted: store.viewConfig.showCompleted,
          todayYmd: store.todayYmd,
          nowLocalIso: store.nowLocalIso,
          keyPrefix: `pinned-tag:${store.activePinnedTag.id}:`,
        })
      : null,
  );

  let mobileItemWidth = $derived(
    Math.max(48, Math.min(88, Math.floor(360 / Math.max(1, store.viewConfig.nav.mobile.length)))),
  );

  let headerTitle = $derived.by(() => {
    if (store.pinnedTargetStatus.status === 'deleted') return store.pinnedTargetStatus.label;
    if (store.zoomTask) return store.zoomTask.title;
    if (store.activeCustomPage) return store.activeCustomPage.title;
    if (store.activePinnedTag) return `#${store.activePinnedTag.name}`;
    if (store.builtinRoute) return BUILTIN_VIEW_META[store.builtinRoute].label;
    return '待办';
  });

  function isEditableElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function hasOpenDialog(): boolean {
    return (
      aiController.dialogOpen ||
      store.persistentMenuOpen ||
      store.navEditorOpen ||
      store.globalQuickAddOpen ||
      store.editingCustomPageId !== null ||
      store.detailTaskId !== null ||
      store.dueDialogTaskId !== null ||
      store.tagDialogTaskId !== null ||
      store.moveDialogTaskId !== null ||
      store.renameTagId !== null ||
      store.pendingOutlinePaste !== null ||
      store.pendingBoardDateDrop !== null ||
      store.confirmDialog !== null
    );
  }

  function handleNavDragOver(e: DragEvent, surface: NavSurface): void {
    const taskId = store.draggingTaskId || e.dataTransfer?.getData('application/x-siutracker-task');
    if (!taskId && !e.dataTransfer?.types.includes('application/x-siutracker-task')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'link';
    store.navDropSurface = surface;
  }

  function handleNavDrop(e: DragEvent, surface: NavSurface): void {
    const taskId =
      store.draggingTaskId ||
      e.dataTransfer?.getData('application/x-siutracker-task') ||
      e.dataTransfer?.getData('text/plain');
    store.navDropSurface = null;
    if (!taskId) return;
    const task = store.state.tasks[taskId];
    if (!task || task.deletedAt !== null) return;
    e.preventDefault();
    store.endDrag();
    store.pinEntryToNav(surface, {
      id: generateId(),
      kind: 'task',
      taskId: task.id,
      label: task.title,
    });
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
    const keyPrefix = store.builtinRoute === 'inbox' && store.zoomTask === null ? 'inbox:' : '';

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
    document.documentElement.dataset.scheme = store.m3eScheme;
  });

  onMount(() => {
    void store.init();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        store.refreshClock();
        store.sync.handleForegroundResume();
      } else {
        store.sync.handleBackgroundHide();
      }
    };
    const onPageHide = () => store.sync.handleBackgroundHide();
    const onOnline = () => store.sync.handleOnline();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
      store.dispose();
    };
  });
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<m3e-theme
  class="theme-root"
  data-scheme={store.m3eScheme}
  color="#2A6558"
  scheme={store.m3eScheme}
  variant="tonal-spot"
  motion="expressive"
>
  <div class="app-shell">
    <!-- Desktop navigation rail (drop any task to pin) -->
    <aside
      class="rail-wrap"
      class:nav-drop-active={store.navDropSurface === 'desktop'}
      aria-label="主导航"
      ondragover={(e) => handleNavDragOver(e, 'desktop')}
      ondragleave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && store.navDropSurface === 'desktop') {
          store.navDropSurface = null;
        }
      }}
      ondrop={(e) => handleNavDrop(e, 'desktop')}
    >
      <div class="brand-mark" title="SiuTracker">
        <img src="/icon.svg" alt="SiuTracker" width="36" height="36" />
      </div>
      <m3e-nav-rail class="rail-nav" mode="compact">
        {#each store.viewConfig.nav.desktop as entry (entry.id)}
          {@const resolved = resolveNavEntryTarget(entry, store.state)}
          <m3e-nav-item
            use:syncSelected={store.isNavEntrySelected(entry)}
            data-nav-entry={entry.id}
            data-nav-kind={entry.kind}
            onclick={() => store.openNavEntry(entry, { surface: 'desktop', entryId: entry.id })}
          >
            <span slot="icon" class="nav-icon-box">
              <Icon name={resolved.status === 'deleted' ? 'linkOff' : asIconName(resolved.icon)} size={22} />
              {#if entry.kind === 'builtin-view' && entry.view === 'inbox' && store.counts.inboxRoots > 0}
                <m3e-badge class="nav-count-badge" size="medium">{store.counts.inboxRoots}</m3e-badge>
              {/if}
            </span>
            <span class="nav-label-clip">
              {resolved.status === 'deleted' ? '已删除' : resolved.label}
            </span>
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
                  {store.builtinRoute === 'inbox' ? '收集箱' : '待办'}
                </m3e-button>
                {#each store.zoomBreadcrumb as crumb (crumb.id)}
                  <span class="crumb-sep">/</span>
                  <m3e-button variant="text" size="extra-small" onclick={() => store.zoomInto(crumb.id)}>
                    {crumb.title}
                  </m3e-button>
                {/each}
              </nav>
            {/if}
            <h1 class="page-title">
              {headerTitle}
              {#if store.builtinRoute === 'tasks' && store.zoomTask === null && store.counts.active > 0}
                <span class="title-count">{store.counts.active}</span>
              {:else if store.builtinRoute === 'inbox' && store.zoomTask === null && store.counts.inboxRoots > 0}
                <span class="title-count">{store.counts.inboxRoots}</span>
              {/if}
            </h1>
          </div>
        </div>

        <div class="header-actions">
          {#if store.zoomTask}
            <m3e-icon-button
              aria-label="查看待办详情与备注"
              title="详情、计划与重复"
              onclick={() => {
                if (store.zoomTask) store.detailTaskId = store.zoomTask.id;
              }}
            >
              <Icon name="notes" size={20} />
            </m3e-icon-button>
          {/if}

          {#if store.activeCustomPage}
            <m3e-button
              variant="outlined"
              size="small"
              onclick={() => {
                if (store.activeCustomPage) store.editingCustomPageId = store.activeCustomPage.id;
              }}
            >
              <Icon slot="icon" name="tune" size={18} />
              编辑页面
            </m3e-button>
          {/if}

          {#if store.builtinRoute === 'inbox' && store.zoomTask === null && store.counts.inboxRoots > 0 && store.inboxMode === 'list'}
            <m3e-button variant="filled" size="small" onclick={() => store.setInboxMode('process')}>
              <Icon slot="icon" name="playArrow" size={18} />
              开始整理 ({store.counts.inboxRoots})
            </m3e-button>
            {#if aiController.enabled}
              <m3e-button variant="tonal" size="small" onclick={() => aiController.openDialog('inbox-triage')}>
                <Icon slot="icon" name="autoAwesome" size={18} />
                AI 整理
              </m3e-button>
            {/if}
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
              aria-label={store.viewConfig.showCompleted ? '隐藏已完成' : '显示已完成'}
              title={store.viewConfig.showCompleted ? '隐藏已完成' : '显示已完成'}
              onclick={() => store.patchViewConfig({ showCompleted: !store.viewConfig.showCompleted })}
            >
              <Icon name={store.viewConfig.showCompleted ? 'visibility' : 'visibilityOff'} size={20} />
            </m3e-icon-button>
          {/if}

          {#if store.builtinRoute === 'trash' && store.trashItems.length > 0}
            <m3e-button variant="outlined" size="small" onclick={() => store.requestEmptyTrash()}>
              <Icon slot="icon" name="deleteForever" size={18} />
              清空回收站
            </m3e-button>
          {/if}
        </div>
      </header>

      <div class="scroll-body">
        <div class="content-column" class:wide={isWideView}>
          {#if !store.ready}
            <div class="empty-state" aria-busy="true">
              <p class="empty-hint">正在读取本地待办…</p>
            </div>
          {:else if store.pinnedTargetStatus.status === 'deleted'}
            <DeletedTargetView
              label={store.pinnedTargetStatus.label}
              fallbackKind={store.pinnedTargetStatus.fallbackKind}
              canDetach={store.activeDest.kind !== 'builtin-view' && Boolean(store.activeDest.entryRef)}
              onDetach={() => store.detachDeletedActiveDestination()}
            />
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
            {:else if store.activeCustomPage}
              {@const currentPage = store.activeCustomPage}
              {#await loadCustomPage()}
                <div class="empty-state"><p class="empty-hint">加载中…</p></div>
              {:then mod}
                <mod.default page={currentPage} />
              {/await}
            {:else if store.activePinnedTag && pinnedTagProjection}
              <QuickAdd
                status="active"
                tagIds={[store.activePinnedTag.id]}
                placeholder={`添加带 #${store.activePinnedTag.name} 的待办…`}
              />
              {#if pinnedTagProjection.rows.length > 0}
                <TreeList
                  rows={pinnedTagProjection.rows}
                  context={`pinned-tag:${store.activePinnedTag.id}`}
                  keyPrefix={`pinned-tag:${store.activePinnedTag.id}:`}
                />
              {:else}
                <div class="empty-state">
                  <Icon name="label" size={32} />
                  <p class="empty-title">暂无待办</p>
                </div>
              {/if}
            {:else if store.builtinRoute === 'tasks'}
              <QuickAdd status="active" />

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
                          清理延续 ({store.carriedFocusCount})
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
                  <p class="empty-hint">直接输入任务（支持 @明天 !高 #标签），或粘贴多行大纲自动拆树。</p>
                </div>
              {/if}
            {:else if store.builtinRoute === 'inbox'}
              <InboxView />
            {:else if store.builtinRoute === 'tags'}
              <TagsView />
            {:else if store.builtinRoute === 'board'}
              {#await loadBoard()}
                <div class="empty-state"><p class="empty-hint">加载看板…</p></div>
              {:then mod}
                <mod.default />
              {/await}
            {:else if store.builtinRoute === 'calendar'}
              {#await loadCalendar()}
                <div class="empty-state"><p class="empty-hint">加载日历…</p></div>
              {:then mod}
                <mod.default />
              {/await}
            {:else if store.builtinRoute === 'search'}
              {#await loadSearch()}
                <div class="empty-state"><p class="empty-hint">加载搜索…</p></div>
              {:then mod}
                <mod.default />
              {/await}
            {:else if store.builtinRoute === 'trash'}
              <TrashView />
            {:else if store.builtinRoute === 'settings'}
              <SettingsView />
            {/if}
          {/if}
        </div>
      </div>
    </main>

    <!-- Mobile bottom navigation bar (drop any task to pin) -->
    <nav
      class="bottom-nav-wrap"
      class:nav-drop-active={store.navDropSurface === 'mobile'}
      aria-label="底部导航"
      ondragover={(e) => handleNavDragOver(e, 'mobile')}
      ondragleave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && store.navDropSurface === 'mobile') {
          store.navDropSurface = null;
        }
      }}
      ondrop={(e) => handleNavDrop(e, 'mobile')}
    >
      <m3e-nav-bar
        class="bottom-nav"
        style={`--m3e-nav-bar-vertical-item-width: ${mobileItemWidth}px;`}
        mode="compact"
      >
        {#each store.viewConfig.nav.mobile as entry (entry.id)}
          {@const resolved = resolveNavEntryTarget(entry, store.state)}
          <m3e-nav-item
            use:syncSelected={store.isNavEntrySelected(entry)}
            data-nav-entry={entry.id}
            data-nav-kind={entry.kind}
            onclick={() => store.openNavEntry(entry, { surface: 'mobile', entryId: entry.id })}
          >
            <span slot="icon" class="nav-icon-box">
              <Icon name={resolved.status === 'deleted' ? 'linkOff' : asIconName(resolved.icon)} size={22} />
              {#if entry.kind === 'builtin-view' && entry.view === 'inbox' && store.counts.inboxRoots > 0}
                <m3e-badge class="nav-count-badge" size="medium">{store.counts.inboxRoots}</m3e-badge>
              {/if}
            </span>
            <span class="nav-label-clip">
              {resolved.status === 'deleted' ? '已删除' : resolved.label}
            </span>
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
