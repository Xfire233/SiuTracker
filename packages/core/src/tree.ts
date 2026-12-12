import { normalizeHexColor, normalizeIconColor } from './colors';
import type { IdGenerator } from './ports';
import { computeNextOccurrence, normalizeRecurrenceExclusions } from './recurrence';
import { normalizeReminderOffsets } from './reminders';
import { addDaysYmd, diffDaysYmd, formatLocalYmd, parseYmd, weekdayOfYmd } from './time';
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
  return collectSubtree(tasks, rootId, includeDeleted ? undefined : null);
}

// A trash group is connected by edges with the same deletion stamp, not just
// a set of matching timestamps anywhere below the selected root.
function collectSubtree(
  tasks: Readonly<Record<string, Task>>,
  rootId: string,
  deletedAt: string | null | undefined,
): string[] {
  const root = tasks[rootId];
  if (!Object.hasOwn(tasks, rootId) || !root || (deletedAt !== undefined && root.deletedAt !== deletedAt)) return [];
  const byParent = new Map<string, string[]>();
  for (const task of Object.values(tasks)) {
    if (deletedAt !== undefined && task.deletedAt !== deletedAt) continue;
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

type OpenStatus = 'active' | 'inbox';

function parentScope(tasks: Readonly<Record<string, Task>>, parentId: string | null): OpenStatus {
  return parentId !== null && isInInboxScope(tasks, parentId) ? 'inbox' : 'active';
}

interface Placement {
  parentId: string | null;
  scope: OpenStatus | null;
  order: number;
  pinnedOrder: number;
  focusOrder: number;
}

function creationPlacement(state: AppState, target: string | null): Placement {
  const parentId = target !== null && state.tasks[target]?.deletedAt === null ? target : null;
  const placement: Placement = {
    parentId,
    scope: parentId === null ? null : parentScope(state.tasks, parentId),
    order: 0,
    pinnedOrder: 0,
    focusOrder: 0,
  };
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) continue;
    if (task.parentId === parentId) {
      placement.order = Math.max(placement.order, task.order);
      if (task.isPinned) placement.pinnedOrder = Math.max(placement.pinnedOrder, task.pinnedOrder ?? 0);
    }
    if (task.isFocused) placement.focusOrder = Math.max(placement.focusOrder, task.focusOrder ?? 0);
  }
  return placement;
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
  const task = buildTask(state, input, now, todayYmd, nextId);
  if (!task) return { state, task: null };
  const tasks = { ...state.tasks, [task.id]: task };
  ensureParentIsList(tasks, task.parentId, now);
  return { state: { ...state, tasks }, task };
}

function buildTask(
  state: AppState,
  input: CreateTaskInput,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
  placement?: Placement,
): Task | null {
  const title = input.title.trim();
  if (!title) return null;
  const iconColor = normalizeIconColor(input.iconColor);
  if (input.iconColor !== undefined && iconColor === undefined) return null;
  const id = nextId();
  if (!id.trim() || id in state.tasks) return null;
  placement ??= creationPlacement(state, input.parentId ?? null);

  const nonCompletable = input.nonCompletable === true;
  const isList = nonCompletable || input.isList === true;
  const requested = input.status ?? state.viewConfig.createDefaults.defaultDestination;
  const status = isTaskClosed(requested)
    ? nonCompletable ? (placement.scope ?? 'active') : requested
    : (placement.scope ?? requested);
  const scheduledAt = input.scheduledAt ?? null;
  const dueAt = input.clearDue ? null : (input.dueAt ?? null);

  const isPinned = input.isPinned ?? false;
  const isFocused = nonCompletable || status === 'abandoned' ? false : (input.isFocused ?? false);
  const normalizedOffsets = nonCompletable ? [] : normalizeReminderOffsets(input.reminderOffsets);
  return {
    id,
    parentId: placement.parentId,
    order: (placement.order += ORDER_STEP),
    title,
    note: input.note ?? '',
    ...(iconColor !== undefined ? { iconColor } : {}),
    status,
    completedAt: status === 'done' ? now : null,
    abandonedAt: status === 'abandoned' ? now : null,
    priority: input.priority ?? 'inherit',
    isPinned,
    pinnedOrder: isPinned ? (placement.pinnedOrder += ORDER_STEP) : null,
    isFocused,
    focusedDate: isFocused ? (input.focusedDate ?? todayYmd) : null,
    focusOrder: isFocused ? (placement.focusOrder += ORDER_STEP) : null,
    scheduledAt,
    scheduledEndAt: scheduledAt === null ? null : (input.scheduledEndAt ?? null),
    scheduledHasTime: scheduledAt !== null && input.scheduledHasTime === true,
    dueAt,
    dueHasTime: dueAt !== null && input.dueHasTime === true,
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
}

// A paste/template owns one task-map copy. Children of a newly allocated ID
// have no existing siblings, so their order counters always start at zero.
function insertForest<Node extends { children: Node[] }>(
  state: AppState,
  nodes: readonly Node[],
  parentId: string | null,
  inputFor: (node: Node, root: boolean) => CreateTaskInput,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
  maxDepth = Infinity,
): { state: AppState; createdIds: string[] } {
  if (nodes.length === 0) return { state, createdIds: [] };
  const placement = creationPlacement(state, parentId);
  const draft = { ...state, tasks: { ...state.tasks } };
  const createdIds: string[] = [];
  const stack = [{ nodes, index: 0, placement }];
  while (stack.length > 0) {
    const level = stack[stack.length - 1]!;
    if (level.index === level.nodes.length) {
      stack.pop();
      continue;
    }
    const node = level.nodes[level.index++]!;
    const input = inputFor(node, stack.length === 1);
    const task = buildTask(draft, input, now, todayYmd, nextId, level.placement);
    if (!task) return { state, createdIds: [] };
    draft.tasks[task.id] = task;
    createdIds.push(task.id);
    if (node.children.length && stack.length <= maxDepth) {
      task.isList = true;
      stack.push({
        nodes: node.children,
        index: 0,
        placement: {
          parentId: task.id,
          scope: level.placement.scope ?? (task.status === 'inbox' ? 'inbox' : 'active'),
          order: 0,
          pinnedOrder: 0,
          focusOrder: 0,
        },
      });
    }
  }
  ensureParentIsList(draft.tasks, placement.parentId, now);
  return { state: draft, createdIds };
}

export function createTasksFromOutline(
  state: AppState,
  nodes: readonly OutlineNode[],
  baseInput: Omit<CreateTaskInput, 'title'>,
  now: string,
  todayYmd: string,
  nextId: IdGenerator,
): { state: AppState; createdIds: string[] } {
  return insertForest(
    state, nodes, baseInput.parentId ?? null,
    (node, root) => ({
      ...(root ? baseInput : {}),
      title: node.title,
      status: node.done ? 'done' : root ? baseInput.status : undefined,
    }),
    now, todayYmd, nextId,
  );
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
  const nextStatus = nextNonCompletable && isTaskClosed(existing.status)
    ? parentScope(state.tasks, existing.parentId)
    : existing.status;
  const nextCompletedAt = nextNonCompletable ? null : existing.completedAt;
  const nextAbandonedAt = nextStatus !== 'abandoned'
    ? null
    : patch.abandonedAt !== undefined
      ? patch.abandonedAt
      : (existing.abandonedAt ?? null);

  const nextFocused = !nextNonCompletable && nextStatus !== 'abandoned' && (patch.isFocused ?? existing.isFocused);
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
        : nextDueAt !== existing.dueAt || nextScheduledAt !== existing.scheduledAt || nextScheduledEndAt !== existing.scheduledEndAt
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
    dueHasTime: nextDueAt !== null && nextDueHasTime,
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

function reopenedRule(task: Task): RecurrenceRule | null {
  const rule = task.recurrence;
  if (task.status !== 'done' || !rule?.completedCount) return rule;
  return { ...rule, completedCount: rule.completedCount - 1 };
}

function reopenTask(task: Task, status: OpenStatus, now: string): Task {
  return {
    ...task,
    status,
    completedAt: null,
    abandonedAt: null,
    snoozedUntil: null,
    recurrence: reopenedRule(task),
    updatedAt: now,
    rev: task.rev + 1,
  };
}

function completeOccurrence(task: Task, now: string, todayYmd: string, stop = false): Task {
  let recurrence = stop ? null : task.recurrence;
  const occ = recurrence && !isTaskClosed(task.status) ? computeNextOccurrence(task, recurrence, todayYmd) : null;
  if (occ && recurrence) {
    recurrence = {
      ...recurrence,
      ...(occ.anchorDay !== undefined ? { anchorDay: occ.anchorDay } : {}),
      completedCount: occ.nextCompletedCount,
    };
  }
  return {
    ...task,
    ...(occ && !occ.ended
      ? { scheduledAt: occ.scheduledAt, scheduledEndAt: occ.scheduledEndAt, dueAt: occ.dueAt, completedAt: null }
      : { status: 'done' as const, completedAt: task.completedAt ?? now }),
    ...(occ?.ended ? { isFocused: false, focusedDate: null, focusOrder: null } : {}),
    abandonedAt: null,
    snoozedUntil: null,
    recurrence,
    updatedAt: now,
    rev: task.rev + 1,
  };
}

function finishedParentId(tasks: Readonly<Record<string, Task>>, parentId: string | null): string | null {
  if (parentId === null) return null;
  const parent = tasks[parentId];
  if (!parent || parent.deletedAt !== null || isTaskClosed(parent.status) || parent.nonCompletable) return null;
  for (const task of Object.values(tasks)) {
    if (task.parentId === parentId && task.deletedAt === null && !task.nonCompletable && !isTaskClosed(task.status)) {
      return null;
    }
  }
  return parentId;
}

function normalizeDescendantScope(tasks: Record<string, Task>, id: string, scope: OpenStatus, now: string): void {
  for (const childId of getSubtreeIds(tasks, id)) {
    const child = tasks[childId]!;
    if (childId !== id && !isTaskClosed(child.status) && child.status !== scope) {
      tasks[childId] = { ...child, status: scope, updatedAt: now, rev: child.rev + 1 };
    }
  }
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
  if (stopRec && existing.status === 'done' && !existing.recurrence) {
    return { state, allSiblingsDoneParentId: null, repeatedNextDate: null };
  }
  const reopening = existing.status === 'done' && !stopRec;
  const updated = reopening
    ? reopenTask(existing, parentScope(state.tasks, existing.parentId), now)
    : completeOccurrence(existing, now, todayYmd, stopRec);
  const tasks = { ...state.tasks, [id]: updated };
  const advanced = !reopening && updated.status !== 'done';
  if (advanced && updated.recurrence?.resetChildrenOnRepeat) {
    const scope = parentScope(tasks, existing.parentId ?? id);
    for (const childId of getSubtreeIds(tasks, id)) {
      const child = tasks[childId]!;
      if (child.status === 'done') tasks[childId] = reopenTask(child, scope, now);
    }
  } else if (existing.parentId === null && existing.status === 'inbox' && updated.status === 'done') {
    normalizeDescendantScope(tasks, id, 'active', now);
  }
  const completed = existing.status !== 'done' && updated.status === 'done';
  return {
    state: { ...state, tasks },
    allSiblingsDoneParentId: completed ? finishedParentId(tasks, existing.parentId) : null,
    repeatedNextDate: advanced ? (updated.scheduledAt ?? updated.dueAt)!.slice(0, 10) : null,
    ...(completed && existing.recurrence && !stopRec && !isTaskClosed(existing.status) ? { recurrenceEnded: true } : {}),
  };
}

export function completeAllChildren(state: AppState, parentId: string, now: string): AppState {
  const parent = state.tasks[parentId];
  if (!parent || parent.deletedAt !== null) return state;

  const ids = getSubtreeIds(state.tasks, parentId);
  const todayYmd = formatLocalYmd(new Date(now));
  const resetting = new Set<string>();
  const scope = parentScope(state.tasks, parentId);
  let tasks = state.tasks;
  // Traversal is parent-first. Propagate a reset down the same walk rather
  // than rebuilding an index for each nested repeating list.
  for (const id of ids) {
    if (id === parentId) continue;
    const item = state.tasks[id]!;
    const reset = resetting.has(item.parentId!);
    let updated = item;
    if (!item.nonCompletable && !isTaskClosed(item.status)) {
      updated = completeOccurrence(item, now, todayYmd);
      if (updated.status !== 'done' && updated.recurrence?.resetChildrenOnRepeat) resetting.add(id);
    }
    if (reset) {
      resetting.add(id);
      if (updated.status === 'done') {
        updated = { ...reopenTask(updated, scope, now), rev: item.rev + 1 };
      }
    }
    if (updated !== item) {
      if (tasks === state.tasks) tasks = { ...tasks };
      tasks[id] = updated;
    }
  }
  return tasks === state.tasks ? state : { ...state, tasks };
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

  const anchorId = options.beforeId ?? options.afterId;
  const anchor = anchorId ? state.tasks[anchorId] : undefined;
  if (anchorId && (!anchor || anchor.deletedAt !== null || anchor.parentId !== newParentId)) {
    return { ok: false, reason: 'NOT_FOUND' };
  }
  if (anchorId === id) return { ok: true, state };
  const currentInInbox = isInInboxScope(state.tasks, id);
  const destinationInInbox = newParentId !== null
    ? isInInboxScope(state.tasks, newParentId)
    : !isTaskClosed(task.status) && (options.targetScope !== undefined
      ? options.targetScope === 'inbox'
      : anchor ? anchor.status === 'inbox' : currentInInbox);
  const scope = destinationInInbox ? 'inbox' : 'active';
  const sameParentAndScope = task.parentId === newParentId && currentInInbox === destinationInInbox;
  const reorderingPinned = task.isPinned && !isTaskClosed(task.status);

  if (sameParentAndScope && !task.isPinned && !isTaskClosed(task.status)) {
    const effectiveSort = getEffectiveSort(newParentId, state.tasks, state.viewConfig.defaultSort);
    if (effectiveSort !== 'manual') {
      return { ok: false, reason: 'AUTO_SORT_ACTIVE' };
    }
  }

  const nextTasks: Record<string, Task> = { ...state.tasks };
  const moving = !sameParentAndScope;
  const append = !anchorId && options.targetIndex === undefined;
  if (moving) {
    const placement = creationPlacement(state, newParentId);
    nextTasks[id] = {
      ...task,
      parentId: newParentId,
      status: isTaskClosed(task.status) ? task.status : scope,
      order: placement.order + ORDER_STEP,
      pinnedOrder: task.isPinned ? placement.pinnedOrder + ORDER_STEP : null,
      updatedAt: now,
      rev: task.rev + 1,
    };
    if (currentInInbox !== destinationInInbox) normalizeDescendantScope(nextTasks, id, scope, now);
    ensureParentIsList(nextTasks, newParentId, now);
    if (append) return { ok: true, state: { ...state, tasks: nextTasks } };
  }

  const siblings = Object.values(state.tasks).filter((t) => {
    if (t.deletedAt !== null || t.parentId !== newParentId || t.id === id) return false;
    if (newParentId === null) {
      return destinationInInbox ? t.status === 'inbox' : t.status !== 'inbox';
    }
    return true;
  });

  const sorted = reorderingPinned
    ? siblings.filter((s) => !isTaskClosed(s.status) && s.isPinned)
        .sort((a, b) => (a.pinnedOrder ?? Infinity) - (b.pinnedOrder ?? Infinity) || a.order - b.order || a.id.localeCompare(b.id))
    : siblings.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const ordered = insertIntoOrderedIds(sorted.map((s) => s.id), id, options);
  const field = reorderingPinned ? 'pinnedOrder' : 'order';
  let changed = moving;
  ordered.forEach((sid, idx) => {
    const target = nextTasks[sid]!;
    const value = (idx + 1) * ORDER_STEP;
    if (target[field] !== value) {
      nextTasks[sid] = { ...target, [field]: value, updatedAt: now, rev: state.tasks[sid]!.rev + 1 };
      changed = true;
    }
  });
  if (!changed) return { ok: true, state };

  return { ok: true, state: { ...state, tasks: nextTasks } };
}

export function recordRecentTarget(state: AppState, target: RecentTarget): AppState {
  const first = state.viewConfig.recentTargets[0];
  if (first?.kind === target.kind && first.id === target.id) return state;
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
  const existing = state.tasks[id];
  if (!existing || existing.deletedAt !== null || !isInInboxScope(state.tasks, id)) {
    return { ok: false, reason: 'NOT_FOUND' };
  }
  if (destination.parentId !== null && isInInboxScope(state.tasks, destination.parentId)) {
    return { ok: false, reason: isDescendant(state.tasks, id, destination.parentId) ? 'CYCLE' : 'NOT_FOUND' };
  }
  let current = state;
  if (destination.addTagId !== undefined) {
    if (state.tags[destination.addTagId]?.deletedAt !== null) return { ok: false, reason: 'NOT_FOUND' };
    if (!existing.tagIds.includes(destination.addTagId)) {
      current = updateTask(state, id, { tagIds: [...existing.tagIds, destination.addTagId] }, now, todayYmd);
    }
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
  if (!item || item.deletedAt !== null || !item.isFocused || isTaskClosed(item.status) || beforeId === id) return state;

  const focusedIds = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && !isTaskClosed(t.status) && t.isFocused && t.id !== id)
    .sort((a, b) => (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((t) => t.id);
  if (beforeId !== null && !focusedIds.includes(beforeId)) return state;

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
  matchesTask?: (task: Task) => boolean,
): AppState {
  let nextTasks = state.tasks;
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null || isTaskClosed(task.status) || !task.isFocused) continue;
    const isCarried = task.focusedDate !== null && task.focusedDate < todayYmd;
    if ((mode === 'all' || isCarried) && (!matchesTask || matchesTask(task))) {
      if (nextTasks === state.tasks) nextTasks = { ...state.tasks };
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
  return nextTasks === state.tasks ? state : { ...state, tasks: nextTasks };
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
  if (typeof root?.deletedAt !== 'string') return state;
  const ids = collectSubtree(state.tasks, id, root.deletedAt);
  const nextTasks = { ...state.tasks };

  const parentId = root.parentId !== null && state.tasks[root.parentId]?.deletedAt === null &&
    !isDescendant(state.tasks, id, root.parentId) ? root.parentId : null;
  const scope = parentId === null ? (root.status === 'inbox' ? 'inbox' : 'active') : parentScope(state.tasks, parentId);

  for (const tid of ids) {
    const item = nextTasks[tid]!;
    nextTasks[tid] = {
      ...item,
      parentId: tid === id ? parentId : item.parentId,
      status: isTaskClosed(item.status) ? item.status : scope,
      deletedAt: null,
      updatedAt: now,
      rev: item.rev + 1,
    };
  }
  ensureParentIsList(nextTasks, parentId, now);
  return { ...state, tasks: nextTasks };
}

export function purgeTask(state: AppState, id: string): AppState {
  const root = state.tasks[id];
  if (typeof root?.deletedAt !== 'string') return state;
  return removeTrash(state, new Set(collectSubtree(state.tasks, id, root.deletedAt)));
}

function removeTrash(state: AppState, ids: ReadonlySet<string>): AppState {
  if (ids.size === 0) return state;
  const nextTasks: Record<string, Task> = {};
  for (const task of Object.values(state.tasks)) {
    if (ids.has(task.id)) continue;
    // A separately deleted group, or a live child introduced by sync, survives.
    nextTasks[task.id] = task.parentId !== null && ids.has(task.parentId)
      ? { ...task, parentId: null, rev: task.rev + 1 }
      : task;
  }
  return { ...state, tasks: nextTasks };
}

export function emptyTrash(state: AppState): AppState {
  const ids = new Set<string>();
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) ids.add(task.id);
  }
  return removeTrash(state, ids);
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
      recurrence: reopenedRule(existing),
      isFocused: false,
      focusedDate: null,
      focusOrder: null,
      snoozedUntil: null,
      updatedAt: now,
      rev: existing.rev + 1,
    };
    const tasks = { ...state.tasks, [id]: updated };
    if (existing.parentId === null && existing.status === 'inbox') normalizeDescendantScope(tasks, id, 'active', now);
    return { state: { ...state, tasks }, changed: true };
  }
  if (existing.status !== 'abandoned') return { state, changed: false };
  const updated = reopenTask(existing, parentScope(state.tasks, existing.parentId), now);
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
      // Moving the start to Monday shifts an independent deadline by the
      // same distance, instead of collapsing both dates onto Monday.
      const newDueYmd = delta.kind === 'next-monday' && task.scheduledAt && nextScheduledAt
        ? addDaysYmd(task.dueAt, diffDaysYmd(task.scheduledAt, nextScheduledAt))
        : shiftYmd(task.dueAt.slice(0, 10));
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
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return { state, purgedCount: 0 };
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs) || !parseYmd(nowIso)) return { state, purgedCount: 0 };
  const cutoffMs = nowMs - retentionDays * 86_400_000;

  const expired = new Set<string>();
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt === null || !parseYmd(task.deletedAt)) continue;
    if (Date.parse(task.deletedAt) <= cutoffMs) expired.add(task.id);
  }
  return { state: removeTrash(state, expired), purgedCount: expired.size };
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
  const result = insertForest(
    state, [template.root], target.parentId,
    (node, root) => ({
      title: node.title,
      note: node.note,
      iconColor: node.iconColor,
      status: root ? target.status : undefined,
      priority: node.priority,
      isList: node.isList,
      nonCompletable: node.nonCompletable,
      tagIds: node.tagIds,
      recurrence: cloneTemplateRecurrence(node.recurrence ?? null),
      reminderTime: node.reminderTime,
      reminderOffsets: node.reminderOffsets,
    }),
    nowIso, todayYmd, nextId, 20,
  );
  return { state: result.state, rootId: result.createdIds[0] ?? null, count: result.createdIds.length };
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
