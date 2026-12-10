import { SvelteSet } from 'svelte/reactivity';
import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  addMenuItem,
  addNavEntry,
  applyBoardDrop,
  applyIcsImport,
  applyUndo,
  clearFocus,
  clearNavEntries,
  combineDateAndTime,
  commitProposal,
  completeAllChildren,
  countTasksByStatus,
  createDefaultMenu,
  createDefaultNav,
  createDefaultRowDisplay,
  createDefaultViewConfig,
  createEmptyState,
  createTag,
  createTask,
  createTasksFromOutline,
  createUndoEntry,
  deleteTag,
  emptyTrash,
  exportCsv,
  exportIcs,
  exportMarkdown,
  exportSnapshot,
  formatLocalIso,
  formatLocalYmd,
  getBreadcrumb,
  getEffectiveSort,
  listActiveTags,
  moveMenuItem,
  moveNavEntry,
  moveRowField,
  moveTask,
  parseSnapshotToState,
  projectFocusRows,
  projectInboxQueue,
  projectTagGroups,
  projectTrashItems,
  projectTreeRows,
  purgeTask,
  renameTag,
  reorderFocusTask,
  replaceViewConfig,
  rescheduleCalendarEntry,
  resolveNavEntryTarget,
  restoreTask,
  removeMenuItem,
  removeNavEntry,
  softDeleteTask,
  toggleTaskDone,
  triageInboxTask,
  updateTask,
  updateViewConfig,
  type AppState,
  type BoardDimension,
  type BoardDropInput,
  type BuiltinViewId,
  type CalendarEntryKind,
  type CalendarMode,
  type CreateTaskInput,
  type CustomPageConfig,
  type DueBucketId,
  type ExplicitPriority,
  type IcsExportMode,
  type IcsImportResult,
  type MoveTaskOptions,
  type NavEntryRef,
  type NavSurface,
  type OutlineNode,
  type PageSectionConfig,
  type ProjectedRow,
  type Proposal,
  type ProposalCommitResult,
  type RowFieldKey,
  type SortField,
  type TaskFilterSpec,
  type TaskPatch,
  type ThemePreference,
  type UndoEntry,
  type ViewConfig,
} from '@siutracker/core';
import type { ExternalCalendarEvent, PendingCaptureItem } from './androidBridge';
import { AndroidController } from './androidController.svelte';
import { formatShortDate } from './dateFormat';
import { dexieStorage, loadLocalUiPrefs, saveLocalUiPrefs } from './db';
import { SORT_LABELS } from './priorityMeta';
import {
  getNotificationPermission,
  requestNotificationPermission,
  WebReminderScheduler,
  type NotificationPermissionState,
} from './reminders';
import { SyncController } from './syncController.svelte';

export type InboxMode = 'list' | 'process';
export type DropPosition = 'before' | 'inside' | 'after';

export type ActiveDestination =
  | { kind: 'builtin-view'; view: BuiltinViewId }
  | { kind: 'custom-page'; pageId: string; entryRef?: { surface?: NavSurface; groupId?: string; entryId: string }; label?: string }
  | { kind: 'tag'; tagId: string; entryRef?: { surface?: NavSurface; groupId?: string; entryId: string }; label?: string }
  | { kind: 'task'; taskId: string; entryRef?: { surface?: NavSurface; groupId?: string; entryId: string }; label?: string };

export interface MenuRequest {
  taskId: string;
  anchor: HTMLElement;
  nonce: number;
}

export interface PendingOutlinePaste {
  rawText: string;
  nodes: OutlineNode[];
  baseInput: Omit<CreateTaskInput, 'title'>;
  onPasteSingle: (singleLine: string) => void;
}

export interface PendingBoardDateDrop {
  drop: BoardDropInput;
  suggestedYmd: string;
  bucket: DueBucketId;
}

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
}

const MAX_UNDO_DEPTH = 30;

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

class AppStore {
  state = $state<AppState>(createEmptyState());
  ready = $state(false);
  activeDest = $state<ActiveDestination>({ kind: 'builtin-view', view: 'tasks' });
  zoomTaskId = $state<string | null>(null);
  inboxMode = $state<InboxMode>('list');
  inboxSkippedIds = $state<string[]>([]);
  focusCollapsed = $state(false);
  outlineMode = $state(false);
  activeRowKey = $state<string | null>(null);

  localThemeOverride = $state<ThemePreference | null>(null);
  notificationsEnabled = $state(false);
  notificationPermission = $state<NotificationPermissionState>(getNotificationPermission());

  // Ephemeral view parameters for secondary M2 views
  boardDimension = $state<BoardDimension>('priority');
  boardParentId = $state<string | null>(null);
  boardTagFilter = $state<string[]>([]);
  calendarMode = $state<CalendarMode>('month');
  calendarAnchorYmd = $state(formatLocalYmd(new Date()));
  calendarSidebarOpen = $state(false);
  searchFilter = $state<TaskFilterSpec>({});

  expandedIds = new SvelteSet<string>();
  expandedDoneGroupKeys = new SvelteSet<string>();
  collapsedTagKeys = new SvelteSet<string>();

  addingChildTarget = $state<{ parentId: string; context: string } | null>(null);
  editingRowKey = $state<string | null>(null);
  quickTagGroupKey = $state<string | null>(null);

  draggingTaskId = $state<string | null>(null);
  draggingContext = $state<string | null>(null);
  draggingBoardColId = $state<string | null>(null);
  draggingCalendarKind = $state<CalendarEntryKind | null>(null);
  dropTarget = $state<{ rowKey: string; taskId: string; position: DropPosition; context: string } | null>(null);
  navDropSurface = $state<NavSurface | null>(null);

  // Overlays & modals
  persistentMenuOpen = $state(false);
  navEditorOpen = $state(false);
  globalQuickAddOpen = $state(false);
  editingCustomPageId = $state<string | null>(null);
  detailTaskId = $state<string | null>(null);
  taskMenu = $state<MenuRequest | null>(null);
  priorityMenu = $state<MenuRequest | null>(null);
  dueDialogTaskId = $state<string | null>(null);
  tagDialogTaskId = $state<string | null>(null);
  moveDialogTaskId = $state<string | null>(null);
  renameTagId = $state<string | null>(null);
  pendingOutlinePaste = $state<PendingOutlinePaste | null>(null);
  pendingBoardDateDrop = $state<PendingBoardDateDrop | null>(null);
  confirmDialog = $state<ConfirmRequest | null>(null);

  todayYmd = $state(formatLocalYmd(new Date()));
  nowLocalIso = $state(formatLocalIso(new Date()));

  private undoStack: UndoEntry[] = [];
  private menuNonce = 0;
  private persistChain: Promise<void> = Promise.resolve();
  private midnightTimer: number | null = null;
  private initialized = false;
  private reminderScheduler = new WebReminderScheduler((items) => {
    for (const item of items) {
      if (getNotificationPermission() === 'granted' && typeof Notification !== 'undefined') {
        try {
          new Notification(item.title, {
            body: `到期提醒 · ${item.dueLabel.replace('T', ' ')}`,
            tag: `siutracker-${item.taskId}`,
          });
        } catch {
          // Ignore browser restriction when firing outside worker context.
        }
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        M3eSnackbar.open(`提醒：${item.title}`, '查看', {
          duration: 6000,
          actionCallback: () => (this.detailTaskId = item.taskId),
        });
      }
    }
  });

  readonly sync = new SyncController({
    getState: () => this.state,
    applySyncedState: (next) => this.applyExternalState(next),
    nowIso: () => this.nowIso(),
    nextId: () => generateId(),
  });
  private overlayBackHandlers: Array<() => boolean> = [];

  registerNativeBackHandler(handler: () => boolean): () => void {
    this.overlayBackHandlers.push(handler);
    return () => {
      const idx = this.overlayBackHandlers.indexOf(handler);
      if (idx !== -1) this.overlayBackHandlers.splice(idx, 1);
    };
  }


  readonly android = new AndroidController({
    getState: () => this.state,
    getTodayYmd: () => this.todayYmd,
    importCapturedItems: (items) => this.importCapturedItems(items),
    openTask: (taskId) => {
      const target = this.state.tasks[taskId];
      if (target && target.deletedAt === null) {
        this.detailTaskId = taskId;
      }
    },
    onResume: () => {
      this.refreshClock();
      this.sync.handleForegroundResume();
    },
    onPause: () => {
      this.sync.handleBackgroundHide();
    },
    handleBack: () => this.handleNativeBack(),
  });

  viewConfig = $derived(this.state.viewConfig);
  rowDisplay = $derived(this.state.viewConfig.rowDisplay);
  createDefaults = $derived(this.state.viewConfig.createDefaults);

  effectiveTheme = $derived<ThemePreference>(
    this.localThemeOverride ?? this.state.viewConfig.theme,
  );
  m3eScheme = $derived<'auto' | 'light' | 'dark'>(
    this.effectiveTheme === 'system' ? 'auto' : this.effectiveTheme,
  );

  counts = $derived(countTasksByStatus(this.state.tasks));
  carriedFocusCount = $derived(this.counts.carriedFocus(this.todayYmd));
  tags = $derived(listActiveTags(this.state.tags));

  builtinRoute = $derived<BuiltinViewId | null>(
    this.activeDest.kind === 'builtin-view' ? this.activeDest.view : null,
  );

  pinnedTargetStatus = $derived.by(() => {
    const dest = this.activeDest;
    if (dest.kind === 'builtin-view') return { status: 'ok' as const };
    if (dest.kind === 'custom-page') {
      const page = this.state.viewConfig.customPages.find((p) => p.id === dest.pageId);
      return page
        ? { status: 'ok' as const }
        : { status: 'deleted' as const, fallbackKind: 'custom-page' as const, label: dest.label ?? '已删除页面' };
    }
    if (dest.kind === 'tag') {
      const tag = this.state.tags[dest.tagId];
      return tag && tag.deletedAt === null
        ? { status: 'ok' as const }
        : { status: 'deleted' as const, fallbackKind: 'tag' as const, label: dest.label ?? '目标已删除' };
    }
    const task = this.state.tasks[dest.taskId];
    return task && task.deletedAt === null
      ? { status: 'ok' as const }
      : { status: 'deleted' as const, fallbackKind: 'task' as const, label: dest.label ?? '目标已删除' };
  });

  activeCustomPage = $derived.by<CustomPageConfig | null>(() => {
    const dest = this.activeDest;
    if (dest.kind !== 'custom-page') return null;
    return this.state.viewConfig.customPages.find((p) => p.id === dest.pageId) ?? null;
  });

  activePinnedTag = $derived(
    this.activeDest.kind === 'tag'
      ? (this.state.tags[this.activeDest.tagId]?.deletedAt === null
          ? this.state.tags[this.activeDest.tagId]!
          : null)
      : null,
  );

  zoomTask = $derived.by(() => {
    const id = this.zoomTaskId ?? (this.activeDest.kind === 'task' ? this.activeDest.taskId : null);
    if (!id) return null;
    const task = this.state.tasks[id];
    return task && task.deletedAt === null ? task : null;
  });

  zoomBreadcrumb = $derived(this.zoomTask ? getBreadcrumb(this.state.tasks, this.zoomTask.id) : []);

  focusRows = $derived(
    this.builtinRoute === 'tasks' && this.zoomTask === null
      ? projectFocusRows(
          this.state,
          this.expandedIds,
          this.expandedDoneGroupKeys,
          this.state.viewConfig.showCompleted,
          this.todayYmd,
          this.nowLocalIso,
        )
      : [],
  );

  mainRows = $derived(
    projectTreeRows(this.state, {
      scope: 'active',
      rootId: this.zoomTask?.id ?? null,
      expandedIds: this.expandedIds,
      expandedDoneGroupKeys: this.expandedDoneGroupKeys,
      showCompleted: this.state.viewConfig.showCompleted,
      todayYmd: this.todayYmd,
      nowLocalIso: this.nowLocalIso,
    }),
  );

  inboxRows = $derived(
    projectTreeRows(this.state, {
      scope: 'inbox',
      expandedIds: this.expandedIds,
      expandedDoneGroupKeys: this.expandedDoneGroupKeys,
      showCompleted: this.state.viewConfig.showCompleted,
      todayYmd: this.todayYmd,
      nowLocalIso: this.nowLocalIso,
      keyPrefix: 'inbox:',
    }),
  );

  inboxQueue = $derived.by(() => {
    const queue = projectInboxQueue(this.state);
    if (this.inboxSkippedIds.length === 0) return queue;
    const skipped = new Set(this.inboxSkippedIds);
    return [...queue.filter((t) => !skipped.has(t.id)), ...queue.filter((t) => skipped.has(t.id))];
  });

  tagGroups = $derived(
    this.builtinRoute === 'tags'
      ? projectTagGroups(
          this.state,
          this.expandedIds,
          this.expandedDoneGroupKeys,
          this.state.viewConfig.showCompleted,
          this.todayYmd,
          this.nowLocalIso,
        )
      : [],
  );

  trashItems = $derived(this.builtinRoute === 'trash' ? projectTrashItems(this.state) : []);

  visibleOutlineRows = $derived<ProjectedRow[]>(
    this.zoomTask !== null
      ? this.mainRows
      : this.builtinRoute === 'tasks'
        ? this.mainRows
        : this.builtinRoute === 'inbox' && this.inboxMode === 'list'
          ? this.inboxRows
          : [],
  );

  currentLevelSort = $derived<SortField>(
    getEffectiveSort(this.zoomTask?.id ?? null, this.state.tasks, this.state.viewConfig.defaultSort),
  );

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const [loaded, ui] = await Promise.all([dexieStorage.load(), loadLocalUiPrefs()]);
    if (loaded) this.state = loaded;
    this.expandedIds.clear();
    for (const id of ui.expandedIds) this.expandedIds.add(id);
    this.expandedDoneGroupKeys.clear();
    for (const key of ui.expandedDoneGroupKeys) this.expandedDoneGroupKeys.add(key);
    this.localThemeOverride = ui.localThemeOverride;
    this.notificationsEnabled = ui.notificationsEnabled;
    this.notificationPermission = getNotificationPermission();
    this.openNavEntry(this.state.viewConfig.defaultHomeTarget);
    this.ready = true;
    this.scheduleMidnightRollover();
    this.syncReminders();
    void this.sync.init(this.state);
    void this.android.init();
  }

  dispose(): void {
    if (this.midnightTimer !== null) {
      window.clearTimeout(this.midnightTimer);
      this.midnightTimer = null;
    }
    this.reminderScheduler.clear();
    this.sync.dispose();
    this.android.dispose();
  }

  refreshClock(): void {
    const now = new Date();
    this.todayYmd = formatLocalYmd(now);
    this.nowLocalIso = formatLocalIso(now);
    this.notificationPermission = getNotificationPermission();
    this.scheduleMidnightRollover();
    this.syncReminders();
  }

  private syncReminders(): void {
    const defaultTime = this.state.viewConfig.createDefaults.defaultDateReminderTime;
    if (this.android.isNative) {
      this.android.syncReminders(this.state.tasks, defaultTime, this.notificationsEnabled);
      return;
    }
    this.reminderScheduler.sync(this.state.tasks, defaultTime, this.notificationsEnabled);
  }

  async setNotificationsEnabled(enabled: boolean): Promise<void> {
    if (enabled) {
      if (this.android.isNative) {
        const status = await this.android.requestReminderPermission();
        this.notificationPermission = status?.notificationsGranted ? 'granted' : 'denied';
        if (!status?.notificationsGranted) {
          M3eSnackbar.open('通知权限已被拒绝，请在系统应用设置中开启。', { duration: 4000 });
          this.notificationsEnabled = false;
          this.persistUi();
          return;
        }
        if (!status.canScheduleExactAlarms && status.sdkInt >= 31) {
          M3eSnackbar.open('已开启提醒（当前为近似时刻，可在下方开启精确闹钟权限）。', { duration: 4500 });
        }
      } else {
        const perm = await requestNotificationPermission();
        this.notificationPermission = perm;
        if (perm === 'denied') {
          M3eSnackbar.open('浏览器通知权限已被拒绝，请在站点设置中开启。', { duration: 4000 });
          this.notificationsEnabled = false;
          this.persistUi();
          return;
        }
        if (perm === 'unsupported') {
          M3eSnackbar.open('当前浏览器不支持系统通知，将在页面打开时通过底部提示提醒。', { duration: 4000 });
        }
      }
    }
    this.notificationsEnabled = enabled;
    this.persistUi();
    this.syncReminders();
  }

  private async importCapturedItems(items: PendingCaptureItem[]): Promise<void> {
    let next = this.state;
    let added = 0;
    const fallbackIso = this.nowIso();
    for (const item of items) {
      if (next.tasks[item.id]) continue;
      const res = createTask(
        next,
        { title: item.title, note: item.note, status: 'inbox' },
        item.createdAtIso || fallbackIso,
        this.todayYmd,
        () => item.id,
      );
      if (res.task) {
        next = res.state;
        added += 1;
      }
    }
    if (added > 0) {
      this.commit(next);
      await this.persistChain;
      M3eSnackbar.open(`已合入 ${added} 条快捷记录到收集箱`, { duration: 3500 });
    }
  }

  private handleNativeBack(): boolean {
    if (this.confirmDialog) {
      this.confirmDialog = null;
      return true;
    }
    for (let i = this.overlayBackHandlers.length - 1; i >= 0; i--) {
      if (this.overlayBackHandlers[i]!()) return true;
    }
    if (this.pendingOutlinePaste) {
      this.pendingOutlinePaste = null;
      return true;
    }
    if (this.pendingBoardDateDrop) {
      this.pendingBoardDateDrop = null;
      return true;
    }
    if (this.taskMenu) {
      this.taskMenu = null;
      return true;
    }
    if (this.priorityMenu) {
      this.priorityMenu = null;
      return true;
    }
    if (this.dueDialogTaskId) {
      this.dueDialogTaskId = null;
      return true;
    }
    if (this.tagDialogTaskId) {
      this.tagDialogTaskId = null;
      return true;
    }
    if (this.moveDialogTaskId) {
      this.moveDialogTaskId = null;
      return true;
    }
    if (this.renameTagId) {
      this.renameTagId = null;
      return true;
    }
    if (this.globalQuickAddOpen) {
      this.globalQuickAddOpen = false;
      return true;
    }
    if (this.editingCustomPageId) {
      this.editingCustomPageId = null;
      return true;
    }
    if (this.navEditorOpen) {
      this.navEditorOpen = false;
      return true;
    }
    if (this.persistentMenuOpen) {
      this.persistentMenuOpen = false;
      return true;
    }
    if (this.detailTaskId) {
      this.detailTaskId = null;
      return true;
    }
    if (this.zoomTaskId) {
      this.zoomTaskId = null;
      return true;
    }
    return false;
  }

  copyExternalCalendarEventToTask(ev: ExternalCalendarEvent): void {
    const now = this.nowIso();
    const scheduledHasTime = !ev.allDay && ev.startTimeHm !== null;
    const scheduledAt = combineDateAndTime(ev.startYmd, scheduledHasTime ? ev.startTimeHm : null);
    const hasDistinctEnd = scheduledHasTime
      ? ev.endTimeHm !== null && (ev.endYmd !== ev.startYmd || ev.endTimeHm !== ev.startTimeHm)
      : ev.endYmd > ev.startYmd;
    const scheduledEndAt = hasDistinctEnd
      ? combineDateAndTime(ev.endYmd, scheduledHasTime ? ev.endTimeHm : null)
      : null;
    const res = createTask(
      this.state,
      {
        title: ev.title,
        note: ev.description,
        status: 'active',
        scheduledAt,
        scheduledEndAt,
        scheduledHasTime,
      },
      now,
      this.todayYmd,
      generateId,
    );
    if (!res.task) return;
    const createdId = res.task.id;
    this.commit(res.state, `复制日程「${ev.title}」`);
    M3eSnackbar.open(`已复制「${ev.title}」为待办`, '查看', {
      duration: 4000,
      actionCallback: () => (this.detailTaskId = createdId),
    });
  }

  private scheduleMidnightRollover(): void {
    if (typeof window === 'undefined') return;
    if (this.midnightTimer !== null) window.clearTimeout(this.midnightTimer);
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
    this.midnightTimer = window.setTimeout(() => this.refreshClock(), delay);
  }

  private nowIso(): string {
    const now = new Date();
    this.todayYmd = formatLocalYmd(now);
    this.nowLocalIso = formatLocalIso(now);
    return now.toISOString();
  }

  private persistState(snapshot: AppState): void {
    this.persistChain = this.persistChain.then(() => dexieStorage.save(snapshot)).catch(() => {
      M3eSnackbar.open('本地保存失败，请检查浏览器存储空间。', { duration: 4000 });
    });
  }

  private persistUi(): void {
    void saveLocalUiPrefs({
      expandedIds: [...this.expandedIds],
      expandedDoneGroupKeys: [...this.expandedDoneGroupKeys],
      localThemeOverride: this.localThemeOverride,
      notificationsEnabled: this.notificationsEnabled,
    });
  }

  private commit(next: AppState, undoLabel?: string, notifyUndo = false): void {
    const prev = this.state;
    if (next === prev) return;
    this.state = next;
    this.persistState(next);
    this.syncReminders();
    this.sync.recordLocalCommit(prev, next);
    this.android.onTasksMutated();

    if (undoLabel) {
      const entry = createUndoEntry(undoLabel, prev, next, generateId);
      if (entry) {
        this.undoStack = [...this.undoStack.slice(-(MAX_UNDO_DEPTH - 1)), entry];
        if (notifyUndo) {
          M3eSnackbar.open(undoLabel, '撤销', {
            duration: 4500,
            actionCallback: () => this.undoById(entry.id),
          });
        }
      }
    }
  }

  private applyExternalState(next: AppState): void {
    this.state = next;
    this.persistState(next);
    this.syncReminders();
    this.android.onTasksMutated();
  }

  applyAiProposal(proposal: Proposal): ProposalCommitResult {
    const res = commitProposal(this.state, proposal);
    if (!res.ok) return res;
    if (
      this.zoomTaskId &&
      (!res.state.tasks[this.zoomTaskId] || res.state.tasks[this.zoomTaskId]!.deletedAt !== null)
    ) {
      this.zoomTaskId = null;
    }
    if (
      this.detailTaskId &&
      (!res.state.tasks[this.detailTaskId] || res.state.tasks[this.detailTaskId]!.deletedAt !== null)
    ) {
      this.detailTaskId = null;
    }
    const triagedIds = new Set(
      proposal.operations.filter((op) => op.op === 'triage_inbox').map((op) => op.taskId),
    );
    if (triagedIds.size > 0 && this.inboxSkippedIds.length > 0) {
      this.inboxSkippedIds = this.inboxSkippedIds.filter((id) => !triagedIds.has(id));
    }
    for (const op of proposal.operations) {
      if (op.op === 'create_task' && op.parentId) {
        this.toggleExpand(op.parentId, true);
      } else if (op.op === 'triage_inbox' && op.targetParentId) {
        this.toggleExpand(op.targetParentId, true);
      }
    }
    this.commit(res.state, res.undoLabel, true);
    return res;
  }

  undoLast(): void {
    const entry = this.undoStack[this.undoStack.length - 1];
    if (!entry) return;
    this.undoById(entry.id);
  }

  private undoById(entryId: string): void {
    const idx = this.undoStack.findIndex((e) => e.id === entryId);
    if (idx === -1) return;
    const entry = this.undoStack[idx]!;
    const result = applyUndo(this.state, entry, this.nowIso());
    this.undoStack = this.undoStack.filter((e) => e.id !== entryId);
    if (!result.ok) {
      M3eSnackbar.open('该条目随后已被修改，无法直接撤销。', { duration: 3500 });
      return;
    }
    this.state = result.state;
    this.persistState(result.state);
    this.syncReminders();
    if (
      this.zoomTaskId &&
      (!this.state.tasks[this.zoomTaskId] || this.state.tasks[this.zoomTaskId]!.deletedAt !== null)
    ) {
      this.zoomTaskId = null;
    }
    M3eSnackbar.open(`已撤销：${entry.label}`, { duration: 2400 });
  }

  navigate(view: BuiltinViewId): void {
    this.activeDest = { kind: 'builtin-view', view };
    this.zoomTaskId = null;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.activeRowKey = null;
    this.persistentMenuOpen = false;
    if (view === 'inbox') this.inboxSkippedIds = [];
  }

  openNavEntry(
    entry: NavEntryRef,
    origin?: { surface?: NavSurface; groupId?: string; entryId: string },
  ): void {
    if (entry.kind === 'persistent-menu') {
      this.persistentMenuOpen = !this.persistentMenuOpen;
      return;
    }
    if (entry.kind === 'action') {
      this.persistentMenuOpen = false;
      if (entry.action === 'quick-add') this.globalQuickAddOpen = true;
      return;
    }
    this.persistentMenuOpen = false;
    this.zoomTaskId = null;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.activeRowKey = null;

    if (entry.kind === 'builtin-view') {
      this.activeDest = { kind: 'builtin-view', view: entry.view };
      if (entry.view === 'inbox') this.inboxSkippedIds = [];
      return;
    }
    if (entry.kind === 'custom-page') {
      this.activeDest = { kind: 'custom-page', pageId: entry.pageId, entryRef: origin, label: entry.label };
      return;
    }
    if (entry.kind === 'tag') {
      this.activeDest = { kind: 'tag', tagId: entry.tagId, entryRef: origin, label: entry.label };
      return;
    }
    const resolved = resolveNavEntryTarget(entry, this.state);
    this.activeDest = { kind: 'task', taskId: entry.taskId, entryRef: origin, label: entry.label };
    if (resolved.status === 'ok' && resolved.isLeafTask) {
      this.detailTaskId = entry.taskId;
    }
  }

  isNavEntrySelected(entry: NavEntryRef): boolean {
    if (entry.kind === 'persistent-menu') return this.persistentMenuOpen;
    if (entry.kind === 'action') return false;
    if (entry.kind !== this.activeDest.kind) return false;
    if (entry.kind === 'builtin-view' && this.activeDest.kind === 'builtin-view') {
      return entry.view === this.activeDest.view;
    }
    if (entry.kind === 'custom-page' && this.activeDest.kind === 'custom-page') {
      return entry.pageId === this.activeDest.pageId;
    }
    if (entry.kind === 'tag' && this.activeDest.kind === 'tag') {
      return entry.tagId === this.activeDest.tagId;
    }
    if (entry.kind === 'task' && this.activeDest.kind === 'task') {
      return entry.taskId === this.activeDest.taskId;
    }
    return false;
  }

  zoomInto(taskId: string | null): void {
    if (taskId === null) {
      this.zoomTaskId = null;
      if (this.activeDest.kind === 'task') {
        this.activeDest = { kind: 'builtin-view', view: 'tasks' };
      }
      return;
    }
    if (!this.state.tasks[taskId] || this.state.tasks[taskId]!.deletedAt !== null) return;
    if (this.activeDest.kind !== 'builtin-view' || (this.activeDest.view !== 'tasks' && this.activeDest.view !== 'inbox')) {
      this.activeDest = { kind: 'builtin-view', view: 'tasks' };
    }
    this.zoomTaskId = taskId;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.activeRowKey = null;
  }

  setInboxMode(mode: InboxMode): void {
    this.inboxMode = mode;
    if (mode === 'process') {
      this.inboxSkippedIds = [];
      this.outlineMode = false;
    }
  }

  skipInboxTask(taskId: string): void {
    this.inboxSkippedIds = [...this.inboxSkippedIds.filter((id) => id !== taskId), taskId];
  }

  toggleOutlineMode(force?: boolean): void {
    this.outlineMode = force ?? !this.outlineMode;
    if (this.outlineMode && !this.activeRowKey) {
      const first = this.visibleOutlineRows.find((r) => r.kind === 'task');
      this.activeRowKey = first?.rowKey ?? null;
    }
    if (!this.outlineMode) this.activeRowKey = null;
  }

  toggleExpand(expandKey: string, force?: boolean): void {
    const shouldExpand = force ?? !this.expandedIds.has(expandKey);
    if (shouldExpand) this.expandedIds.add(expandKey);
    else this.expandedIds.delete(expandKey);
    this.persistUi();
  }

  toggleDoneGroup(parentKey: string): void {
    if (this.expandedDoneGroupKeys.has(parentKey)) this.expandedDoneGroupKeys.delete(parentKey);
    else this.expandedDoneGroupKeys.add(parentKey);
    this.persistUi();
  }

  toggleTagGroupCollapse(groupKey: string): void {
    if (this.collapsedTagKeys.has(groupKey)) this.collapsedTagKeys.delete(groupKey);
    else this.collapsedTagKeys.add(groupKey);
  }

  setTheme(theme: ThemePreference): void {
    this.localThemeOverride = theme;
    this.persistUi();
    this.patchViewConfig({ theme });
  }

  patchViewConfig(patch: Partial<ViewConfig>): void {
    this.commit(updateViewConfig(this.state, patch));
  }

  setViewConfig(next: ViewConfig): void {
    this.commit(replaceViewConfig(this.state, next));
  }

  pinEntryToNav(surface: NavSurface, entry: NavEntryRef): void {
    const next = addNavEntry(this.state.viewConfig, surface, entry);
    if (next === this.state.viewConfig) {
      M3eSnackbar.open('该入口已在导航栏中。', { duration: 2200 });
      return;
    }
    this.setViewConfig(next);
    const label = resolveNavEntryTarget(entry, this.state).label;
    M3eSnackbar.open(`已固定「${label}」到${surface === 'desktop' ? '桌面侧栏' : '移动底栏'}`, {
      duration: 2600,
    });
  }

  removeEntryFromNav(surface: NavSurface, entryId: string): void {
    this.setViewConfig(removeNavEntry(this.state.viewConfig, surface, entryId));
  }

  clearNavSurface(surface: NavSurface): void {
    this.setViewConfig(clearNavEntries(this.state.viewConfig, surface));
    M3eSnackbar.open('已清空可移除槽位，仍保留「更多」菜单入口。', { duration: 2800 });
  }

  moveNavSlot(surface: NavSurface, entryId: string, dir: -1 | 1): void {
    this.setViewConfig(moveNavEntry(this.state.viewConfig, surface, entryId, dir));
  }

  resetNavSurface(surface: NavSurface): void {
    this.setViewConfig({
      ...this.state.viewConfig,
      nav: { ...this.state.viewConfig.nav, [surface]: createDefaultNav() },
    });
    M3eSnackbar.open(`已恢复默认${surface === 'desktop' ? '桌面侧栏' : '移动底栏'}。`, { duration: 2400 });
  }

  pinEntryToMenu(groupId: string, entry: NavEntryRef): void {
    const next = addMenuItem(this.state.viewConfig, groupId, entry);
    if (next === this.state.viewConfig) {
      M3eSnackbar.open('该入口已在二级菜单中。', { duration: 2200 });
      return;
    }
    this.setViewConfig(next);
    const label = resolveNavEntryTarget(entry, this.state).label;
    M3eSnackbar.open(`已固定「${label}」到二级菜单`, { duration: 2600 });
  }

  removeEntryFromMenu(groupId: string, entryId: string): void {
    this.setViewConfig(removeMenuItem(this.state.viewConfig, groupId, entryId));
  }

  moveMenuEntry(groupId: string, entryId: string, dir: -1 | 1): void {
    this.setViewConfig(moveMenuItem(this.state.viewConfig, groupId, entryId, dir));
  }

  addMenuGroup(title: string): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    this.setViewConfig({
      ...this.state.viewConfig,
      menu: [...this.state.viewConfig.menu, { id: generateId(), title: trimmed, items: [] }],
    });
  }

  renameMenuGroup(groupId: string, title: string): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    this.setViewConfig({
      ...this.state.viewConfig,
      menu: this.state.viewConfig.menu.map((g) => (g.id === groupId ? { ...g, title: trimmed } : g)),
    });
  }

  deleteMenuGroup(groupId: string): void {
    this.setViewConfig({
      ...this.state.viewConfig,
      menu: this.state.viewConfig.menu.filter((g) => g.id !== groupId),
    });
  }

  resetMenuGroups(): void {
    this.setViewConfig({ ...this.state.viewConfig, menu: createDefaultMenu() });
    M3eSnackbar.open('已恢复默认二级菜单。', { duration: 2400 });
  }

  resetRowDisplay(): void {
    this.setViewConfig({ ...this.state.viewConfig, rowDisplay: createDefaultRowDisplay() });
  }

  toggleRowField(field: RowFieldKey, visible: boolean): void {
    this.patchViewConfig({
      rowDisplay: {
        ...this.state.viewConfig.rowDisplay,
        visibleFields: { ...this.state.viewConfig.rowDisplay.visibleFields, [field]: visible },
      },
    });
  }

  reorderRowField(field: RowFieldKey, dir: -1 | 1): void {
    this.setViewConfig(moveRowField(this.state.viewConfig, field, dir));
  }

  resetAllViewConfig(): void {
    const preservedRecent = this.state.viewConfig.recentTargets;
    const preservedPages = this.state.viewConfig.customPages;
    this.setViewConfig({
      ...createDefaultViewConfig(),
      recentTargets: preservedRecent,
      customPages: preservedPages,
    });
    this.localThemeOverride = null;
    this.persistUi();
    this.persistentMenuOpen = false;
    M3eSnackbar.open('已恢复默认导航、菜单与显示设置（自定义页面已保留）。', { duration: 3200 });
  }

  createCustomPage(title: string): string | null {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const page: CustomPageConfig = {
      id: generateId(),
      title: trimmed,
      icon: 'dashboard',
      sections: [
        {
          id: generateId(),
          title: '全部活跃待办',
          source: { kind: 'all-active' },
          filter: {},
          presentation: 'list',
          sort: 'manual',
        },
      ],
    };
    const nextCfg: ViewConfig = addMenuItem(
      { ...this.state.viewConfig, customPages: [...this.state.viewConfig.customPages, page] },
      this.state.viewConfig.menu[0]?.id ?? 'group-views',
      { id: generateId(), kind: 'custom-page', pageId: page.id, label: page.title },
    );
    this.setViewConfig(nextCfg);
    this.activeDest = { kind: 'custom-page', pageId: page.id, label: page.title };
    this.editingCustomPageId = page.id;
    this.persistentMenuOpen = false;
    return page.id;
  }

  updateCustomPage(pageId: string, updater: (page: CustomPageConfig) => CustomPageConfig): void {
    this.setViewConfig({
      ...this.state.viewConfig,
      customPages: this.state.viewConfig.customPages.map((p) => (p.id === pageId ? updater(p) : p)),
    });
  }

  addSectionToPage(pageId: string, section: PageSectionConfig): void {
    this.updateCustomPage(pageId, (p) => ({ ...p, sections: [...p.sections, section] }));
  }

  deleteCustomPage(pageId: string): void {
    this.setViewConfig({
      ...this.state.viewConfig,
      customPages: this.state.viewConfig.customPages.filter((p) => p.id !== pageId),
    });
    if (this.editingCustomPageId === pageId) this.editingCustomPageId = null;
  }

  detachDeletedActiveDestination(): void {
    const dest = this.activeDest;
    if (dest.kind === 'builtin-view') return;
    if (dest.entryRef?.surface) {
      this.removeEntryFromNav(dest.entryRef.surface, dest.entryRef.entryId);
    } else if (dest.entryRef?.groupId) {
      this.removeEntryFromMenu(dest.entryRef.groupId, dest.entryRef.entryId);
    }
    this.navigate('tasks');
  }

  setCurrentLevelSort(sortField: SortField): void {
    if (this.zoomTask) {
      const override = sortField === this.state.viewConfig.defaultSort ? null : sortField;
      this.patchTask(this.zoomTask.id, { childSortOverride: override });
    } else {
      this.patchViewConfig({ defaultSort: sortField });
    }
  }

  addTask(input: CreateTaskInput, expandParentKey?: string): string | null {
    const res = createTask(this.state, input, this.nowIso(), this.todayYmd, generateId);
    if (!res.task) return null;
    if (input.parentId) {
      this.toggleExpand(expandParentKey ?? input.parentId, true);
    }
    this.commit(res.state, `添加「${res.task.title}」`);
    return res.task.id;
  }

  ensureTagsByNames(names: readonly string[]): string[] {
    const ids: string[] = [];
    for (const name of names) {
      const id = this.addTag(name);
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  confirmOutlinePaste(): void {
    const req = this.pendingOutlinePaste;
    if (!req) return;
    this.pendingOutlinePaste = null;
    const { state, createdIds } = createTasksFromOutline(
      this.state,
      req.nodes,
      req.baseInput,
      this.nowIso(),
      this.todayYmd,
      generateId,
    );
    if (createdIds.length === 0) return;
    if (req.baseInput.parentId) this.expandedIds.add(req.baseInput.parentId);
    for (const cid of createdIds) {
      if (Object.values(state.tasks).some((t) => t.parentId === cid)) {
        this.expandedIds.add(cid);
        if (this.builtinRoute === 'inbox') this.expandedIds.add(`inbox:${cid}`);
      }
    }
    this.persistUi();
    this.commit(state, `已拆分为 ${createdIds.length} 条待办`, true);
  }

  pasteOutlineAsSingle(): void {
    const req = this.pendingOutlinePaste;
    if (!req) return;
    this.pendingOutlinePaste = null;
    const flattened = req.rawText.replace(/\r?\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    req.onPasteSingle(flattened);
  }

  patchTask(id: string, patch: TaskPatch, undoLabel?: string, notifyUndo = false): void {
    const next = updateTask(this.state, id, patch, this.nowIso(), this.todayYmd);
    this.commit(next, undoLabel, notifyUndo);
  }

  setTaskPriority(id: string, priority: ExplicitPriority): void {
    this.patchTask(id, { priority }, '更新优先级');
  }

  togglePin(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const nextPinned = !task.isPinned;
    this.patchTask(id, { isPinned: nextPinned }, nextPinned ? '已置顶' : '已取消置顶', false);
  }

  toggleFocus(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const nextFocused = !task.isFocused;
    this.patchTask(
      id,
      { isFocused: nextFocused, focusedDate: nextFocused ? this.todayYmd : null },
      nextFocused ? '已加入今日焦点' : '已移出今日焦点',
      false,
    );
  }

  clearFocusItems(mode: 'carried' | 'all'): void {
    const label = mode === 'carried' ? '已清理延期焦点' : '已清空今日焦点';
    const next = clearFocus(this.state, mode, this.todayYmd, this.nowIso());
    this.commit(next, label, true);
  }

  reorderFocus(id: string, beforeId: string | null): void {
    const next = reorderFocusTask(this.state, id, beforeId, this.nowIso());
    this.commit(next, '调整焦点顺序');
  }

  toggleDone(id: string, options?: { stopRecurrence?: boolean }): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const prev = this.state;
    const now = this.nowIso();
    const result = toggleTaskDone(prev, id, now, this.todayYmd, options);

    if (result.repeatedNextDate) {
      const label = `「${task.title}」已推进至 ${formatShortDate(result.repeatedNextDate, this.todayYmd)}`;
      this.commit(result.state, label, true);
      return;
    }

    const label = options?.stopRecurrence
      ? `已停止重复并完成「${task.title}」`
      : task.status !== 'done'
        ? `已完成「${task.title}」`
        : `已重新打开「${task.title}」`;

    if (result.allSiblingsDoneParentId) {
      const parentId = result.allSiblingsDoneParentId;
      const parent = result.state.tasks[parentId];
      this.commit(result.state, label, false);
      if (parent) {
        M3eSnackbar.open(`「${parent.title}」的子项已全部完成`, '完成父项', {
          duration: 5500,
          actionCallback: () => this.toggleDone(parentId),
        });
      }
      return;
    }

    this.commit(result.state, label, task.status !== 'done');
  }

  finishAllChildren(parentId: string): void {
    const parent = this.state.tasks[parentId];
    if (!parent) return;
    const next = completeAllChildren(this.state, parentId, this.nowIso());
    this.commit(next, `已完成「${parent.title}」的全部子项`, true);
  }

  move(id: string, newParentId: string | null, options: MoveTaskOptions = {}, expandKey?: string): boolean {
    const task = this.state.tasks[id];
    if (!task) return false;
    const res = moveTask(this.state, id, newParentId, options, this.nowIso());
    if (!res.ok) {
      if (res.reason === 'AUTO_SORT_ACTIVE') {
        const sort = getEffectiveSort(newParentId, this.state.tasks, this.state.viewConfig.defaultSort);
        M3eSnackbar.open(
          `当前层级按${SORT_LABELS[sort]}自动排序，切换为手动排序后可手排（置顶项除外）。`,
          { duration: 3600 },
        );
      } else if (res.reason === 'CYCLE') {
        M3eSnackbar.open('不能将待办移动到自身或其子项下。', { duration: 3000 });
      }
      return false;
    }
    if (newParentId !== null) {
      this.toggleExpand(expandKey ?? newParentId, true);
    }
    this.commit(res.state, `移动「${task.title}」`, task.parentId !== newParentId);
    return true;
  }

  dropOnBoard(drop: BoardDropInput): void {
    const res = applyBoardDrop(this.state, drop, this.nowIso(), this.todayYmd);
    if (!res.ok) {
      if (res.reason === 'NEEDS_DATE_PICK') {
        this.pendingBoardDateDrop = { drop, suggestedYmd: res.suggestedYmd, bucket: res.bucket };
      } else if (res.reason === 'CYCLE') {
        M3eSnackbar.open('不能将待办移动到自身或其子项列下。', { duration: 3000 });
      }
      return;
    }
    this.commit(res.state, res.label, true);
  }

  confirmPendingBoardDateDrop(explicitDateYmd: string): void {
    const pending = this.pendingBoardDateDrop;
    this.pendingBoardDateDrop = null;
    if (!pending) return;
    this.dropOnBoard({ ...pending.drop, explicitDateYmd });
  }

  rescheduleOnCalendar(taskId: string, entryKind: CalendarEntryKind, targetYmd: string): void {
    const task = this.state.tasks[taskId];
    if (!task) return;
    const next = rescheduleCalendarEntry(this.state, taskId, entryKind, targetYmd, this.nowIso(), this.todayYmd);
    if (next === this.state) return;
    const label =
      entryKind === 'due-marker'
        ? `已将「${task.title}」截止改至 ${formatShortDate(targetYmd, this.todayYmd)}`
        : `已将「${task.title}」计划改至 ${formatShortDate(targetYmd, this.todayYmd)}`;
    this.commit(next, label, true);
  }

  triage(id: string, destination: { parentId: string | null; addTagId?: string }, label: string): void {
    const res = triageInboxTask(this.state, id, destination, this.nowIso(), this.todayYmd);
    if (!res.ok) return;
    this.inboxSkippedIds = this.inboxSkippedIds.filter((x) => x !== id);
    this.commit(res.state, label, true);
  }

  indentTask(id: string, rows: readonly ProjectedRow[], keyPrefix = ''): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const taskRows = rows.filter((r) => r.kind === 'task');
    const idx = taskRows.findIndex((r) => r.task.id === id);
    if (idx <= 0) return;
    const myDepth = taskRows[idx]!.depth;
    for (let i = idx - 1; i >= 0; i -= 1) {
      const candidate = taskRows[i]!;
      if (candidate.depth < myDepth) break;
      if (candidate.depth === myDepth) {
        this.move(id, candidate.task.id, {}, `${keyPrefix}${candidate.task.id}`);
        return;
      }
    }
  }

  outdentTask(id: string): void {
    const task = this.state.tasks[id];
    if (!task || task.parentId === null) return;
    const parent = this.state.tasks[task.parentId];
    if (!parent) return;
    if (this.zoomTask && parent.id === this.zoomTask.id) return;
    this.move(id, parent.parentId, { afterId: parent.id });
  }

  nudgeSibling(id: string, direction: -1 | 1, rows: readonly ProjectedRow[]): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const sameParent = rows.filter(
      (r) =>
        r.kind === 'task' &&
        r.task.parentId === task.parentId &&
        r.task.status !== 'done' &&
        r.task.isPinned === task.isPinned,
    );
    const idx = sameParent.findIndex((r) => r.kind === 'task' && r.task.id === id);
    const target = sameParent[idx + direction];
    if (!target || target.kind !== 'task') return;
    const opts: MoveTaskOptions =
      direction < 0 ? { beforeId: target.task.id } : { afterId: target.task.id };
    this.move(id, task.parentId, opts);
  }

  softDelete(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const next = softDeleteTask(this.state, id, this.nowIso());
    if (this.zoomTaskId === id || (this.zoomTaskId && next.tasks[this.zoomTaskId]?.deletedAt !== null)) {
      this.zoomTaskId = null;
    }
    if (this.detailTaskId === id) this.detailTaskId = null;
    this.commit(next, `已移入回收站「${task.title}」`, true);
  }

  restore(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const next = restoreTask(this.state, id, this.nowIso());
    this.commit(next, `已恢复「${task.title}」`, true);
  }

  requestPurge(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    this.confirmDialog = {
      title: '彻底删除待办',
      message: `将永久删除「${task.title}」及其一同删除的子项，此操作不可撤销。`,
      confirmLabel: '彻底删除',
      onConfirm: () => {
        this.state = purgeTask(this.state, id);
        this.persistState(this.state);
        this.syncReminders();
        M3eSnackbar.open('已彻底删除。', { duration: 2400 });
      },
    };
  }

  requestEmptyTrash(): void {
    if (this.trashItems.length === 0) return;
    this.confirmDialog = {
      title: '清空回收站',
      message: `将永久删除回收站中的全部 ${this.trashItems.length} 组条目，此操作不可撤销。`,
      confirmLabel: '清空',
      onConfirm: () => {
        this.state = emptyTrash(this.state);
        this.persistState(this.state);
        this.syncReminders();
        M3eSnackbar.open('回收站已清空。', { duration: 2400 });
      },
    };
  }

  addTag(name: string, color: string | null = null): string | null {
    const res = createTag(this.state, name, color, this.nowIso(), generateId);
    if (!res.tag) return null;
    if (res.state !== this.state) {
      this.commit(res.state, `新建标签「${res.tag.name}」`);
    }
    return res.tag.id;
  }

  renameTagById(tagId: string, name: string): void {
    const next = renameTag(this.state, tagId, name, this.nowIso());
    this.commit(next, '重命名标签');
  }

  removeTag(tagId: string): void {
    const tag = this.state.tags[tagId];
    if (!tag) return;
    const next = deleteTag(this.state, tagId, this.nowIso());
    this.commit(next, `已删除标签「${tag.name}」`, true);
  }

  toggleTaskTag(taskId: string, tagId: string): void {
    const task = this.state.tasks[taskId];
    if (!task) return;
    const has = task.tagIds.includes(tagId);
    const nextIds = has ? task.tagIds.filter((id) => id !== tagId) : [...task.tagIds, tagId];
    this.patchTask(taskId, { tagIds: nextIds });
  }

  buildExportJson(): string {
    return exportSnapshot(this.state, this.nowIso());
  }

  buildExportIcs(mode: IcsExportMode): string {
    return exportIcs(this.state, mode, this.nowIso());
  }

  buildExportCsv(): string {
    return exportCsv(this.state);
  }

  buildExportMarkdown(): string {
    return exportMarkdown(this.state);
  }

  importIcs(rawText: string, defaultStatus: 'active' | 'inbox' = 'active'): IcsImportResult {
    const res = applyIcsImport(this.state, rawText, this.nowIso(), generateId, defaultStatus);
    if (res.created > 0 || res.updated > 0) {
      this.commit(res.state, `已导入 ICS（新增 ${res.created}，更新 ${res.updated}）`, true);
    }
    return res;
  }

  restoreFromJson(rawJson: string): { ok: true } | { ok: false; message: string } {
    const parsed = parseSnapshotToState(rawJson);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    const wasBound = this.sync.binding !== null;
    this.undoStack = [];
    this.state = parsed.state;
    this.zoomTaskId = null;
    this.detailTaskId = null;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.persistState(parsed.state);
    this.syncReminders();
    void this.sync.disconnect(parsed.state);
    this.android.onTasksMutated();
    M3eSnackbar.open(
      wasBound ? '已从备份恢复全部数据，并已自动断开原有 WebDAV 同步绑定。' : '已从备份恢复全部数据。',
      { duration: 4200 },
    );
    return { ok: true };
  }

  openTaskMenu(taskId: string, anchor: HTMLElement): void {
    this.taskMenu = { taskId, anchor, nonce: ++this.menuNonce };
  }

  openPriorityMenu(taskId: string, anchor: HTMLElement): void {
    this.priorityMenu = { taskId, anchor, nonce: ++this.menuNonce };
  }

  startAddChild(parentId: string, context: string): void {
    const expandKey = context === 'main' ? parentId : `${context}:${parentId}`;
    this.toggleExpand(expandKey, true);
    this.addingChildTarget = { parentId, context };
  }

  endDrag(): void {
    this.draggingTaskId = null;
    this.draggingContext = null;
    this.draggingBoardColId = null;
    this.draggingCalendarKind = null;
    this.dropTarget = null;
    this.navDropSurface = null;
  }
}

export const store = new AppStore();
