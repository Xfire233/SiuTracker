import type { IdGenerator } from './ports';
import { computeNextOccurrence } from './recurrence';
import { formatLocalYmd } from './time';
import type {
  AppState,
  BreadcrumbItem,
  CreateTaskInput,
  MoveTaskOptions,
  MoveTaskResult,
  OutlineNode,
  RecentTarget,
  SortField,
  Task,
  TaskPatch,
  ToggleDoneResult,
  ViewConfig,
} from './types';
import { createDefaultViewConfig } from './viewConfig';

const ORDER_STEP = 1000;
const MAX_RECENT_TARGETS = 5;

export function createEmptyState(): AppState {
  return {
    tasks: {},
    tags: {},
    viewConfig: createDefaultViewConfig(),
  };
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

export function createTask(
  state: AppState,
  input: CreateTaskInput,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
): { state: AppState; task: Task | null } {
  const title = input.title.trim();
  if (!title) return { state, task: null };

  const parentId =
    input.parentId !== undefined &&
    input.parentId !== null &&
    state.tasks[input.parentId] &&
    state.tasks[input.parentId]!.deletedAt === null
      ? input.parentId
      : null;

  const inferredStatus =
    input.status ??
    (parentId !== null
      ? isInInboxScope(state.tasks, parentId)
        ? 'inbox'
        : 'active'
      : state.viewConfig.createDefaults.defaultDestination);

  const isPinned = input.isPinned ?? false;
  const isFocused = input.isFocused ?? false;
  const task: Task = {
    id: nextId(),
    parentId,
    order: nextSiblingOrder(state.tasks, parentId),
    title,
    note: input.note ?? '',
    status: inferredStatus,
    completedAt: inferredStatus === 'done' ? now : null,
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
    recurrence: input.recurrence ? { ...input.recurrence } : null,
    ...(input.reminderTime ? { reminderTime: input.reminderTime } : {}),
    tagIds: uniqueValidTagIds(state, input.tagIds),
    childSortOverride: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    rev: 1,
  };

  return {
    state: {
      ...state,
      tasks: { ...state.tasks, [task.id]: task },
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

  const nextPinned = patch.isPinned ?? existing.isPinned;
  const resolvedPinnedOrder = nextPinned
    ? (existing.pinnedOrder ?? nextPinnedOrder(state.tasks, existing.parentId))
    : null;

  const nextFocused = patch.isFocused ?? existing.isFocused;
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

  const updated: Task = {
    ...existing,
    title: nextTitle,
    note: patch.note ?? existing.note,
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
    recurrence:
      patch.recurrence !== undefined
        ? patch.recurrence
          ? { ...patch.recurrence }
          : null
        : existing.recurrence,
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

  if (patch.syncToDeviceCalendar !== undefined) {
    if (patch.syncToDeviceCalendar) updated.syncToDeviceCalendar = true;
    else delete updated.syncToDeviceCalendar;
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
  options?: { stopRecurrence?: boolean },
): ToggleDoneResult {
  const existing = state.tasks[id];
  if (!existing || existing.deletedAt !== null) {
    return { state, allSiblingsDoneParentId: null, repeatedNextDate: null };
  }

  const markingDone = existing.status !== 'done';
  const reopenedStatus =
    existing.parentId !== null && isInInboxScope(state.tasks, existing.parentId) ? 'inbox' : 'active';

  if (markingDone && existing.recurrence !== null && !options?.stopRecurrence) {
    const nextOcc = computeNextOccurrence(existing, existing.recurrence, todayYmd);
    const updatedRule =
      nextOcc.anchorDay !== undefined
        ? { ...existing.recurrence, anchorDay: nextOcc.anchorDay }
        : existing.recurrence;
    const advanced: Task = {
      ...existing,
      scheduledAt: nextOcc.scheduledAt,
      scheduledEndAt: nextOcc.scheduledEndAt,
      dueAt: nextOcc.dueAt,
      recurrence: updatedRule,
      completedAt: null,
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
            updatedAt: now,
            rev: child.rev + 1,
          };
        }
      }
    }
    return {
      state: { ...state, tasks: nextTasks },
      allSiblingsDoneParentId: null,
      repeatedNextDate: nextOcc.primaryNextYmd,
    };
  }

  const updated: Task = {
    ...existing,
    status: markingDone ? 'done' : reopenedStatus,
    completedAt: markingDone ? now : null,
    recurrence: options?.stopRecurrence ? null : existing.recurrence,
    // Keep isPinned & pinnedOrder intact when completed so reopening restores top placement.
    updatedAt: now,
    rev: existing.rev + 1,
  };

  const nextTasks = { ...state.tasks, [id]: updated };
  let allSiblingsDoneParentId: string | null = null;

  if (markingDone && existing.parentId !== null) {
    const parent = nextTasks[existing.parentId];
    if (parent && parent.deletedAt === null && parent.status !== 'done') {
      const siblings = Object.values(nextTasks).filter(
        (t) => t.deletedAt === null && t.parentId === parent.id,
      );
      if (siblings.length > 0 && siblings.every((s) => s.status === 'done')) {
        allSiblingsDoneParentId = parent.id;
      }
    }
  }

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
    if (item && item.status !== 'done') {
      changed = true;
      nextTasks[id] = {
        ...item,
        status: 'done',
        completedAt: now,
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
  const reorderingPinned = sameParentAndScope && task.isPinned && task.status !== 'done';

  if (sameParentAndScope && !task.isPinned && task.status !== 'done') {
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
      .filter((s) => s.status !== 'done' && s.isPinned)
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
  if (!item || item.deletedAt !== null || !item.isFocused || item.status === 'done') return state;

  const focusedIds = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && t.status !== 'done' && t.isFocused && t.id !== id)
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
    if (task.deletedAt !== null || task.status === 'done' || !task.isFocused) continue;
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
    viewConfig: { ...state.viewConfig, recentTargets: nextRecent },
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

export function updateViewConfig(
  state: AppState,
  patch: Partial<ViewConfig>,
): AppState {
  return {
    ...state,
    viewConfig: {
      ...state.viewConfig,
      ...patch,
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
  return { ...state, viewConfig };
}
