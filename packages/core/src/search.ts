import { resolveEffectivePriority } from './priority';
import {
  buildTreeIndex, collectDescendants, makePlainTaskRow, orderPlainLeaves, projectMappedRows,
  sortDoneSiblings, sortUndoneSiblings, type TreeIndex,
} from './project';
import { addDaysYmd, isDueOverdue, resolveDue } from './time';
import { isTaskClosed } from './tree';
import type {
  AppState,
  CreateTaskInput,
  ProjectedRow,
  ProjectedTaskRow,
  SectionSource,
  SortField,
  Task,
  TaskFilterSpec,
} from './types';

export function hasTaskFilter(filter: TaskFilterSpec): boolean {
  return Boolean(filter.query?.trim() || filter.statuses?.length || filter.priorities?.length ||
    filter.tagIds?.length || filter.focusedOnly || filter.pinnedOnly || filter.leavesOnly ||
    (filter.dueState && filter.dueState !== 'any') || (filter.dateState && filter.dateState !== 'any'));
}

/** Prepare constants once per filter, not once per candidate. */
export function createTaskMatcher(
  filter: TaskFilterSpec,
  state: AppState,
  todayYmd: string,
  nowLocalIso: string,
  index = buildTreeIndex(state.tasks),
): (task: Task) => boolean {
  const query = filter.query?.trim().toLocaleLowerCase() ?? '';
  const end = filter.dueState === 'week' || filter.dueState === 'due-soon' || filter.dueState === 'later-or-none'
    ? addDaysYmd(todayYmd, 6) : undefined;
  return (task) => matchesTaskFilter(task, filter, state, todayYmd, nowLocalIso, index, query, end);
}

export function matchesTaskFilter(
  task: Task,
  filter: TaskFilterSpec,
  state: AppState,
  todayYmd: string,
  nowLocalIso: string,
  index?: TreeIndex,
  rawQuery = filter.query?.trim().toLocaleLowerCase(),
  endOfRange?: string,
): boolean {
  if (task.deletedAt !== null) return false;

  if (filter.statuses && filter.statuses.length > 0 && !filter.statuses.includes(task.status)) {
    return false;
  }

  if (filter.focusedOnly && !task.isFocused) return false;
  if (filter.pinnedOnly && !task.isPinned) return false;

  if (filter.leavesOnly) {
    if (task.nonCompletable) return false;
    if (index) {
      if (index.childrenByParent.has(task.id)) return false;
    } else {
      for (const id in state.tasks) {
        const child = state.tasks[id]!;
        if (child.parentId === task.id && child.deletedAt === null) return false;
      }
    }
  }

  if (filter.priorities && filter.priorities.length > 0) {
    const eff = resolveEffectivePriority(task.id, state.tasks, index?.priorityMemo).value;
    if (!filter.priorities.includes(eff)) return false;
  }

  if (filter.tagIds && filter.tagIds.length > 0) {
    const matchAll = filter.tagMatch === 'all';
    const matched = matchAll
      ? filter.tagIds.every((id) => task.tagIds.includes(id))
      : filter.tagIds.some((id) => task.tagIds.includes(id));
    if (!matched) return false;
  }

  if (filter.dueState && filter.dueState !== 'any') {
    const due = resolveDue(task);
    if (filter.dueState === 'has-due' && due === null) return false;
    if (filter.dueState === 'no-due' && due !== null) return false;
    if (filter.dueState === 'overdue' && (isTaskClosed(task.status) || !isDueOverdue(due, todayYmd, nowLocalIso))) {
      return false;
    }
    if (filter.dueState === 'today' && (due === null || due.value.slice(0, 10) !== todayYmd)) {
      return false;
    }
    if (filter.dueState === 'week' || filter.dueState === 'due-soon' || filter.dueState === 'later-or-none') {
      const ymd = due?.value.slice(0, 10);
      const inRange = ymd !== undefined && ymd <= (endOfRange ?? addDaysYmd(todayYmd, 6));
      if (filter.dueState === 'later-or-none' ? inRange : !inRange) return false;
      if (filter.dueState === 'week' && ymd! < todayYmd) return false;
    }
  }

  if (filter.dateState && filter.dateState !== 'any') {
    const hasAnyDate = task.scheduledAt !== null || task.dueAt !== null;
    if (filter.dateState === 'has-date' && !hasAnyDate) return false;
    if (filter.dateState === 'no-date' && hasAnyDate) return false;
  }

  if (rawQuery && !task.title.toLocaleLowerCase().includes(rawQuery) && !task.note.toLocaleLowerCase().includes(rawQuery)) {
    return task.tagIds.some((id) => {
      const tag = state.tags[id];
      return tag?.deletedAt === null && tag.name.toLocaleLowerCase().includes(rawQuery);
    });
  }

  return true;
}

function missingSource(state: AppState, source?: SectionSource): boolean {
  return (source?.kind === 'parent' && state.tasks[source.parentId]?.deletedAt !== null) ||
    (source?.kind === 'tag' && state.tags[source.tagId]?.deletedAt !== null);
}

// Parent scopes are bounded by the traversal itself. Closed tasks inherit
// their inbox membership from the root rather than their own status.
function matchesSource(task: Task, source: SectionSource | undefined, includeDone: boolean, index: TreeIndex): boolean {
  const closed = isTaskClosed(task.status);
  if (!includeDone && closed) return false;
  if (!source || source.kind === 'parent') return true;
  if (source.kind === 'focus') return task.isFocused && !closed;
  if (source.kind === 'inbox') return index.inboxIds.has(task.id);
  if (task.status === 'inbox' || (closed && index.inboxIds.has(task.id))) return false;
  return source.kind !== 'tag' || task.tagIds.includes(source.tagId);
}

export function collectSourceTasks(
  state: AppState,
  source: SectionSource,
  includeDone: boolean,
  index = buildTreeIndex(state.tasks),
  matches?: (task: Task) => boolean,
): { missing: boolean; tasks: Task[] } {
  if (missingSource(state, source)) {
    // Soft-delete protection: never fall back to full database.
    return { missing: true, tasks: [] };
  }

  if (source.kind === 'parent') {
    // The bound parent is the scope, not a result. Traverse through closed
    // and unmatched containers, never across a deleted edge.
    const tasks = collectDescendants(index, source.parentId, (task) =>
      (includeDone || !isTaskClosed(task.status)) && (!matches || matches(task)));
    return { missing: false, tasks };
  }
  const tasks: Task[] = [];
  for (const task of index.liveTasks) {
    if (source.kind === 'inbox' && !matches && task.parentId !== null) continue;
    if (matchesSource(task, source, includeDone, index) && (!matches || matches(task))) tasks.push(task);
  }
  return { missing: false, tasks };
}

export interface ProjectFilteredOptions {
  index?: TreeIndex;
  source?: SectionSource;
  filter: TaskFilterSpec;
  sortField: SortField;
  expandedIds: ReadonlySet<string>;
  expandedDoneGroupKeys: ReadonlySet<string>;
  showCompleted: boolean;
  todayYmd: string;
  nowLocalIso: string;
  keyPrefix: string;
  /** Intersect with the source and section filter, returning only explicit matches. */
  matchesTask?: (task: Task) => boolean;
}

export function collectFilteredTasks(
  state: AppState,
  options: Pick<ProjectFilteredOptions, 'source' | 'filter' | 'showCompleted' | 'todayYmd' | 'nowLocalIso' | 'matchesTask' | 'index'>,
): { missing: boolean; tasks: Task[] } {
  const index = options.index ?? buildTreeIndex(state.tasks);
  const includeDone = options.showCompleted || Boolean(options.filter.statuses?.length);
  const section = hasTaskFilter(options.filter)
    ? createTaskMatcher(options.filter, state, options.todayYmd, options.nowLocalIso, index) : undefined;
  const display = options.matchesTask;
  const matches = section && display ? (task: Task) => section(task) && display(task) : section ?? display;
  if (options.source) return collectSourceTasks(state, options.source, includeDone, index, matches);
  return {
    missing: false,
    tasks: index.liveTasks.filter((t) => (includeDone || !isTaskClosed(t.status)) && (!matches || matches(t))),
  };
}

export function sortFilteredTasks(state: AppState, index: TreeIndex, tasks: readonly Task[], sortField: SortField): Task[] {
  const open: Task[] = [];
  const closed: Task[] = [];
  for (const task of tasks) (isTaskClosed(task.status) ? closed : open).push(task);
  const sorted = sortUndoneSiblings(open, sortField, state.tasks, index);
  return closed.length ? sorted.concat(sortDoneSiblings(closed)) : sorted;
}

export function projectFilteredTasks(
  state: AppState,
  options: ProjectFilteredOptions,
): { missingSource: boolean; rows: ProjectedRow[]; totalMatched: number } {
  const index = options.index ?? buildTreeIndex(state.tasks);
  const { missing, tasks } = collectFilteredTasks(state, { ...options, index });
  if (missing) return { missingSource: true, rows: [], totalMatched: 0 };
  const ordered = sortFilteredTasks(state, index, tasks, options.sortField);
  const rows = projectMappedRows(state, index, ordered, {
    ...options,
    rootId: options.source?.kind === 'parent' ? options.source.parentId : undefined,
    flat: Boolean(options.matchesTask) || hasTaskFilter(options.filter) ||
      options.source?.kind === 'tag' || options.source?.kind === 'focus',
  });
  return { missingSource: false, rows, totalMatched: tasks.length };
}

export function projectPlainRows(
  state: AppState,
  options: Omit<ProjectFilteredOptions, 'expandedIds' | 'expandedDoneGroupKeys' | 'index'> & { index: TreeIndex },
): { missingSource: boolean; rows: ProjectedTaskRow[]; totalMatched: number } {
  const { index, source, filter, sortField, keyPrefix, todayYmd, nowLocalIso } = options;
  if (missingSource(state, source)) return { missingSource: true, rows: [], totalMatched: 0 };
  const includeDone = options.showCompleted || Boolean(filter.statuses?.length);
  const matches = hasTaskFilter(filter) ? createTaskMatcher(filter, state, todayYmd, nowLocalIso, index) : undefined;
  // Visit leaves in scope once; don't materialize all matches and walk the same tree again.
  const ordered = orderPlainLeaves(state, index, sortField, (task) =>
    matchesSource(task, source, includeDone, index) && (!matches || matches(task)) &&
    (!options.matchesTask || options.matchesTask(task)), source?.kind === 'parent' ? source.parentId : null);
  const rows = ordered.map((task) => makePlainTaskRow(state, index, task, keyPrefix, sortField, todayYmd, nowLocalIso));
  return { missingSource: false, rows, totalMatched: rows.length };
}

/** Derives unambiguous creation defaults when adding a task inside a filtered Custom Page section. */
export function deriveContextFromFilter(
  source: SectionSource,
  filter: TaskFilterSpec,
  todayYmd: string,
): Omit<CreateTaskInput, 'title'> {
  const out: Omit<CreateTaskInput, 'title'> = {};
  const tags = new Set<string>();

  if (source.kind === 'parent') {
    out.parentId = source.parentId;
  } else if (source.kind === 'inbox') {
    out.status = 'inbox';
  } else {
    out.status = 'active';
    if (source.kind === 'focus') out.isFocused = true;
    if (source.kind === 'tag') tags.add(source.tagId);
  }

  if (filter.focusedOnly) out.isFocused = true;
  if (filter.pinnedOnly) out.isPinned = true;
  if (filter.priorities && filter.priorities.length === 1) {
    out.priority = filter.priorities[0];
  }
  if (filter.tagIds && filter.tagIds.length === 1) {
    tags.add(filter.tagIds[0]!);
  } else if (filter.tagIds && filter.tagIds.length > 1 && filter.tagMatch === 'all') {
    for (const id of filter.tagIds) tags.add(id);
  }
  if (filter.dueState === 'today' || filter.dueState === 'due-soon') {
    out.dueAt = todayYmd;
    out.dueHasTime = false;
  }
  if (tags.size > 0) out.tagIds = [...tags];
  return out;
}
