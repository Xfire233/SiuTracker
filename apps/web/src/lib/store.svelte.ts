import { SvelteSet } from 'svelte/reactivity';
import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  applyUndo,
  clearFocus,
  completeAllChildren,
  countTasksByStatus,
  createEmptyState,
  createTag,
  createTask,
  createTasksFromOutline,
  createUndoEntry,
  deleteTag,
  emptyTrash,
  exportSnapshot,
  formatLocalIso,
  formatLocalYmd,
  getBreadcrumb,
  getEffectiveSort,
  listActiveTags,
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
  restoreTask,
  softDeleteTask,
  toggleTaskDone,
  triageInboxTask,
  updatePrefs,
  updateTask,
  type AppState,
  type CreateTaskInput,
  type ExplicitPriority,
  type M1ViewPrefs,
  type MoveTaskOptions,
  type OutlineNode,
  type ProjectedRow,
  type SortField,
  type TaskPatch,
  type UndoEntry,
} from '@siutracker/core';
import { dexieStorage, loadLocalUiPrefs, saveLocalUiPrefs, type ThemeScheme } from './db';
import { SORT_LABELS } from './priorityMeta';

export type AppRoute = 'tasks' | 'inbox' | 'tags' | 'trash' | 'settings';
export type InboxMode = 'list' | 'process';
export type DropPosition = 'before' | 'inside' | 'after';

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

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
}

const MAX_UNDO_DEPTH = 30;

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

class AppStore {
  state = $state<AppState>(createEmptyState());
  ready = $state(false);
  route = $state<AppRoute>('tasks');
  zoomTaskId = $state<string | null>(null);
  inboxMode = $state<InboxMode>('list');
  inboxSkippedIds = $state<string[]>([]);
  focusCollapsed = $state(false);
  outlineMode = $state(false);
  activeRowKey = $state<string | null>(null);
  themeScheme = $state<ThemeScheme>('auto');

  expandedIds = new SvelteSet<string>();
  expandedDoneGroupKeys = new SvelteSet<string>();
  collapsedTagKeys = new SvelteSet<string>();

  addingChildTarget = $state<{ parentId: string; context: string } | null>(null);
  editingRowKey = $state<string | null>(null);
  quickTagGroupKey = $state<string | null>(null);

  draggingTaskId = $state<string | null>(null);
  draggingContext = $state<string | null>(null);
  dropTarget = $state<{ rowKey: string; taskId: string; position: DropPosition; context: string } | null>(null);

  taskMenu = $state<MenuRequest | null>(null);
  priorityMenu = $state<MenuRequest | null>(null);
  dueDialogTaskId = $state<string | null>(null);
  tagDialogTaskId = $state<string | null>(null);
  moveDialogTaskId = $state<string | null>(null);
  renameTagId = $state<string | null>(null);
  pendingOutlinePaste = $state<PendingOutlinePaste | null>(null);
  confirmDialog = $state<ConfirmRequest | null>(null);

  todayYmd = $state(formatLocalYmd(new Date()));
  nowLocalIso = $state(formatLocalIso(new Date()));

  private undoStack: UndoEntry[] = [];
  private menuNonce = 0;
  private persistChain: Promise<void> = Promise.resolve();
  private midnightTimer: number | null = null;
  private initialized = false;

  counts = $derived(countTasksByStatus(this.state.tasks));
  carriedFocusCount = $derived(this.counts.carriedFocus(this.todayYmd));
  tags = $derived(listActiveTags(this.state.tags));

  zoomTask = $derived(
    this.zoomTaskId && this.state.tasks[this.zoomTaskId]?.deletedAt === null
      ? this.state.tasks[this.zoomTaskId]!
      : null,
  );

  zoomBreadcrumb = $derived(this.zoomTask ? getBreadcrumb(this.state.tasks, this.zoomTask.id) : []);

  focusRows = $derived(
    this.route === 'tasks' && this.zoomTask === null
      ? projectFocusRows(
          this.state,
          this.expandedIds,
          this.expandedDoneGroupKeys,
          this.state.prefs.showCompleted,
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
      showCompleted: this.state.prefs.showCompleted,
      todayYmd: this.todayYmd,
      nowLocalIso: this.nowLocalIso,
    }),
  );

  inboxRows = $derived(
    projectTreeRows(this.state, {
      scope: 'inbox',
      expandedIds: this.expandedIds,
      expandedDoneGroupKeys: this.expandedDoneGroupKeys,
      showCompleted: this.state.prefs.showCompleted,
      todayYmd: this.todayYmd,
      nowLocalIso: this.nowLocalIso,
      keyPrefix: 'inbox:',
    }),
  );

  inboxQueue = $derived.by(() => {
    const queue = projectInboxQueue(this.state);
    if (this.inboxSkippedIds.length === 0) return queue;
    const skipped = new Set(this.inboxSkippedIds);
    const front = queue.filter((t) => !skipped.has(t.id));
    const back = queue.filter((t) => skipped.has(t.id));
    return [...front, ...back];
  });

  tagGroups = $derived(
    this.route === 'tags'
      ? projectTagGroups(
          this.state,
          this.expandedIds,
          this.expandedDoneGroupKeys,
          this.state.prefs.showCompleted,
          this.todayYmd,
          this.nowLocalIso,
        )
      : [],
  );

  trashItems = $derived(this.route === 'trash' ? projectTrashItems(this.state) : []);

  visibleOutlineRows = $derived<ProjectedRow[]>(
    this.zoomTask !== null
      ? this.mainRows
      : this.route === 'tasks'
        ? this.mainRows
        : this.route === 'inbox' && this.inboxMode === 'list'
          ? this.inboxRows
          : [],
  );

  currentLevelSort = $derived<SortField>(
    getEffectiveSort(this.zoomTask?.id ?? null, this.state.tasks, this.state.prefs.defaultSort),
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
    this.themeScheme = ui.themeScheme;
    this.ready = true;
    this.scheduleMidnightRollover();
  }

  dispose(): void {
    if (this.midnightTimer !== null) {
      window.clearTimeout(this.midnightTimer);
      this.midnightTimer = null;
    }
  }

  refreshClock(): void {
    const now = new Date();
    this.todayYmd = formatLocalYmd(now);
    this.nowLocalIso = formatLocalIso(now);
    this.scheduleMidnightRollover();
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
      themeScheme: this.themeScheme,
    });
  }

  private commit(next: AppState, undoLabel?: string, notifyUndo = false): void {
    const prev = this.state;
    if (next === prev) return;
    this.state = next;
    this.persistState(next);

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
    if (this.zoomTaskId && (!this.state.tasks[this.zoomTaskId] || this.state.tasks[this.zoomTaskId]!.deletedAt !== null)) {
      this.zoomTaskId = null;
    }
    M3eSnackbar.open(`已撤销：${entry.label}`, { duration: 2400 });
  }

  navigate(route: AppRoute): void {
    this.route = route;
    this.zoomTaskId = null;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.activeRowKey = null;
    if (route === 'inbox') this.inboxSkippedIds = [];
  }

  zoomInto(taskId: string | null): void {
    if (taskId !== null && (!this.state.tasks[taskId] || this.state.tasks[taskId]!.deletedAt !== null)) {
      return;
    }
    this.zoomTaskId = taskId;
    if (taskId !== null && this.route !== 'tasks' && this.route !== 'inbox') {
      this.route = 'tasks';
    }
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

  setThemeScheme(scheme: ThemeScheme): void {
    this.themeScheme = scheme;
    this.persistUi();
  }

  setPrefs(patch: Partial<M1ViewPrefs>): void {
    const next = updatePrefs(this.state, patch);
    this.commit(next);
  }

  setCurrentLevelSort(sortField: SortField): void {
    if (this.zoomTask) {
      const override = sortField === this.state.prefs.defaultSort ? null : sortField;
      this.patchTask(this.zoomTask.id, { childSortOverride: override });
    } else {
      this.setPrefs({ defaultSort: sortField });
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
        if (this.route === 'inbox') this.expandedIds.add(`inbox:${cid}`);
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

  toggleDone(id: string): void {
    const task = this.state.tasks[id];
    if (!task) return;
    const prev = this.state;
    const result = toggleTaskDone(prev, id, this.nowIso());
    const label = task.status !== 'done' ? `已完成「${task.title}」` : `已重新打开「${task.title}」`;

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
        const sort = getEffectiveSort(newParentId, this.state.tasks, this.state.prefs.defaultSort);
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

  restoreFromJson(rawJson: string): { ok: true } | { ok: false; message: string } {
    const parsed = parseSnapshotToState(rawJson);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    this.undoStack = [];
    this.state = parsed.state;
    this.zoomTaskId = null;
    this.addingChildTarget = null;
    this.editingRowKey = null;
    this.persistState(parsed.state);
    M3eSnackbar.open('已从备份恢复全部数据。', { duration: 3500 });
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
    this.dropTarget = null;
  }
}

export const store = new AppStore();
