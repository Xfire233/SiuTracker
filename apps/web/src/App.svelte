<script lang="ts">
  import {
    BUILTIN_VIEW_META,
    projectFilteredTasks,
    resolveNavEntryTarget,
    type NavSurface,
    type SortField,
  } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { M3eSnackbar } from '@m3e/web/snackbar';
  import { onMount } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import BatchActionBar from './components/BatchActionBar.svelte';
  import DeletedTargetView from './components/DeletedTargetView.svelte';
  import FilterControls from './components/FilterControls.svelte';
  import Icon from './components/Icon.svelte';
  import InboxView from './components/InboxView.svelte';
  import ListModeSwitch from './components/ListModeSwitch.svelte';
  import Overlays from './components/Overlays.svelte';
  import QuickAdd from './components/QuickAdd.svelte';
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
  let settingsModulePromise: Promise<typeof import('./components/SettingsView.svelte')> | null = null;

  const loadBoard = () => (boardModulePromise ??= import('./components/BoardView.svelte'));
  const loadCalendar = () => (calendarModulePromise ??= import('./components/CalendarView.svelte'));
  const loadSearch = () => (searchModulePromise ??= import('./components/SearchView.svelte'));
  const loadCustomPage = () => (customPageModulePromise ??= import('./components/CustomPageView.svelte'));
  const loadSettings = () => (settingsModulePromise ??= import('./components/SettingsView.svelte'));

  let sortMenuEl = $state<M3eMenuElement | null>(null);
  let scrollBody = $state<HTMLDivElement | null>(null);

  let destinationKey = $derived.by(() => {
    const dest = store.activeDest;
    const id = dest.kind === 'builtin-view' ? dest.view
      : dest.kind === 'custom-page' ? dest.pageId
        : dest.kind === 'tag' ? dest.tagId : dest.taskId;
    const inset = store.zoomTaskId ?? (store.builtinRoute === 'inbox' ? store.inboxMode : '');
    return `${dest.kind}:${id}:${inset}`;
  });

  let isLazyView = $derived(
    store.activeDest.kind === 'custom-page' || store.builtinRoute === 'settings' ||
    store.builtinRoute === 'board' || store.builtinRoute === 'calendar' || store.builtinRoute === 'search',
  );

  let positionKey = $derived(store.plainList ? `plain:${destinationKey}` : destinationKey);
  // Keep each list's reading position across a quick tab change or drill-down.
  const positions = new SvelteMap<string, number>();
  $effect.pre(() => {
    const key = positionKey;
    const el = scrollBody;
    if (!el) return;
    return () => {
      if (el.scrollTop === 0) positions.delete(key);
      else positions.set(key, el.scrollTop);
      if (positions.size > 32) positions.delete(positions.keys().next().value!);
    };
  });

  $effect(() => {
    const el = scrollBody;
    const key = positionKey;
    if (!el) return;
    el.scrollTop = isLazyView ? 0 : positions.get(key) ?? 0;
  });

  $effect(() => {
    const key = store.activeRowKey;
    if (!key || !store.outlineMode) return;
    const active = scrollBody?.querySelector<HTMLElement>('[data-row-key="' + CSS.escape(key) + '"]');
    active?.scrollIntoView({ block: 'nearest' });
  });

  $effect(() => {
    if (!store.saveFailure) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  let triageCount = $derived(store.builtinRoute !== 'inbox' || store.plainList ? 0
    : store.taskDisplayMatches ? store.inboxQueue.length : store.counts.inboxRoots);

  let supportsTreeToolbar = $derived(
    store.pinnedTargetStatus.status === 'ok' &&
      (store.zoomTask !== null ||
        store.builtinRoute === 'tasks' ||
        (store.builtinRoute === 'inbox' && store.inboxMode === 'list')),
  );
  let hasRegularSections = $derived.by(() => {
    const page = store.activeCustomPage;
    return page?.sections.some((s) => s.presentation !== 'list' || !store.plainFor(`cp:${page.id}:${s.id}:`));
  });
  let supportsTaskFilter = $derived(
    supportsTreeToolbar || store.activePinnedTag !== null || hasRegularSections ||
    store.builtinRoute === 'tags' ||
    store.builtinRoute === 'board' || store.builtinRoute === 'calendar',
  );
  let showHeaderControls = $derived(store.ready && !store.loadFailed && store.pinnedTargetStatus.status === 'ok' && supportsTaskFilter);
  let pageFilterOpen = $state(false);
  let pageFilterTrigger = $state<HTMLElement | null>(null);
  let filterCount = $derived(store.displayFilterCount(store.taskDisplayFilter));
  let sortLabel = $derived(store.plainList?.sort === 'manual' ? '清单顺序' : SORT_LABELS[store.plainList?.sort ?? store.currentLevelSort]);

  function togglePageFilter(): void {
    if (!pageFilterOpen) {
      store.closeOpenFilter?.(false);
      if (scrollBody) scrollBody.scrollTop = 0;
    }
    pageFilterOpen = !pageFilterOpen;
  }

  let isWideView = $derived(
    store.pinnedTargetStatus.status === 'ok' &&
      (store.builtinRoute === 'board' ||
        store.builtinRoute === 'calendar' ||
        store.activeCustomPage !== null),
  );

  let showInboxTriageFab = $derived(
    store.ready &&
      store.pinnedTargetStatus.status !== 'deleted' &&
      store.builtinRoute === 'inbox' &&
      store.zoomTask === null &&
      triageCount > 0 &&
      store.inboxMode === 'list',
  );

  let showAddFab = $derived(
    store.ready &&
      store.pinnedTargetStatus.status !== 'deleted' &&
      store.builtinRoute !== 'settings' &&
      store.builtinRoute !== 'trash' &&
      store.builtinRoute !== 'search' &&
      !(store.builtinRoute === 'inbox' && store.zoomTask === null && store.inboxMode === 'process'),
  );

  let pinnedTagProjection = $derived(
    store.activePinnedTag
      ? store.plainRows ? { rows: store.plainRows } : projectFilteredTasks(store.state, {
          source: { kind: 'tag', tagId: store.activePinnedTag.id },
          filter: {},
          sortField: store.viewConfig.defaultSort,
          expandedIds: store.expandedIds,
          expandedDoneGroupKeys: store.expandedDoneGroupKeys,
          showCompleted: store.viewConfig.showCompleted,
          todayYmd: store.todayYmd,
          nowLocalIso: store.nowLocalIso,
          keyPrefix: `pinned-tag:${store.activePinnedTag.id}:`,
          index: store.treeIndex,
          matchesTask: store.taskDisplayMatches,
        })
      : null,
  );


  let headerTitle = $derived.by(() => {
    if (store.pinnedTargetStatus.status === 'deleted') return store.pinnedTargetStatus.label;
    if (store.zoomTask) return store.zoomTask.title;
    if (store.activeCustomPage) return store.activeCustomPage.title;
    if (store.activePinnedTag) return `#${store.activePinnedTag.name}`;
    if (store.builtinRoute) return BUILTIN_VIEW_META[store.builtinRoute].label;
    return '待办';
  });

  let currentSelectableTaskIds = $derived.by<string[]>(() => {
    if (!store.ready || store.pinnedTargetStatus.status === 'deleted') return [];
    const seen = new SvelteSet<string>();
    const ids: string[] = [];
    const addFromRows = (rows: typeof store.mainRows) => {
      for (const r of rows) {
        if (r.kind === 'task' && !seen.has(r.task.id)) {
          seen.add(r.task.id);
          ids.push(r.task.id);
        }
      }
    };
    if (store.zoomTask) {
      addFromRows(store.mainRows);
    } else if (store.activePinnedTag && pinnedTagProjection) {
      addFromRows(pinnedTagProjection.rows);
    } else if (store.builtinRoute === 'tasks') {
      if (!store.focusCollapsed) addFromRows(store.focusRows);
      addFromRows(store.mainRows);
    } else if (store.builtinRoute === 'inbox' && store.inboxMode === 'list') {
      addFromRows(store.inboxRows);
    } else if (store.builtinRoute === 'tags') {
      for (const group of store.tagGroups) {
        if (!store.collapsedTagKeys.has(group.tag?.id ?? 'untagged')) addFromRows(group.rows);
      }
    }
    return ids;
  });

  let navDrag = $state<{
    surface: NavSurface;
    fromIndex: number;
    overIndex: number;
    entryId: string;
  } | null>(null);
  let suppressNavClickUntil = 0;
  let navPressTimer: number | null = null;
  let navPressOrigin: {
    surface: NavSurface;
    fromIndex: number;
    entryId: string;
    pointerId: number;
    startX: number;
    startY: number;
    el: HTMLElement;
  } | null = null;

  function clearNavPress(): void {
    if (navPressTimer !== null) {
      window.clearTimeout(navPressTimer);
      navPressTimer = null;
    }
    navPressOrigin = null;
  }

  function handleNavPointerDown(
    e: PointerEvent,
    surface: NavSurface,
    fromIndex: number,
    entryId: string,
  ): void {
    if (!e.isPrimary || e.button !== 0) return;
    suppressNavClickUntil = 0;
    clearNavPress();
    const el = e.currentTarget as HTMLElement;
    const origin = {
      surface,
      fromIndex,
      entryId,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      el,
    };
    navPressOrigin = origin;
    navPressTimer = window.setTimeout(() => {
      if (navPressOrigin !== origin) return;
      navPressTimer = null;
      if (!origin.el.isConnected) {
        clearNavPress();
        return;
      }
      navDrag = {
        surface: origin.surface,
        fromIndex: origin.fromIndex,
        overIndex: origin.fromIndex,
        entryId: origin.entryId,
      };
      try {
        navigator.vibrate?.(12);
      } catch {
        // Ignore unsupported vibration API.
      }
      try {
        origin.el.setPointerCapture(origin.pointerId);
      } catch {
        // Ignore pointer capture errors on detached nodes.
      }
    }, 280);
  }

  function handleNavPointerMove(e: PointerEvent, surface: NavSurface): void {
    if (!navDrag) {
      if (navPressOrigin && e.pointerId === navPressOrigin.pointerId) {
        if (Math.hypot(e.clientX - navPressOrigin.startX, e.clientY - navPressOrigin.startY) >= 8) {
          clearNavPress();
        }
      }
      return;
    }
    if (navDrag.surface !== surface || e.pointerId !== navPressOrigin?.pointerId) return;
    e.preventDefault();
    const container = (e.currentTarget as HTMLElement).parentElement;
    if (!container) return;
    const siblings = [...container.querySelectorAll<HTMLElement>('[data-nav-entry]')];
    if (siblings.length === 0) return;
    const coord = surface === 'mobile' ? e.clientX : e.clientY;
    let nextOver = navDrag.fromIndex;
    for (let i = 0; i < siblings.length; i += 1) {
      const rect = siblings[i]!.getBoundingClientRect();
      const mid = surface === 'mobile' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
      if (i < navDrag.fromIndex && coord < mid) {
        nextOver = i;
        break;
      }
      if (i > navDrag.fromIndex && coord > mid) {
        nextOver = i;
      }
    }
    if (nextOver !== navDrag.overIndex) {
      navDrag = { ...navDrag, overIndex: nextOver };
    }
  }

  function handleNavPointerUp(e: PointerEvent, surface: NavSurface): void {
    if (e.pointerId !== navPressOrigin?.pointerId) return;
    const active = navDrag;
    clearNavPress();
    if (!active || active.surface !== surface) return;
    try {
      const el = e.currentTarget as HTMLElement;
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors.
    }
    suppressNavClickUntil = Date.now() + 350;
    if (active.fromIndex !== active.overIndex && store.viewConfig.nav[surface][active.fromIndex]?.id === active.entryId) {
      store.reorderNav(surface, active.fromIndex, active.overIndex);
    }
    navDrag = null;
  }

  function handleNavPointerCancel(): void {
    clearNavPress();
    navDrag = null;
  }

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
      store.onboardingOpen ||
      store.templatesDialogOpen || store.saveTemplateTaskId !== null ||
      store.taskMenu !== null || store.priorityMenu !== null || store.batchPriorityMenu !== null ||
      Boolean(sortMenuEl?.isOpen) ||
      store.editingCustomPageId !== null ||
      store.detailTaskId !== null ||
      store.dueDialogTaskId !== null ||
      store.tagDialogTaskId !== null ||
      store.moveDialogTaskId !== null ||
      store.batchDialogMode !== null ||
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
    });
  }

  function handleGlobalKeydown(e: KeyboardEvent): void {
    if (!store.ready || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (isEditableElement(e.target) || isEditableElement(document.activeElement)) return;
    if (e.key === 'Escape' && !hasOpenDialog() && !store.selectionMode && !store.activeSwipeRowKey && store.closeOpenFilter) {
      e.preventDefault();
      store.closeOpenFilter();
      return;
    }
    if (hasOpenDialog()) return;

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      store.undoLast();
      return;
    }

    if (store.selectionMode && e.key === 'Escape') {
      e.preventDefault();
      store.clearSelection();
      return;
    }

    if (store.activeSwipeRowKey && e.key === 'Escape') {
      e.preventDefault();
      store.activeSwipeRowKey = null;
      return;
    }

    if (!store.outlineMode || !supportsTreeToolbar || store.plainList) return;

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

  $effect.pre(() => {
    const scheme = store.m3eScheme;
    document.documentElement.dataset.scheme = scheme;
    document.documentElement.style.colorScheme = scheme === 'auto' ? 'light dark' : scheme;
  });

  onMount(() => {
    void store.init();
    const removeMenuBack = store.registerNativeBackHandler(() => {
      if (!sortMenuEl?.isOpen) return false;
      sortMenuEl.hide();
      return true;
    });
    const onVis = () => {
      if (!store.ready) return;
      if (document.visibilityState === 'visible') {
        store.refreshClock();
        store.sync.handleForegroundResume();
      } else {
        store.sync.handleBackgroundHide();
      }
    };
    const onPageHide = () => { if (store.ready) store.sync.handleBackgroundHide(); };
    const onOnline = () => { if (store.ready) store.sync.handleOnline(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    return () => {
      removeMenuBack();
      clearNavPress();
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
  color={store.viewConfig.themeColor}
  scheme={store.m3eScheme}
  variant="tonal-spot"
  motion="expressive"
>
  <div class="app-shell" inert={store.globalQuickAddOpen}>
    <!-- Desktop navigation rail (drop any task to pin) -->
    <aside
      class="rail-wrap"
      inert={!store.ready}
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
        {#each store.viewConfig.nav.desktop as entry, idx (entry.id)}
          {@const resolved = resolveNavEntryTarget(entry, store.state)}
          <m3e-nav-item
            use:syncSelected={store.isNavEntrySelected(entry)}
            class:nav-item-dragging={navDrag?.surface === 'desktop' && navDrag.fromIndex === idx}
            class:nav-drop-before={navDrag?.surface === 'desktop' && navDrag.overIndex === idx && idx < navDrag.fromIndex}
            class:nav-drop-after={navDrag?.surface === 'desktop' && navDrag.overIndex === idx && idx > navDrag.fromIndex}
            data-nav-entry={entry.id}
            data-nav-kind={entry.kind}
            onpointerdown={(e: PointerEvent) => handleNavPointerDown(e, 'desktop', idx, entry.id)}
            onpointermove={(e: PointerEvent) => handleNavPointerMove(e, 'desktop')}
            onpointerup={(e: PointerEvent) => handleNavPointerUp(e, 'desktop')}
            onpointercancel={handleNavPointerCancel}
            oncontextmenu={(e: MouseEvent) => {
              if (navDrag || navPressOrigin) e.preventDefault();
            }}
            onclick={() => {
              if (Date.now() < suppressNavClickUntil) return;
              store.openNavEntry(entry, { surface: 'desktop', entryId: entry.id });
            }}
          >
            <span slot="icon" class="nav-icon-box" style:color={(resolved.status === 'ok' ? resolved.iconColor : undefined) ?? (entry.kind === 'task' ? 'var(--md-sys-color-on-surface-variant)' : undefined)}>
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
      <header class="top-header" class:has-list-tools={showHeaderControls && !!store.plainListKey}>
        {#if store.isDrilledDown}
          <div class="header-leading">
            <m3e-icon-button
              aria-label="返回上一级"
              onclick={() => store.navigateBackOneLevel()}
            >
              <Icon name="arrowBack" size={22} />
            </m3e-icon-button>
            <nav class="breadcrumb-line" aria-label="路径">
              {#if store.pinnedRootTaskId === null}
                <m3e-button variant="text" size="extra-small" onclick={() => store.zoomInto(null)}>
                  {store.builtinRoute === 'inbox' ? '收集箱' : '待办'}
                </m3e-button>
              {/if}
              {#each store.visibleZoomBreadcrumb as crumb, idx (crumb.id)}
                {#if store.pinnedRootTaskId === null || idx > 0}
                  <span class="crumb-sep">/</span>
                {/if}
                <m3e-button variant="text" size="extra-small" onclick={() => store.zoomInto(crumb.id)}>
                  {crumb.title}
                </m3e-button>
              {/each}
            </nav>
          </div>
        {/if}

        <h1 class="page-title" title={headerTitle}>
          <span class="title-name">{headerTitle}</span>
          {#if store.plainRows}
            <span class="title-count">{store.plainRows.length}</span>
          {:else if store.builtinRoute === 'tasks' && store.zoomTask === null && store.counts.active > 0 && !store.taskDisplayMatches}
            <span class="title-count">{store.counts.active}</span>
          {:else if store.builtinRoute === 'inbox' && store.zoomTask === null && store.counts.inboxRoots > 0 && !store.taskDisplayMatches && store.inboxMode === 'list'}
            <span class="title-count">{store.counts.inboxRoots}</span>
          {/if}
        </h1>

        <div class="header-actions">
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
          {#if showHeaderControls}
            {#if store.plainListKey}
              {@const listKey = store.plainListKey}
              <ListModeSwitch
                plain={Boolean(store.plainList)}
                onchange={(enabled) => store.updatePlainList(listKey, { enabled })}
              />
            {/if}
            {#if supportsTreeToolbar || store.plainList}
              <m3e-button
                class="header-tool"
                variant="text"
                size="small"
                aria-label={`${store.plainList ? '平铺排序' : '排序与显示'}：${sortLabel}`}
                aria-haspopup="menu"
                title={`排序与显示：${sortLabel}`}
                onclick={(e: MouseEvent) => void sortMenuEl?.toggle(e.currentTarget as HTMLElement)}
              >
                <span class="tool-content"><Icon name="sort" size={22} /><span class="tool-label">{sortLabel}</span></span>
              </m3e-button>
            {/if}
            <m3e-button
              bind:this={pageFilterTrigger}
              class="header-tool"
              variant="text"
              size="small"
              aria-label={filterCount ? `筛选，已应用 ${filterCount} 个条件` : '筛选'}
              aria-expanded={pageFilterOpen}
              aria-controls={pageFilterOpen ? 'page-filter-panel' : undefined}
              title={pageFilterOpen ? '收起筛选' : '展开筛选'}
              onclick={togglePageFilter}
            >
              <span class="tool-content">
                <span class="filter-symbol" class:filtered={filterCount > 0}><Icon name="filterAlt" size={22} /></span>
                <span class="tool-label">筛选</span>
                <span class="filter-arrow" class:open={pageFilterOpen}><Icon name="expandMore" size={16} /></span>
              </span>
            </m3e-button>
          {/if}
          {#if store.builtinRoute === 'trash' && store.trashItems.length > 0}
            <m3e-button variant="outlined" size="small" onclick={() => store.requestEmptyTrash()}>
              <Icon slot="icon" name="deleteForever" size={18} />
              清空回收站
            </m3e-button>
          {/if}
        </div>
      </header>

      {#if store.saveFailure}
        <div class="save-warning" role="alert">
          {#if store.saveFailure === 'stale'}
            <span>另一窗口已更新待办。这里的修改尚未保存，请先导出备份，再重新打开应用。</span>
          {:else}
            <span>修改尚未保存。请释放存储空间后重试，或先导出备份。</span>
            <m3e-button variant="tonal" size="small" disabled={store.retryingSave} onclick={() => void store.retrySave()}>重试</m3e-button>
          {/if}
          <m3e-button variant="text" size="small" onclick={() => store.openSettingsSection('backup')}>备份设置</m3e-button>
        </div>
      {/if}
      <div bind:this={scrollBody} class="scroll-body" class:has-fab={showInboxTriageFab || showAddFab || store.selectionMode} class:has-triage={showInboxTriageFab && !store.selectionMode}>
        {#key destinationKey}
        <div class="content-column" class:wide={isWideView} class:destination-enter={store.ready && !isLazyView}>
          {#if store.loadFailed}
            <div class="empty-state" role="alert">
              <p class="empty-title">无法读取本机数据</p>
              <p class="empty-hint">请允许本地存储或释放空间后重试。不要清除应用数据。</p>
              <m3e-button variant="tonal" onclick={() => location.reload()}>重新读取</m3e-button>
            </div>
          {:else if !store.ready}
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
            {#if supportsTaskFilter && (pageFilterOpen || filterCount)}
              <FilterControls bind:open={pageFilterOpen} pageTrigger={pageFilterTrigger} />
            {/if}

            {#if store.outlineMode && supportsTreeToolbar}
              <div class="outline-bar" role="status">
                <div class="outline-bar-info">
                  <strong>键盘整理</strong>
                  <span><span class="kbd">↑</span><span class="kbd">↓</span> 移动</span>
                  <span><span class="kbd">←</span><span class="kbd">→</span> 折展</span>
                  <span><span class="kbd">Tab</span> / <span class="kbd">Shift+Tab</span> 调整层级</span>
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
              <div class="inline-quick-add-desktop">
                <QuickAdd
                  parentId={store.zoomTask.id}
                  expandParentKey={store.zoomTask.id}
                  placeholder={`在「${store.zoomTask.title}」下添加子项…`}
                />
              </div>
              {#if store.mainRows.length > 0}
                <TreeList
                  rows={store.mainRows}
                  context="main"
                  footerAddLabel="添加子项"
                  onFooterAdd={() => store.openQuickAdd({ parentId: store.zoomTask!.id })}
                />
              {:else if store.taskDisplayMatches}
                {@render noFilterMatches()}
              {:else if store.plainList}
                {@render noPlainItems()}
              {:else}
                <div class="empty-state">
                  <p class="empty-title">暂无子项</p>
                  <p class="empty-hint">添加一条子项，把这件事拆成几步。</p>
                  <m3e-button
                    variant="tonal"
                    size="small"
                    onclick={() => store.openQuickAdd({ parentId: store.zoomTask!.id })}
                  >
                    <Icon slot="icon" name="add" size={18} />
                    添加子项
                  </m3e-button>
                </div>
              {/if}
            {:else if store.activeCustomPage}
              {@const currentPage = store.activeCustomPage}
              {#await loadCustomPage()}
                <div class="empty-state"><p class="empty-hint">加载中…</p></div>
              {:then mod}
                <div class="destination-enter destination-stack"><mod.default page={currentPage} /></div>
              {:catch}
                {@render loadError()}
              {/await}
            {:else if store.activePinnedTag && pinnedTagProjection}
              <div class="inline-quick-add-desktop">
                <QuickAdd
                  status="active"
                  tagIds={[store.activePinnedTag.id]}
                  placeholder={`添加 #${store.activePinnedTag.name} 的待办…`}
                />
              </div>
              {#if pinnedTagProjection.rows.length > 0}
                <TreeList
                  rows={pinnedTagProjection.rows}
                  context={`pinned-tag:${store.activePinnedTag.id}`}
                  keyPrefix={`pinned-tag:${store.activePinnedTag.id}:`}
                  footerAddLabel={`添加 #${store.activePinnedTag.name} 待办`}
                  onFooterAdd={() =>
                    store.openQuickAdd({
                      parentId: null,
                      status: 'active',
                      tagIds: [store.activePinnedTag!.id],
                    })}
                />
              {:else if store.taskDisplayMatches}
                {@render noFilterMatches()}
              {:else if store.plainList}
                {@render noPlainItems()}
              {:else}
                <div class="empty-state">
                  <Icon name="label" size={32} />
                  <p class="empty-title">暂无待办</p>
                  <m3e-button
                    variant="tonal"
                    size="small"
                    onclick={() =>
                      store.openQuickAdd({
                        parentId: null,
                        status: 'active',
                        tagIds: [store.activePinnedTag!.id],
                      })}
                  >
                    <Icon slot="icon" name="add" size={18} />
                    添加 #{store.activePinnedTag.name} 待办
                  </m3e-button>
                </div>
              {/if}
            {:else if store.builtinRoute === 'tasks'}
              <div class="inline-quick-add-desktop">
                <QuickAdd
                  placeholder={store.createDefaults.defaultDestination === 'inbox'
                    ? '先记到收集箱，回车继续（支持 @明天 !高 #标签）…'
                    : '记一条待办，回车继续（支持 @明天 !高 #标签）…'}
                  onSubmitted={() => {
                    if (store.createDefaults.defaultDestination === 'inbox') {
                      M3eSnackbar.open('已记入收集箱', { duration: 2200 });
                    }
                  }}
                />
              </div>

              {#if store.focusRows.length > 0}
                <section class="focus-band" aria-label="今日焦点">
                  <div class="section-bar">
                    <div class="section-heading">
                      <m3e-icon-button
                        size="extra-small"
                        aria-label={store.focusCollapsed ? '展开今日焦点' : '折叠今日焦点'}
                        onclick={() => (store.focusCollapsed = !store.focusCollapsed)}
                        aria-expanded={!store.focusCollapsed}
                      >
                        <Icon name="chevronRight" class="disclosure-icon" size={18} />
                      </m3e-icon-button>
                      <span class="focus-star-icon"><Icon name="star" size={17} /></span>
                      <span>今日焦点</span>
                      <span class="title-count">{store.focusRoots.length}</span>
                    </div>
                    <div class="section-heading-actions">
                      {#if store.carriedFocusCount > 0}
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => store.clearFocusItems('carried')}
                        >
                          清理延续焦点 ({store.carriedFocusCount})
                        </m3e-button>
                      {/if}
                      <m3e-button
                        variant="text"
                        size="extra-small"
                        onclick={() => store.clearFocusItems('all')}
                      >
                        {store.taskDisplayMatches ? '移出筛选结果' : '清空焦点'}
                      </m3e-button>
                    </div>
                  </div>
                  {#if !store.focusCollapsed}
                    <TreeList rows={store.focusRows} context="focus" keyPrefix="focus:" />
                  {/if}
                </section>
              {/if}

              {#if store.mainRows.length > 0}
                <TreeList
                  rows={store.mainRows}
                  context="main"
                  footerAddLabel="添加待办"
                  onFooterAdd={() => store.openQuickAdd({ parentId: null, status: 'active' })}
                />
              {:else if store.taskDisplayMatches}
                {#if store.focusRows.length === 0}{@render noFilterMatches()}{/if}
              {:else if store.plainList}
                {@render noPlainItems()}
              {:else}
                <div class="empty-state">
                  <Icon name="checklist" size={32} />
                  <p class="empty-title">待办列表为空</p>
                  <p class="empty-hint">记下要做的事，或粘贴多行文字，选择拆成多条待办。</p>
                  <m3e-button
                    variant="tonal"
                    size="small"
                    onclick={() => store.openQuickAdd({ parentId: null, status: 'active' })}
                  >
                    <Icon slot="icon" name="add" size={18} />
                    添加待办
                  </m3e-button>
                </div>
              {/if}
            {:else if store.builtinRoute === 'inbox'}
              {#if store.inboxMode === 'list' && store.taskDisplayMatches && store.inboxRows.length === 0}
                {@render noFilterMatches()}
              {:else if store.plainRows?.length === 0}
                {@render noPlainItems()}
              {:else}
                <InboxView />
              {/if}
            {:else if store.builtinRoute === 'tags'}
              <TagsView />
            {:else if store.builtinRoute === 'board'}
              {#await loadBoard()}
                <div class="empty-state"><p class="empty-hint">加载看板…</p></div>
              {:then mod}
                <div class="destination-enter destination-stack"><mod.default /></div>
              {:catch}
                {@render loadError()}
              {/await}
            {:else if store.builtinRoute === 'calendar'}
              {#await loadCalendar()}
                <div class="empty-state"><p class="empty-hint">加载日历…</p></div>
              {:then mod}
                <div class="destination-enter destination-stack"><mod.default /></div>
              {:catch}
                {@render loadError()}
              {/await}
            {:else if store.builtinRoute === 'search'}
              {#await loadSearch()}
                <div class="empty-state"><p class="empty-hint">加载搜索…</p></div>
              {:then mod}
                <div class="destination-enter destination-stack"><mod.default /></div>
              {:catch}
                {@render loadError()}
              {/await}
            {:else if store.builtinRoute === 'trash'}
              <TrashView />
            {:else if store.builtinRoute === 'settings'}
              {#await loadSettings()}
                <div class="empty-state" role="status"><p class="empty-hint">加载设置…</p></div>
              {:then mod}
                <div class="destination-enter destination-stack"><mod.default /></div>
              {:catch}
                {@render loadError()}
              {/await}
            {/if}
          {/if}
        </div>
        {/key}
      </div>
    </main>

    {#if (showInboxTriageFab || showAddFab) && !store.selectionMode}
      <div class="fab-stack">
        {#if showInboxTriageFab}
          {#if aiController.enabled && !store.taskDisplayMatches}
            <m3e-fab
              size="small"
              variant="secondary-container"
              aria-label="AI 整理收集箱"
              title="AI 整理收集箱"
              onclick={() => aiController.openDialog('inbox-triage')}
            >
              <Icon name="autoAwesome" size={20} />
            </m3e-fab>
          {/if}
          <m3e-fab
            size="small"
            variant="primary-container"
            aria-label="新建待办"
            title="快速新建待办"
            onclick={() => store.openQuickAdd()}
          >
            <Icon name="add" size={20} />
          </m3e-fab>
          <m3e-fab size="small" extended variant="primary" onclick={() => store.setInboxMode('process')}>
            <Icon name="playArrow" size={20} />
            <span slot="label">{store.taskDisplayMatches ? '整理筛选结果' : '开始整理'} ({triageCount})</span>
          </m3e-fab>
        {:else if showAddFab}
          <m3e-fab
            size="small"
            variant="primary"
            aria-label="新建待办"
            title="快速新建待办"
            onclick={() => store.openQuickAdd()}
          >
            <Icon name="add" size={24} />
          </m3e-fab>
        {/if}
      </div>
    {/if}

    {#if store.activeReminders.length > 0}
      <aside class="reminder-toast-stack" aria-label="到期提醒">
        {#each store.activeReminders as rem (`${rem.taskId}:${rem.fireAtMs}:${rem.offsetMinutes ?? 0}`)}
          <div class="reminder-toast" role="alert">
            <div class="reminder-toast-head">
              <Icon name="notifications" size={18} />
              <div class="reminder-toast-title">{rem.title}</div>
              <span class="reminder-toast-sub">{rem.dueLabel}</span>
              <m3e-icon-button
                size="extra-small"
                aria-label="关闭提醒"
                onclick={() => store.dismissActiveReminder(rem.taskId, rem.fireAtMs)}
              >
                <Icon name="close" size={16} />
              </m3e-icon-button>
            </div>
            <div class="reminder-toast-actions">
              <m3e-button variant="tonal" size="extra-small" onclick={() => store.snoozeTask(rem.taskId, '15m')}>
                推迟 15 分
              </m3e-button>
              <m3e-button variant="outlined" size="extra-small" onclick={() => store.snoozeTask(rem.taskId, '1h')}>
                1 小时后
              </m3e-button>
              <m3e-button variant="outlined" size="extra-small" onclick={() => store.snoozeTask(rem.taskId, 'tomorrow')}>
                明天 9:00
              </m3e-button>
              <m3e-button variant="text" size="extra-small" onclick={() => store.toggleDone(rem.taskId)}>
                完成
              </m3e-button>
            </div>
          </div>
        {/each}
      </aside>
    {/if}

    <!-- Mobile bottom navigation bar (drop any task to pin) -->
    <nav
      class="bottom-nav-wrap"
      class:nav-drop-active={store.navDropSurface === 'mobile'}
      inert={!store.ready}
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
        style:--mobile-count={store.viewConfig.nav.mobile.length}
        mode="compact"
      >
        {#each store.viewConfig.nav.mobile as entry, idx (entry.id)}
          {@const resolved = resolveNavEntryTarget(entry, store.state)}
          <m3e-nav-item
            use:syncSelected={store.isNavEntrySelected(entry)}
            class:nav-item-dragging={navDrag?.surface === 'mobile' && navDrag.fromIndex === idx}
            class:nav-drop-before={navDrag?.surface === 'mobile' && navDrag.overIndex === idx && idx < navDrag.fromIndex}
            class:nav-drop-after={navDrag?.surface === 'mobile' && navDrag.overIndex === idx && idx > navDrag.fromIndex}
            data-nav-entry={entry.id}
            data-nav-kind={entry.kind}
            onpointerdown={(e: PointerEvent) => handleNavPointerDown(e, 'mobile', idx, entry.id)}
            onpointermove={(e: PointerEvent) => handleNavPointerMove(e, 'mobile')}
            onpointerup={(e: PointerEvent) => handleNavPointerUp(e, 'mobile')}
            onpointercancel={handleNavPointerCancel}
            oncontextmenu={(e: MouseEvent) => {
              if (navDrag || navPressOrigin) e.preventDefault();
            }}
            onclick={() => {
              if (Date.now() < suppressNavClickUntil) return;
              store.openNavEntry(entry, { surface: 'mobile', entryId: entry.id });
            }}
          >
            <span slot="icon" class="nav-icon-box" style:color={(resolved.status === 'ok' ? resolved.iconColor : undefined) ?? (entry.kind === 'task' ? 'var(--md-sys-color-on-surface-variant)' : undefined)}>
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

    {#if store.selectionMode}
      <BatchActionBar visibleTaskIds={currentSelectableTaskIds} />
    {/if}
  </div>

  <!-- View & sort menu -->
  <m3e-menu bind:this={sortMenuEl} position-x="before" position-y="below">
    {#if supportsTreeToolbar || store.plainList}
      {@const plain = store.plainList}
      {@const listKey = store.plainListKey}
      {#each ['manual', 'priority', 'due'] as SortField[] as field (field)}
        <m3e-menu-item-radio
          checked={(plain?.sort ?? store.currentLevelSort) === field}
          onclick={() => {
            if (plain && listKey) store.updatePlainList(listKey, { sort: field });
            else store.setCurrentLevelSort(field);
            sortMenuEl?.hide();
          }}
        >
          {field === 'manual' ? (plain ? '按清单顺序' : '手动排序') : `按${SORT_LABELS[field]}排序`}
        </m3e-menu-item-radio>
      {/each}

      {#if listKey !== 'tags'}
        {@const showCompleted = plain?.showCompleted ?? store.viewConfig.showCompleted}
        <m3e-divider></m3e-divider>
        <m3e-menu-item onclick={() => {
          if (plain && listKey) store.updatePlainList(listKey, { showCompleted: !showCompleted });
          else store.patchViewConfig({ showCompleted: !showCompleted });
          sortMenuEl?.hide();
        }}>
          <Icon slot="icon" name={showCompleted ? 'visibilityOff' : 'visibility'} size={18} />
          {showCompleted ? '隐藏已完成' : '显示已完成'}
        </m3e-menu-item>
      {/if}

      {#if !plain}
        <m3e-menu-item
          class="desktop-only-menu-item"
          onclick={() => {
            store.toggleOutlineMode();
            sortMenuEl?.hide();
          }}
        >
          <Icon slot="icon" name="keyboard" size={18} />
          {store.outlineMode ? '退出键盘整理' : '开启键盘整理'}
        </m3e-menu-item>
      {/if}
    {/if}

    {#if store.zoomTask}
      {#if supportsTreeToolbar}
        <m3e-divider></m3e-divider>
      {/if}
      <m3e-menu-item
        onclick={() => {
          if (store.zoomTask) store.detailTaskId = store.zoomTask.id;
          sortMenuEl?.hide();
        }}
      >
        <Icon slot="icon" name="notes" size={18} />
        {store.zoomTask.nonCompletable ? '清单设置与备注…' : '详情与备注…'}
      </m3e-menu-item>
    {/if}
  </m3e-menu>

  <Overlays />
</m3e-theme>

{#snippet loadError()}
  <div class="empty-state" role="alert">
    <p class="empty-title">此页面暂时无法打开</p>
    <p class="empty-hint">请检查网络后重新加载应用，或先返回待办。</p>
    <m3e-button variant="tonal" onclick={() => store.navigate('tasks')}>返回待办</m3e-button>
    <m3e-button variant="text" disabled={Boolean(store.saveFailure)} onclick={() => location.reload()}>重新加载</m3e-button>
  </div>
{/snippet}

{#snippet noPlainItems()}
  <div class="empty-state" role="status">
    <Icon name="checklist" size={32} />
    <p class="empty-title">没有可显示的末级待办</p>
    <p class="empty-hint">平铺只显示没有子项的待办。切回树状可查看上级清单。</p>
    {#if store.plainListKey}
      <m3e-button variant="tonal" onclick={() => store.updatePlainList(store.plainListKey!, { enabled: false })}>切回树状</m3e-button>
    {/if}
  </div>
{/snippet}

{#snippet noFilterMatches()}
  <div class="empty-state" role="status">
    <Icon name="filterList" size={32} />
    <p class="empty-title">没有符合筛选条件的待办</p>
    <p class="empty-hint">可调整条件或清除筛选，查看此处的所有待办。</p>
    <m3e-button variant="tonal" onclick={() => store.setTaskDisplayFilter({})}>显示全部</m3e-button>
  </div>
{/snippet}

<style>
  /* A deep zoom path must never displace the list or its controls. */
  .header-leading .breadcrumb-line {
    min-width: 0;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: thin;
  }

  .breadcrumb-line > * {
    flex-shrink: 0;
  }

  .header-tool {
    min-width: 48px;
    min-height: 48px;
    --m3e-button-container-height: max(48px, 2.5rem);
    --m3e-button-leading-space: 10px;
    --m3e-button-trailing-space: 10px;
  }

  .tool-content, .filter-symbol, .filter-arrow {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .filter-arrow.open {
    transform: rotate(180deg);
  }

  .filter-symbol.filtered {
    position: relative;
  }

  .filter-symbol.filtered::after {
    content: '';
    position: absolute;
    inset: -3px -4px auto auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--md-sys-color-primary);
  }

  @media (max-width: 680px) {
    .header-tool {
      --m3e-button-leading-space: 0px;
      --m3e-button-trailing-space: 0px;
    }

    .tool-label, .filter-arrow {
      display: none;
    }

    .header-tool[aria-expanded='true'] .tool-content {
      border-bottom: 2px solid currentColor;
      padding-block: 2px;
    }

    .header-actions {
      gap: 0;
      --mode-padding: 6px;
    }

    .has-list-tools {
      column-gap: 4px;
      padding-inline: calc(12px + env(safe-area-inset-left, 0px)) calc(6px + env(safe-area-inset-right, 0px));
    }
  }

  @media (max-width: 359px) {
    .header-actions {
      --mode-direction: column;
      --mode-height: max(56px, 3.5rem);
      --m3e-segmented-button-start-shape: 14px;
      --m3e-segmented-button-end-shape: 14px;
    }
  }

  .destination-stack {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  @media (prefers-reduced-motion: no-preference) {
    .destination-enter {
      animation: destination-in var(--motion-enter) var(--motion-ease);
    }
  }

  @keyframes destination-in {
    from { opacity: 0.72; translate: 0 4px; }
    to { opacity: 1; translate: 0 0; }
  }
</style>
