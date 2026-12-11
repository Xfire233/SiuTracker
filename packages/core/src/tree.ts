import { normalizeHexColor, normalizeIconColor } from './colors';
import type { IdGenerator } from './ports';
import { computeNextOccurrence, normalizeRecurrenceExclusions } from './recurrence';
import { normalizeReminderOffsets } from './reminders';
import { addDaysYmd, diffDaysYmd, formatLocalYmd, weekdayOfYmd } from './time';
import type {
  AppState,
  BreadcrumbItem,
  CreateTaskInput,
  DeferDelta,
  MoveTaskOptions,
  MoveTaskResult,
  OutlineNode,
  RecentTarget,
  RecurrenceRule,
  SortField,
  Task,
  TaskPatch,
  TaskStatus,
  TaskTemplate,
  TaskTemplateNode,
  ToggleDoneResult,
  ViewConfig,
} from './types';
import { createDefaultViewConfig, DEFAULT_THEME_COLOR } from './viewConfig';

const ORDER_STEP = 1000;
const MAX_RECENT_TARGETS = 5;

export function createEmptyState(): AppState {
  return {
    tasks: {},
    tags: {},
    viewConfig: createDefaultViewConfig(),
  };
}

export function isTaskClosed(status: TaskStatus): boolean {
  return status === 'done' || status === 'abandoned';
}

export function getEffectiveSort(
  parentId: string | null,
  tasks: Readonly<Record<string, Task>>,
  defaultSort: SortField,
): SortField {
  if (parentId === null) return defaultSort;
  return tasks[parentId]?.childSortOverride ?? defaultSort;
}

export function isDescendant(
  tasks: Readonly<Record<string, Task>>,
  ancestorId: string,
  candidateId: string | null,
): boolean {
  const visited = new Set<string>();
  let cursor = candidateId;
  while (cursor !== null && !visited.has(cursor)) {
    if (cursor === ancestorId) return true;
    visited.add(cursor);
    cursor = tasks[cursor]?.parentId ?? null;
  }
  return false;
}

export function getRootTask(tasks: Readonly<Record<string, Task>>, taskId: string): Task | null {
  const visited = new Set<string>();
  let cursor: Task | undefined = tasks[taskId];
  while (cursor && cursor.parentId !== null && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    const parent: Task | undefined = tasks[cursor.parentId];
    if (!parent) break;
    cursor = parent;
  }
  return cursor ?? null;
}

export function isInInboxScope(tasks: Readonly<Record<string, Task>>, taskId: string): boolean {
  const root = getRootTask(tasks, taskId);
  return root !== null && root.status === 'inbox';
}

export function getSubtreeIds(
  tasks: Readonly<Record<string, Task>>,
  rootId: string,
  includeDeleted = false,
): string[] {
  const byParent = new Map<string, string[]>();
  for (const task of Object.values(tasks)) {
    if (!includeDeleted && task.deletedAt !== null) continue;
    if (task.parentId === null) continue;
    const list = byParent.get(task.parentId);
    if (list) list.push(task.id);
    else byParent.set(task.parentId, [task.id]);
  }

  const result: string[] = [];
  const visited = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    const task = tasks[id];
    if (!task) continue;
    if (!includeDeleted && task.deletedAt !== null) continue;
    visited.add(id);
    result.push(id);
    const children = byParent.get(id);
    if (children) {
      for (const childId of children) stack.push(childId);
    }
  }
  return result;
}

export function getBreadcrumb(tasks: Readonly<Record<string, Task>>, taskId: string): BreadcrumbItem[] {
  const items: BreadcrumbItem[] = [];
  const visited = new Set<string>([taskId]);
  let cursorId = tasks[taskId]?.parentId ?? null;
  while (cursorId !== null && !visited.has(cursorId)) {
    visited.add(cursorId);
    const parent = tasks[cursorId];
    if (!parent || parent.deletedAt !== null) break;
    items.push({ id: parent.id, title: parent.title });
    cursorId = parent.parentId;
  }
  items.reverse();
  return items;
}

function nextSiblingOrder(tasks: Readonly<Record<string, Task>>, parentId: string | null): number {
  let max = 0;
  for (const t of Object.values(tasks)) {
    if (t.deletedAt === null && t.parentId === parentId && t.order > max) {
      max = t.order;
    }
  }
  return max + ORDER_STEP;
}

function nextPinnedOrder(tasks: Readonly<Record<string, Task>>, parentId: string | null): number {
  let max = 0;
  for (const t of Object.values(tasks)) {
    if (t.deletedAt === null && t.parentId === parentId && t.isPinned && (t.pinnedOrder ?? 0) > max) {
      max = t.pinnedOrder ?? 0;
    }
  }
  return max + ORDER_STEP;
}

function nextFocusOrder(tasks: Readonly<Record<string, Task>>): number {
  let max = 0;
  for (const t of Object.values(tasks)) {
    if (t.deletedAt === null && t.isFocused && (t.focusOrder ?? 0) > max) {
      max = t.focusOrder ?? 0;
    }
  }
  return max + ORDER_STEP;
}

function uniqueValidTagIds(state: AppState, tagIds: readonly string[] | undefined): string[] {
  if (!tagIds || tagIds.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of tagIds) {
    if (!seen.has(id) && state.tags[id] && state.tags[id].deletedAt === null) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function hasLiveChild(tasks: Readonly<Record<string, Task>>, parentId: string): boolean {
  for (const t of Object.values(tasks)) {
    if (t.deletedAt === null && t.parentId === parentId) return true;
  }
  return false;
}

function ensureParentIsList(tasks: Record<string, Task>, parentId: string | null, now: string): void {
  if (parentId === null) return;
  const parent = tasks[parentId];
  if (parent && parent.deletedAt === null && parent.isList !== true) {
    tasks[parentId] = {
      ...parent,
      isList: true,
      updatedAt: now,
      rev: parent.rev + 1,
    };
  }
}

export function createTask(
  state: AppState,
  input: CreateTaskInput,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
): { state: AppState; task: Task | null } {
  const title = input.title.trim();
  if (!title) return { state, task: null };
  const iconColor = normalizeIconColor(input.iconColor);
  if (input.iconColor !== undefined && iconColor === undefined) return { state, task: null };

  const parentId =
    input.parentId !== undefined &&
    input.parentId !== null &&
    state.tasks[input.parentId] &&
    state.tasks[input.parentId]!.deletedAt === null
      ? input.parentId
      : null;

  const nonCompletable = input.nonCompletable === true;
  const isList = nonCompletable || input.isList === true;
  const inferredStatus =
    input.status ??
    (parentId !== null
      ? isInInboxScope(state.tasks, parentId)
        ? 'inbox'
        : 'active'
      : state.viewConfig.createDefaults.defaultDestination);
  const status = nonCompletable && isTaskClosed(inferredStatus) ? 'active' : inferredStatus;

  const isPinned = input.isPinned ?? false;
  const isFocused = nonCompletable || status === 'abandoned' ? false : (input.isFocused ?? false);
  const normalizedOffsets = nonCompletable ? [] : normalizeReminderOffsets(input.reminderOffsets);
  const task: Task = {
    id: nextId(),
    parentId,
    order: nextSiblingOrder(state.tasks, parentId),
    title,
    note: input.note ?? '',
    ...(iconColor !== undefined ? { iconColor } : {}),
    status,
    completedAt: status === 'done' ? now : null,
    abandonedAt: status === 'abandoned' ? now : null,
    priority: input.priority ?? 'inherit',
    isPinned,
    pinnedOrder: isPinned ? nextPinnedOrder(state.tasks, parentId) : null,
    isFocused,
    focusedDate: isFocused ? (input.focusedDate ?? todayYmd) : null,
    focusOrder: isFocused ? nextFocusOrder(state.tasks) : null,
    scheduledAt: input.scheduledAt ?? null,
    scheduledEndAt: input.scheduledEndAt ?? null,
    scheduledHasTime: input.scheduledHasTime ?? false,
    dueAt: input.dueAt ?? null,
    dueHasTime: input.dueHasTime ?? false,
    ...(input.clearDue ? { clearDue: true } : {}),
    recurrence: nonCompletable ? null : (input.recurrence ? normalizeRecurrenceExclusions(input.recurrence) : null),
    ...(input.reminderTime ? { reminderTime: input.reminderTime } : {}),
    ...(normalizedOffsets.length > 0 ? { reminderOffsets: normalizedOffsets } : {}),
    snoozedUntil: nonCompletable || isTaskClosed(status) ? null : (input.snoozedUntil ?? null),
    tagIds: uniqueValidTagIds(state, input.tagIds),
    childSortOverride: null,
    ...(isList ? { isList: true } : {}),
    ...(nonCompletable ? { nonCompletable: true } : {}),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    rev: 1,
  };
  const nextTasks: Record<string, Task> = { ...state.tasks, [task.id]: task };
  ensureParentIsList(nextTasks, parentId, now);
  return {
    state: {
      ...state,
      tasks: nextTasks,
    },
    task,
  };
}

export function createTasksFromOutline(
  state: AppState,
  nodes: readonly OutlineNode[],
  baseInput: Omit<CreateTaskInput, 'title'>,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
): { state: AppState; createdIds: string[] } {
  let current = state;
  const createdIds: string[] = [];

  const insertLevel = (list: readonly OutlineNode[], parentId: string | null, isRootLevel: boolean) => {
    for (const node of list) {
      const res = createTask(
        current,
        {
          ...(isRootLevel ? baseInput : {}),
          title: node.title,
          parentId,
          status: node.done ? 'done' : baseInput.status,
          priority: isRootLevel ? baseInput.priority : 'inherit',
        },
        now,
        todayYmd,
        nextId,
      );
      if (!res.task) continue;
      current = res.state;
      createdIds.push(res.task.id);
      if (node.children.length > 0) {
        insertLevel(node.children, res.task.id, false);
      }
    }
  };

  insertLevel(nodes, baseInput.parentId ?? null, true);
  return { state: current, createdIds };
}

export function updateTask(
  state: AppState,
  id: string,
  patch: TaskPatch,
  now: string,
  todayYmd: string,
): AppState {
  const existing = state.tasks[id];
  if (!existing || existing.deletedAt !== null) return state;

  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) return state;
  const iconColor = normalizeIconColor(patch.iconColor);
  if (patch.iconColor !== undefined && iconColor === undefined) return state;

  const nextPinned = patch.isPinned ?? existing.isPinned;
  const resolvedPinnedOrder = nextPinned
    ? (existing.pinnedOrder ?? nextPinnedOrder(state.tasks, existing.parentId))
    : null;

  let nextNonCompletable: boolean;
  let nextIsList: boolean;
  if (patch.nonCompletable === true) {
    nextNonCompletable = true;
    nextIsList = true;
  } else if (patch.isList === false) {
    if (hasLiveChild(state.tasks, id)) {
      nextIsList = true;
      nextNonCompletable = patch.nonCompletable === false ? false : existing.nonCompletable === true;
    } else {
      nextIsList = false;
      nextNonCompletable = false;
    }
  } else {
    nextNonCompletable = patch.nonCompletable === false ? false : existing.nonCompletable === true;
    nextIsList = nextNonCompletable || patch.isList === true || existing.isList === true;
  }
  const nextStatus = nextNonCompletable && isTaskClosed(existing.status) ? 'active' : existing.status;
  const nextCompletedAt = nextNonCompletable ? null : existing.completedAt;
  const nextAbandonedAt = nextNonCompletable
    ? null
    : patch.abandonedAt !== undefined
      ? patch.abandonedAt
      : (existing.abandonedAt ?? null);

  const nextFocused = nextNonCompletable ? false : (patch.isFocused ?? existing.isFocused);
  const nextFocusedDate = nextFocused
    ? (patch.focusedDate !== undefined ? patch.focusedDate : (existing.focusedDate ?? todayYmd))
    : null;
  const resolvedFocusOrder = nextFocused ? (existing.focusOrder ?? nextFocusOrder(state.tasks)) : null;
  let nextDueAt = patch.dueAt !== undefined ? patch.dueAt : existing.dueAt;
  let nextDueHasTime = patch.dueHasTime !== undefined ? patch.dueHasTime : existing.dueHasTime;
  let nextClearDue = existing.clearDue;

  if (patch.clearDue === true) {
    nextDueAt = null;
    nextDueHasTime = false;
    nextClearDue = true;
  } else if (patch.dueAt !== undefined && patch.dueAt !== null) {
    nextClearDue = undefined;
  } else if (patch.clearDue === false) {
    nextClearDue = undefined;
  }

  const nextScheduledAt = patch.scheduledAt !== undefined ? patch.scheduledAt : existing.scheduledAt;
  const nextScheduledEndAt =
    nextScheduledAt === null
      ? null
      : patch.scheduledEndAt !== undefined
        ? patch.scheduledEndAt
        : existing.scheduledEndAt;
  const nextScheduledHasTime =
    nextScheduledAt === null
      ? false
      : patch.scheduledHasTime !== undefined
        ? patch.scheduledHasTime
        : existing.scheduledHasTime;
  const nextSnoozedUntil =
    nextNonCompletable || isTaskClosed(nextStatus)
      ? null
      : patch.snoozedUntil !== undefined
        ? patch.snoozedUntil
        : nextDueAt !== existing.dueAt || nextScheduledAt !== existing.scheduledAt
          ? null
          : (existing.snoozedUntil ?? null);

  const updated: Task = {
    ...existing,
    title: nextTitle,
    note: patch.note ?? existing.note,
    ...(iconColor !== undefined ? { iconColor } : {}),
    status: nextStatus,
    completedAt: nextCompletedAt,
    abandonedAt: nextAbandonedAt,
    priority: patch.priority ?? existing.priority,
    isPinned: nextPinned,
    pinnedOrder: resolvedPinnedOrder,
    isFocused: nextFocused,
    focusedDate: nextFocusedDate,
    focusOrder: resolvedFocusOrder,
    scheduledAt: nextScheduledAt,
    scheduledEndAt: nextScheduledEndAt,
    scheduledHasTime: nextScheduledHasTime,
    dueAt: nextDueAt,
    dueHasTime: nextDueHasTime,
    recurrence: nextNonCompletable
      ? null
      : patch.recurrence !== undefined
        ? patch.recurrence
          ? normalizeRecurrenceExclusions(patch.recurrence)
          : null
        : existing.recurrence,
    snoozedUntil: nextSnoozedUntil,
    tagIds: patch.tagIds !== undefined ? uniqueValidTagIds(state, patch.tagIds) : existing.tagIds,
    childSortOverride:
      patch.childSortOverride !== undefined ? patch.childSortOverride : existing.childSortOverride,
    updatedAt: now,
    rev: existing.rev + 1,
  };

  if (nextClearDue) {
    updated.clearDue = true;
  } else {
    delete updated.clearDue;
  }

  if (patch.reminderTime !== undefined) {
    if (patch.reminderTime) updated.reminderTime = patch.reminderTime;
    else delete updated.reminderTime;
  }
  if (nextNonCompletable) {
    delete updated.reminderOffsets;
  } else if (patch.reminderOffsets !== undefined) {
    const normalizedOffsets = normalizeReminderOffsets(patch.reminderOffsets);
    if (normalizedOffsets.length > 0) {
      updated.reminderOffsets = normalizedOffsets;
    } else {
      delete updated.reminderOffsets;
    }
  }

  if (patch.syncToDeviceCalendar !== undefined) {
    if (patch.syncToDeviceCalendar) updated.syncToDeviceCalendar = true;
    else delete updated.syncToDeviceCalendar;
  }

  if (nextIsList) {
    updated.isList = true;
  } else {
    delete updated.isList;
  }

  if (nextNonCompletable) {
    updated.nonCompletable = true;
  } else {
    delete updated.nonCompletable;
  }

  return {
    ...state,
    tasks: { ...state.tasks, [id]: updated },
  };
}

export function toggleTaskDone(
  state: AppState,
  id: string,
  now: string,
  todayYmd = formatLocalYmd(new Date(now)),
  options?: { stopRecurrence?: boolean; completeSeries?: boolean },
): ToggleDoneResult {
  const existing = state.tasks[id];
  if (!existing || existing.deletedAt !== null || existing.nonCompletable === true) {
    return { state, allSiblingsDoneParentId: null, repeatedNextDate: null };
  }

  const stopRec = options?.stopRecurrence === true || options?.completeSeries === true;
  const markingDone = existing.status !== 'done';
  const reopenedStatus =
    existing.parentId !== null && isInInboxScope(state.tasks, existing.parentId) ? 'inbox' : 'active';

  const findAllSiblingsDoneParentId = (tasksMap: Readonly<Record<string, Task>>): string | null => {
    if (existing.parentId === null) return null;
    const parent = tasksMap[existing.parentId];
    if (!parent || parent.deletedAt !== null || isTaskClosed(parent.status) || parent.nonCompletable === true) {
      return null;
    }
    const siblings = Object.values(tasksMap).filter(
      (t) => t.deletedAt === null && t.parentId === parent.id && t.nonCompletable !== true,
    );
    return siblings.length > 0 && siblings.every((s) => isTaskClosed(s.status)) ? parent.id : null;
  };

  if (markingDone && !isTaskClosed(existing.status) && existing.recurrence !== null && !stopRec) {
    const occ = computeNextOccurrence(existing, existing.recurrence, todayYmd);
    if (occ.ended) {
      const endedRule: RecurrenceRule = {
        ...existing.recurrence,
        ...(occ.nextCompletedCount !== undefined ? { completedCount: occ.nextCompletedCount } : {}),
      };
      const completed: Task = {
        ...existing,
        status: 'done',
        completedAt: now,
        abandonedAt: null,
        isFocused: false,
        focusedDate: null,
        focusOrder: null,
        snoozedUntil: null,
        recurrence: endedRule,
        updatedAt: now,
        rev: existing.rev + 1,
      };
      const nextTasks: Record<string, Task> = { ...state.tasks, [id]: completed };
      return {
        state: { ...state, tasks: nextTasks },
        allSiblingsDoneParentId: findAllSiblingsDoneParentId(nextTasks),
        repeatedNextDate: null,
        recurrenceEnded: true,
      };
    }

    const updatedRule: RecurrenceRule = {
      ...existing.recurrence,
      ...(occ.anchorDay !== undefined ? { anchorDay: occ.anchorDay } : {}),
      ...(occ.nextCompletedCount !== undefined ? { completedCount: occ.nextCompletedCount } : {}),
    };
    const advanced: Task = {
      ...existing,
      scheduledAt: occ.scheduledAt,
      scheduledEndAt: occ.scheduledEndAt,
      dueAt: occ.dueAt,
      recurrence: updatedRule,
      completedAt: null,
      abandonedAt: null,
      snoozedUntil: null,
      updatedAt: now,
      rev: existing.rev + 1,
    };
    const nextTasks: Record<string, Task> = { ...state.tasks, [id]: advanced };
    if (existing.recurrence.resetChildrenOnRepeat) {
      const descIds = getSubtreeIds(state.tasks, id);
      for (const did of descIds) {
        if (did === id) continue;
        const child = nextTasks[did];
        if (child && child.status === 'done') {
          nextTasks[did] = {
            ...child,
            status: existing.status,
            completedAt: null,
            abandonedAt: null,
            snoozedUntil: null,
            updatedAt: now,
            rev: child.rev + 1,
          };
        }
      }
    }
    return {
      state: { ...state, tasks: nextTasks },
      allSiblingsDoneParentId: null,
      repeatedNextDate: occ.primaryNextYmd,
    };
  }

  const updated: Task = {
    ...existing,
    status: markingDone ? 'done' : reopenedStatus,
    completedAt: markingDone ? now : null,
    abandonedAt: null,
    snoozedUntil: null,
    recurrence: stopRec ? null : existing.recurrence,
    // Keep isPinned & pinnedOrder intact when completed so reopening restores top placement.
    updatedAt: now,
    rev: existing.rev + 1,
  };

  const nextTasks = { ...state.tasks, [id]: updated };
  const allSiblingsDoneParentId = markingDone ? findAllSiblingsDoneParentId(nextTasks) : null;

  return {
    state: { ...state, tasks: nextTasks },
    allSiblingsDoneParentId,
    repeatedNextDate: null,
  };
}

export function completeAllChildren(state: AppState, parentId: string, now: string): AppState {
  const parent = state.tasks[parentId];
  if (!parent || parent.deletedAt !== null) return state;

  const ids = getSubtreeIds(state.tasks, parentId);
  let changed = false;
  const nextTasks = { ...state.tasks };

  for (const id of ids) {
    if (id === parentId) continue;
    const item = nextTasks[id];
    if (item && !isTaskClosed(item.status) && item.nonCompletable !== true) {
      changed = true;
      nextTasks[id] = {
        ...item,
        status: 'done',
        completedAt: now,
        abandonedAt: null,
        snoozedUntil: null,
        updatedAt: now,
        rev: item.rev + 1,
      };
    }
  }

  return changed ? { ...state, tasks: nextTasks } : state;
}

function insertIntoOrderedIds(
  ids: string[],
  movingId: string,
  options: MoveTaskOptions,
): string[] {
  const filtered = ids.filter((x) => x !== movingId);
  if (options.beforeId) {
    const idx = filtered.indexOf(options.beforeId);
    if (idx !== -1) {
      filtered.splice(idx, 0, movingId);
      return filtered;
    }
  }
  if (options.afterId) {
    const idx = filtered.indexOf(options.afterId);
    if (idx !== -1) {
      filtered.splice(idx + 1, 0, movingId);
      return filtered;
    }
  }
  if (options.targetIndex !== undefined) {
    const clamped = Math.max(0, Math.min(filtered.length, options.targetIndex));
    filtered.splice(clamped, 0, movingId);
    return filtered;
  }
  filtered.push(movingId);
  return filtered;
}

export function moveTask(
  state: AppState,
  id: string,
  newParentId: string | null,
  options: MoveTaskOptions,
  now: string,
): MoveTaskResult {
  const task = state.tasks[id];
  if (!task || task.deletedAt !== null) return { ok: false, reason: 'NOT_FOUND' };

  if (newParentId !== null) {
    const targetParent = state.tasks[newParentId];
    if (!targetParent || targetParent.deletedAt !== null) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (newParentId === id || isDescendant(state.tasks, id, newParentId)) {
      return { ok: false, reason: 'CYCLE' };
    }
  }

  const currentInInbox = isInInboxScope(state.tasks, id);
  const destinationInInbox =
    newParentId !== null
      ? isInInboxScope(state.tasks, newParentId)
      : options.targetScope !== undefined
        ? options.targetScope === 'inbox'
        : currentInInbox;

  const sameParentAndScope = task.parentId === newParentId && currentInInbox === destinationInInbox;
  const reorderingPinned = sameParentAndScope && task.isPinned && !isTaskClosed(task.status);

  if (sameParentAndScope && !task.isPinned && !isTaskClosed(task.status)) {
    const effectiveSort = getEffectiveSort(newParentId, state.tasks, state.viewConfig.defaultSort);
    if (effectiveSort !== 'manual') {
      return { ok: false, reason: 'AUTO_SORT_ACTIVE' };
    }
  }

  const nextTasks: Record<string, Task> = { ...state.tasks };

  const siblings = Object.values(state.tasks).filter((t) => {
    if (t.deletedAt !== null || t.parentId !== newParentId || t.id === id) return false;
    if (newParentId === null) {
      return destinationInInbox ? t.status === 'inbox' : t.status !== 'inbox';
    }
    return true;
  });

  if (reorderingPinned) {
    const pinnedSorted = siblings
      .filter((s) => !isTaskClosed(s.status) && s.isPinned)
      .sort((a, b) => (a.pinnedOrder ?? Infinity) - (b.pinnedOrder ?? Infinity) || a.order - b.order || a.id.localeCompare(b.id))
      .map((s) => s.id);
    const ordered = insertIntoOrderedIds(pinnedSorted, id, options);
    ordered.forEach((sid, idx) => {
      const target = nextTasks[sid]!;
      const nextOrderVal = (idx + 1) * ORDER_STEP;
      if (target.pinnedOrder !== nextOrderVal) {
        nextTasks[sid] = {
          ...target,
          pinnedOrder: nextOrderVal,
          updatedAt: now,
          rev: target.rev + 1,
        };
      }
    });
    ensureParentIsList(nextTasks, newParentId, now);
    return { ok: true, state: { ...state, tasks: nextTasks } };
  }

  const siblingIds = siblings
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((s) => s.id);
  const ordered = insertIntoOrderedIds(siblingIds, id, options);

  const subtreeIds = currentInInbox !== destinationInInbox ? new Set(getSubtreeIds(state.tasks, id)) : null;

  ordered.forEach((sid, idx) => {
    const target = nextTasks[sid]!;
    const newOrder = (idx + 1) * ORDER_STEP;
    const isMoving = sid === id;
    const nextParent = isMoving ? newParentId : target.parentId;
    let nextStatus = target.status;
    if (subtreeIds?.has(sid)) {
      // Only inbox nodes transition to active; already-done descendants remain done.
      if (!destinationInInbox && target.status === 'inbox') nextStatus = 'active';
      else if (destinationInInbox && target.status === 'active') nextStatus = 'inbox';
    }
    const nextPinOrd =
      isMoving && target.isPinned && !sameParentAndScope
        ? nextPinnedOrder(state.tasks, newParentId)
        : target.pinnedOrder;

    if (
      target.parentId !== nextParent ||
      target.order !== newOrder ||
      target.status !== nextStatus ||
      target.pinnedOrder !== nextPinOrd
    ) {
      nextTasks[sid] = {
        ...target,
        parentId: nextParent,
        order: newOrder,
        status: nextStatus,
        pinnedOrder: nextPinOrd,
        updatedAt: now,
        rev: target.rev + 1,
      };
    }
  });

  if (subtreeIds) {
    for (const sid of subtreeIds) {
      if (sid === id) continue;
      const descendant = nextTasks[sid]!;
      let nextStatus = descendant.status;
      if (!destinationInInbox && descendant.status === 'inbox') nextStatus = 'active';
      else if (destinationInInbox && descendant.status === 'active') nextStatus = 'inbox';
      if (nextStatus !== descendant.status) {
        nextTasks[sid] = {
          ...descendant,
          status: nextStatus,
          updatedAt: now,
          rev: descendant.rev + 1,
        };
      }
    }
  }
  ensureParentIsList(nextTasks, newParentId, now);

  return { ok: true, state: { ...state, tasks: nextTasks } };
}

export function recordRecentTarget(state: AppState, target: RecentTarget): AppState {
  const deduped = state.viewConfig.recentTargets.filter(
    (item) => !(item.kind === target.kind && item.id === target.id),
  );
  deduped.unshift(target);
  return {
    ...state,
    viewConfig: {
      ...state.viewConfig,
      recentTargets: deduped.slice(0, MAX_RECENT_TARGETS),
    },
  };
}

export function triageInboxTask(
  state: AppState,
  id: string,
  destination: { parentId: string | null; addTagId?: string },
  now: string,
  todayYmd: string,
): MoveTaskResult {
  let current = state;
  if (destination.addTagId) {
    const existing = current.tasks[id];
    if (!existing || existing.deletedAt !== null) return { ok: false, reason: 'NOT_FOUND' };
    const nextTags = existing.tagIds.includes(destination.addTagId)
      ? existing.tagIds
      : [...existing.tagIds, destination.addTagId];
    current = updateTask(current, id, { tagIds: nextTags }, now, todayYmd);
    current = recordRecentTarget(current, { kind: 'tag', id: destination.addTagId });
  }
  const moved = moveTask(current, id, destination.parentId, { targetScope: 'active' }, now);
  if (!moved.ok) return moved;
  let nextState = moved.state;
  if (destination.parentId !== null) {
    nextState = recordRecentTarget(nextState, { kind: 'parent', id: destination.parentId });
  }
  return { ok: true, state: nextState };
}

export function reorderFocusTask(state: AppState, id: string, beforeId: string | null, now: string): AppState {
  const item = state.tasks[id];
  if (!item || item.deletedAt !== null || !item.isFocused || isTaskClosed(item.status)) return state;

  const focusedIds = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && !isTaskClosed(t.status) && t.isFocused && t.id !== id)
    .sort((a, b) => (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((t) => t.id);

  const ordered = insertIntoOrderedIds(focusedIds, id, { beforeId });
  const nextTasks = { ...state.tasks };
  ordered.forEach((fid, idx) => {
    const t = nextTasks[fid]!;
    const order = (idx + 1) * ORDER_STEP;
    if (t.focusOrder !== order) {
      nextTasks[fid] = { ...t, focusOrder: order, updatedAt: now, rev: t.rev + 1 };
    }
  });
  return { ...state, tasks: nextTasks };
}

export function clearFocus(
  state: AppState,
  mode: 'carried' | 'all',
  todayYmd: string,
  now: string,
): AppState {
  let changed = false;
  const nextTasks = { ...state.tasks };
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null || isTaskClosed(task.status) || !task.isFocused) continue;
    const isCarried = task.focusedDate !== null && task.focusedDate < todayYmd;
    if (mode === 'all' || isCarried) {
      changed = true;
      nextTasks[task.id] = {
        ...task,
        isFocused: false,
        focusedDate: null,
        focusOrder: null,
        updatedAt: now,
        rev: task.rev + 1,
      };
    }
  }
  return changed ? { ...state, tasks: nextTasks } : state;
}

export function softDeleteTask(state: AppState, id: string, now: string): AppState {
  const root = state.tasks[id];
  if (!root || root.deletedAt !== null) return state;
  const ids = getSubtreeIds(state.tasks, id);
  const idSet = new Set(ids);
  const nextTasks = { ...state.tasks };
  for (const tid of ids) {
    const item = nextTasks[tid]!;
    nextTasks[tid] = {
      ...item,
      deletedAt: now,
      updatedAt: now,
      rev: item.rev + 1,
    };
  }
  const nextRecent = state.viewConfig.recentTargets.filter((r) => !(r.kind === 'parent' && idSet.has(r.id)));
  return {
    ...state,
    tasks: nextTasks,
    ...(nextRecent.length !== state.viewConfig.recentTargets.length
      ? { viewConfig: { ...state.viewConfig, recentTargets: nextRecent } }
      : {}),
  };
}

export function restoreTask(state: AppState, id: string, now: string): AppState {
  const root = state.tasks[id];
  if (!root || root.deletedAt === null) return state;
  const deletedAtStamp = root.deletedAt;
  const ids = getSubtreeIds(state.tasks, id, true);
  const nextTasks = { ...state.tasks };

  const parentAlive =
    root.parentId !== null &&
    state.tasks[root.parentId] !== undefined &&
    state.tasks[root.parentId]!.deletedAt === null;

  for (const tid of ids) {
    const item = nextTasks[tid]!;
    if (tid !== id && item.deletedAt !== deletedAtStamp) continue;
    nextTasks[tid] = {
      ...item,
      parentId: tid === id && !parentAlive ? null : item.parentId,
      deletedAt: null,
      updatedAt: now,
      rev: item.rev + 1,
    };
  }
  if (parentAlive) {
    ensureParentIsList(nextTasks, root.parentId, now);
  }
  return { ...state, tasks: nextTasks };
}

export function purgeTask(state: AppState, id: string): AppState {
  const root = state.tasks[id];
  if (!root || root.deletedAt === null) return state;
  const deletedAtStamp = root.deletedAt;
  const subtreeIds = getSubtreeIds(state.tasks, id, true);
  const purgeSet = new Set<string>([id]);
  for (const tid of subtreeIds) {
    if (state.tasks[tid]?.deletedAt === deletedAtStamp) {
      purgeSet.add(tid);
    }
  }
  const nextTasks: Record<string, Task> = {};
  for (const [tid, task] of Object.entries(state.tasks)) {
    if (!purgeSet.has(tid)) nextTasks[tid] = task;
  }
  return { ...state, tasks: nextTasks };
}

export function emptyTrash(state: AppState): AppState {
  const nextTasks: Record<string, Task> = {};
  let changed = false;
  for (const [tid, task] of Object.entries(state.tasks)) {
    if (task.deletedAt === null) nextTasks[tid] = task;
    else changed = true;
  }
  return changed ? { ...state, tasks: nextTasks } : state;
}

export function setTaskAbandoned(
  state: AppState,
  id: string,
  abandoned: boolean,
  now: string,
): { state: AppState; changed: boolean } {
  const existing = state.tasks[id];
  if (!existing || existing.deletedAt !== null || existing.nonCompletable === true) {
    return { state, changed: false };
  }
  if (abandoned) {
    if (existing.status === 'abandoned') return { state, changed: false };
    const updated: Task = {
      ...existing,
      status: 'abandoned',
      abandonedAt: now,
      completedAt: null,
      isFocused: false,
      focusedDate: null,
      focusOrder: null,
      snoozedUntil: null,
      updatedAt: now,
      rev: existing.rev + 1,
    };
    return {
      state: { ...state, tasks: { ...state.tasks, [id]: updated } },
      changed: true,
    };
  }
  if (existing.status !== 'abandoned') return { state, changed: false };
  const restoredStatus: TaskStatus =
    existing.parentId !== null && isInInboxScope(state.tasks, existing.parentId) ? 'inbox' : 'active';
  const updated: Task = {
    ...existing,
    status: restoredStatus,
    abandonedAt: null,
    updatedAt: now,
    rev: existing.rev + 1,
  };
  return {
    state: { ...state, tasks: { ...state.tasks, [id]: updated } },
    changed: true,
  };
}

export function deferTasks(
  state: AppState,
  taskIds: readonly string[],
  delta: DeferDelta,
  now: string,
  todayYmd: string,
): { state: AppState; count: number } {
  const uniqueIds = [...new Set(taskIds)];
  if (uniqueIds.length === 0) return { state, count: 0 };

  const shiftYmd = (ymd: string): string => {
    if (delta.kind === 'days') return addDaysYmd(ymd, delta.days);
    const dow = weekdayOfYmd(todayYmd);
    const offset = dow === 0 ? 1 : 8 - dow;
    return addDaysYmd(todayYmd, offset);
  };

  const replaceDatePrefix = (value: string, nextYmd: string): string =>
    value.length > 10 ? `${nextYmd}${value.slice(10)}` : nextYmd;

  let count = 0;
  const nextTasks = { ...state.tasks };

  for (const id of uniqueIds) {
    const task = nextTasks[id];
    if (!task || task.deletedAt !== null || task.nonCompletable === true || isTaskClosed(task.status)) {
      continue;
    }

    let nextScheduledAt = task.scheduledAt;
    let nextScheduledEndAt = task.scheduledEndAt;
    let nextDueAt = task.dueAt;
    let nextDueHasTime = task.dueHasTime;
    let clearDueFlag = task.clearDue;

    if (task.scheduledAt !== null) {
      const oldYmd = task.scheduledAt.slice(0, 10);
      const newYmd = shiftYmd(oldYmd);
      nextScheduledAt = replaceDatePrefix(task.scheduledAt, newYmd);
      if (task.scheduledEndAt !== null) {
        const diffDays = diffDaysYmd(oldYmd, newYmd);
        const newEndYmd = addDaysYmd(task.scheduledEndAt.slice(0, 10), diffDays);
        nextScheduledEndAt = replaceDatePrefix(task.scheduledEndAt, newEndYmd);
      }
    }

    if (task.dueAt !== null) {
      const newDueYmd = shiftYmd(task.dueAt.slice(0, 10));
      nextDueAt = replaceDatePrefix(task.dueAt, newDueYmd);
    }

    if (task.scheduledAt === null && task.dueAt === null) {
      nextDueAt = shiftYmd(todayYmd);
      nextDueHasTime = false;
      clearDueFlag = undefined;
    }

    const updated: Task = {
      ...task,
      scheduledAt: nextScheduledAt,
      scheduledEndAt: nextScheduledEndAt,
      dueAt: nextDueAt,
      dueHasTime: nextDueHasTime,
      snoozedUntil: null,
      updatedAt: now,
      rev: task.rev + 1,
    };
    if (clearDueFlag) {
      updated.clearDue = true;
    } else {
      delete updated.clearDue;
    }

    nextTasks[id] = updated;
    count += 1;
  }

  if (count === 0) return { state, count: 0 };
  return { state: { ...state, tasks: nextTasks }, count };
}

export function purgeExpiredTrash(
  state: AppState,
  nowIso: string,
  retentionDays: number,
): { state: AppState; purgedCount: number } {
  if (retentionDays <= 0) return { state, purgedCount: 0 };
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) return { state, purgedCount: 0 };
  const cutoffMs = nowMs - retentionDays * 86_400_000;

  const expiredRoots: string[] = [];
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) {
      const deletedMs = Date.parse(task.deletedAt);
      if (Number.isFinite(deletedMs) && deletedMs <= cutoffMs) {
        expiredRoots.push(task.id);
      }
    }
  }
  if (expiredRoots.length === 0) return { state, purgedCount: 0 };

  const purgeSet = new Set<string>();
  for (const rootId of expiredRoots) {
    for (const did of getSubtreeIds(state.tasks, rootId, true)) {
      if (state.tasks[did]?.deletedAt !== null) {
        purgeSet.add(did);
      }
    }
  }
  if (purgeSet.size === 0) return { state, purgedCount: 0 };

  const nextTasks: Record<string, Task> = {};
  for (const [tid, task] of Object.entries(state.tasks)) {
    if (!purgeSet.has(tid)) nextTasks[tid] = task;
  }
  return { state: { ...state, tasks: nextTasks }, purgedCount: purgeSet.size };
}

function cloneTemplateRecurrence(rule: RecurrenceRule | null): RecurrenceRule | null {
  if (!rule) return null;
  const { completedCount: _omit, weekdays, skipWeekdays, skipDates, monthDayNth, ...rest } = rule;
  return {
    ...rest,
    ...(weekdays ? { weekdays: [...weekdays] } : {}),
    ...(skipWeekdays ? { skipWeekdays: [...skipWeekdays] } : {}),
    ...(skipDates ? { skipDates: [...skipDates] } : {}),
    ...(monthDayNth ? { monthDayNth: { ...monthDayNth } } : {}),
  };
}

export function extractTaskTemplate(
  state: AppState,
  taskId: string,
  rawName: string,
  nowIso: string,
  templateId: string,
): TaskTemplate | null {
  const root = state.tasks[taskId];
  if (!root || root.deletedAt !== null) return null;

  const childrenByParent = new Map<string, Task[]>();
  for (const t of Object.values(state.tasks)) {
    if (t.deletedAt !== null || t.parentId === null) continue;
    const list = childrenByParent.get(t.parentId);
    if (list) list.push(t);
    else childrenByParent.set(t.parentId, [t]);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  const visited = new Set<string>();
  const buildNode = (t: Task, depth: number): TaskTemplateNode => {
    visited.add(t.id);
    const children: TaskTemplateNode[] = [];
    if (depth < 20) {
      for (const child of childrenByParent.get(t.id) ?? []) {
        if (!visited.has(child.id)) {
          children.push(buildNode(child, depth + 1));
        }
      }
    }
    const offsets = normalizeReminderOffsets(t.reminderOffsets);
    return {
      title: t.title,
      note: t.note,
      ...(t.iconColor !== undefined ? { iconColor: t.iconColor } : {}),
      priority: t.priority,
      ...(t.isList ? { isList: true } : {}),
      ...(t.nonCompletable ? { nonCompletable: true } : {}),
      tagIds: [...t.tagIds],
      recurrence: cloneTemplateRecurrence(t.recurrence),
      ...(t.reminderTime !== undefined ? { reminderTime: t.reminderTime } : {}),
      ...(offsets.length > 0 ? { reminderOffsets: offsets } : {}),
      children,
    };
  };

  return {
    id: templateId,
    name: rawName.trim() || root.title,
    createdAt: nowIso,
    root: buildNode(root, 0),
  };
}

export function instantiateTaskTemplate(
  state: AppState,
  template: TaskTemplate,
  target: { parentId: string | null; status: 'inbox' | 'active' },
  nowIso: string,
  todayYmd: string,
  nextId: IdGenerator,
): { state: AppState; rootId: string | null; count: number } {
  const validParentId =
    target.parentId !== null && state.tasks[target.parentId]?.deletedAt === null ? target.parentId : null;
  let current = state;
  let count = 0;

  const insertNode = (
    node: TaskTemplateNode,
    parentId: string | null,
    depth: number,
    isRoot: boolean,
  ): string | null => {
    if (depth > 20) return null;
    const validTagIds = node.tagIds.filter((tid) => current.tags[tid] && current.tags[tid]!.deletedAt === null);
    const res = createTask(
      current,
      {
        title: node.title,
        note: node.note,
        iconColor: node.iconColor,
        parentId,
        status: isRoot ? (parentId !== null ? undefined : target.status) : undefined,
        priority: node.priority,
        isList: node.isList || node.children.length > 0,
        nonCompletable: node.nonCompletable,
        tagIds: validTagIds,
        recurrence: cloneTemplateRecurrence(node.recurrence ?? null),
        reminderTime: node.reminderTime ?? null,
        reminderOffsets: node.reminderOffsets,
      },
      nowIso,
      todayYmd,
      nextId,
    );
    if (!res.task) return null;
    current = res.state;
    count += 1;
    if (depth < 20) {
      for (const child of node.children) {
        insertNode(child, res.task.id, depth + 1, false);
      }
    }
    return res.task.id;
  };

  const rootId = insertNode(template.root, validParentId, 0, true);
  return { state: current, rootId, count };
}

export function updateViewConfig(
  state: AppState,
  patch: Partial<ViewConfig>,
): AppState {
  return {
    ...state,
    viewConfig: {
      ...state.viewConfig,
      ...patch,
      themeColor: normalizeHexColor(patch.themeColor) ?? state.viewConfig.themeColor,
      rowDisplay: patch.rowDisplay
        ? {
            ...state.viewConfig.rowDisplay,
            ...patch.rowDisplay,
            visibleFields: patch.rowDisplay.visibleFields
              ? { ...state.viewConfig.rowDisplay.visibleFields, ...patch.rowDisplay.visibleFields }
              : state.viewConfig.rowDisplay.visibleFields,
          }
        : state.viewConfig.rowDisplay,
      createDefaults: patch.createDefaults
        ? { ...state.viewConfig.createDefaults, ...patch.createDefaults }
        : state.viewConfig.createDefaults,
    },
  };
}

export function replaceViewConfig(state: AppState, viewConfig: ViewConfig): AppState {
  const themeColor = normalizeHexColor(viewConfig.themeColor) ?? DEFAULT_THEME_COLOR;
  return { ...state, viewConfig: themeColor === viewConfig.themeColor ? viewConfig : { ...viewConfig, themeColor } };
}
