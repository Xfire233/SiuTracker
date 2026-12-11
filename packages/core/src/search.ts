import { resolveEffectivePriority } from './priority';
import { appendChildren, buildTreeIndex, makeTaskRow, sortUndoneSiblings } from './project';
import { addDaysYmd, isDueOverdue, resolveDue } from './time';
import { isDescendant, isTaskClosed } from './tree';
import { resolveSectionSource } from './viewConfig';
import type {
  AppState,
  CreateTaskInput,
  ProjectedRow,
  SectionSource,
  SortField,
  Task,
  TaskFilterSpec,
} from './types';

export function matchesTaskFilter(
  task: Task,
  filter: TaskFilterSpec,
  state: AppState,
  todayYmd: string,
  nowLocalIso: string,
): boolean {
  if (task.deletedAt !== null) return false;

  if (filter.statuses && filter.statuses.length > 0 && !filter.statuses.includes(task.status)) {
    return false;
  }

  if (filter.focusedOnly && !task.isFocused) return false;
  if (filter.pinnedOnly && !task.isPinned) return false;

  if (filter.priorities && filter.priorities.length > 0) {
    const eff = resolveEffectivePriority(task.id, state.tasks).value;
    if (!filter.priorities.includes(eff)) return false;
  }

  if (filter.tagIds && filter.tagIds.length > 0) {
    const matchAll = filter.tagMatch === 'all';
    const matched = matchAll
      ? filter.tagIds.every((id) => task.tagIds.includes(id))
      : filter.tagIds.some((id) => task.tagIds.includes(id));
    if (!matched) return false;
  }

  const due = resolveDue(task);
  if (filter.dueState && filter.dueState !== 'any') {
    if (filter.dueState === 'has-due' && due === null) return false;
    if (filter.dueState === 'no-due' && due !== null) return false;
    if (filter.dueState === 'overdue' && (isTaskClosed(task.status) || !isDueOverdue(due, todayYmd, nowLocalIso))) {
      return false;
    }
    if (filter.dueState === 'today' && (due === null || due.value.slice(0, 10) !== todayYmd)) {
      return false;
    }
    if (filter.dueState === 'week') {
      const endOfRange = addDaysYmd(todayYmd, 6);
      const ymd = due?.value.slice(0, 10);
      if (!ymd || ymd < todayYmd || ymd > endOfRange) return false;
    }
    if (filter.dueState === 'due-soon') {
      if (due === null) return false;
      const endOfRange = addDaysYmd(todayYmd, 6);
      if (!isDueOverdue(due, todayYmd, nowLocalIso) && due.value.slice(0, 10) > endOfRange) return false;
    }
    if (filter.dueState === 'later-or-none' && due !== null) {
      const endOfRange = addDaysYmd(todayYmd, 6);
      if (isDueOverdue(due, todayYmd, nowLocalIso) || due.value.slice(0, 10) <= endOfRange) return false;
    }
  }

  if (filter.leavesOnly) {
    if (task.nonCompletable === true) return false;
    for (const candidate of Object.values(state.tasks)) {
      if (candidate.deletedAt === null && candidate.parentId === task.id) return false;
    }
  }

  if (filter.dateState && filter.dateState !== 'any') {
    const hasAnyDate = task.scheduledAt !== null || due !== null;
    if (filter.dateState === 'has-date' && !hasAnyDate) return false;
    if (filter.dateState === 'no-date' && hasAnyDate) return false;
  }

  const rawQuery = filter.query?.trim().toLocaleLowerCase();
  if (rawQuery) {
    const inTitle = task.title.toLocaleLowerCase().includes(rawQuery);
    const inNote = task.note.toLocaleLowerCase().includes(rawQuery);
    const inTags = task.tagIds.some((id) => {
      const tag = state.tags[id];
      return Boolean(tag && tag.deletedAt === null && tag.name.toLocaleLowerCase().includes(rawQuery));
    });
    if (!inTitle && !inNote && !inTags) return false;
  }

  return true;
}

export function collectSourceTasks(
  state: AppState,
  source: SectionSource,
  includeDone: boolean,
): { missing: boolean; tasks: Task[] } {
  const resolved = resolveSectionSource(source, state);
  if (resolved.status === 'deleted') {
    // Soft-delete protection: never fall back to full database.
    return { missing: true, tasks: [] };
  }

  const all = Object.values(state.tasks).filter((t) => t.deletedAt === null);
  const keepDone = (t: Task) => includeDone || !isTaskClosed(t.status);

  switch (source.kind) {
    case 'all-active':
      return { missing: false, tasks: all.filter((t) => t.status !== 'inbox' && keepDone(t)) };
    case 'focus':
      return {
        missing: false,
        tasks: all.filter((t) => t.isFocused && !isTaskClosed(t.status)),
      };
    case 'inbox':
      return {
        missing: false,
        tasks: all.filter((t) => t.parentId === null && t.status === 'inbox'),
      };
    case 'tag':
      return {
        missing: false,
        tasks: all.filter((t) => t.status !== 'inbox' && t.tagIds.includes(source.tagId) && keepDone(t)),
      };
    case 'parent':
      return {
        missing: false,
        tasks: all.filter((t) => isDescendant(state.tasks, source.parentId, t.id) && keepDone(t)),
      };
  }
}

export interface ProjectFilteredOptions {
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

export function projectFilteredTasks(
  state: AppState,
  options: ProjectFilteredOptions,
): { missingSource: boolean; rows: ProjectedRow[]; totalMatched: number } {
  const hasExplicitStatus = Boolean(options.filter.statuses && options.filter.statuses.length > 0);
  let baseTasks: Task[];
  if (options.source) {
    const collected = collectSourceTasks(state, options.source, options.showCompleted || hasExplicitStatus);
    if (collected.missing) {
      return { missingSource: true, rows: [], totalMatched: 0 };
    }
    baseTasks = collected.tasks;
  } else {
    baseTasks = Object.values(state.tasks).filter(
      (t) => t.deletedAt === null && (options.showCompleted || hasExplicitStatus || !isTaskClosed(t.status)),
    );
  }

  const matched = baseTasks.filter((t) =>
    (!options.matchesTask || options.matchesTask(t)) &&
    matchesTaskFilter(t, options.filter, state, options.todayYmd, options.nowLocalIso),
  );
  const index = buildTreeIndex(state.tasks);

  const undone = sortUndoneSiblings(
    matched.filter((t) => !isTaskClosed(t.status)),
    options.sortField,
    state.tasks,
  );
  const done = matched
    .filter((t) => isTaskClosed(t.status))
    .sort((a, b) => (b.completedAt ?? b.abandonedAt ?? '').localeCompare(a.completedAt ?? a.abandonedAt ?? '') || a.id.localeCompare(b.id));

  const ordered = [...undone, ...done];
  const rows: ProjectedRow[] = [];
  for (const item of ordered) {
    const children = index.childrenByParent.get(item.id) ?? [];
    const expandKey = `${options.keyPrefix}${item.id}`;
    const isExpanded = !options.matchesTask && options.expandedIds.has(expandKey);
    rows.push(
      makeTaskRow(
        item,
        options.keyPrefix,
        0,
        isExpanded && children.length > 0,
        false,
        options.source?.kind !== 'parent' || item.parentId !== options.source.parentId,
        options.sortField,
        index,
        state.tasks,
        options.todayYmd,
        options.nowLocalIso,
        Boolean(options.matchesTask),
      ),
    );
    if (isExpanded && children.length > 0) {
      appendChildren(
        rows,
        item.id,
        children,
        1,
        options.keyPrefix,
        options.expandedIds,
        options.expandedDoneGroupKeys,
        options.showCompleted,
        state,
        index,
        options.todayYmd,
        options.nowLocalIso,
      );
    }
  }

  return { missingSource: false, rows, totalMatched: matched.length };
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
