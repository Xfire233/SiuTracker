import { PRIORITY_ORDER, resolveEffectivePriority } from './priority';
import {
  appendChildren, buildTreeIndex, collectDescendants, groupTasksByTag, projectMappedRows, sortUndoneSiblings,
  type TreeIndex,
} from './project';
import { sortFilteredTasks } from './search';
import { listActiveTags } from './tags';
import { addDaysYmd, isDueOverdue, parseYmd, resolveDue } from './time';
import { getEffectiveSort, isTaskClosed, moveTask, updateTask } from './tree';
import type {
  AppState,
  BoardColumn,
  BoardDimension,
  BoardDropResult,
  BoardProjection,
  EffectivePriority,
  DueBucketId,
  ProjectedRow,
  ResolvedDue,
  SortField,
  Task,
} from './types';

export const UNTAGGED_COLUMN_ID = '__untagged__';

const PRIORITY_COLUMN_LABELS: Record<EffectivePriority, string> = {
  urgent: '紧急',
  high: '高',
  medium: '中',
  low: '低',
  none: '无优先级',
};

const DUE_BUCKET_ORDER: readonly { id: DueBucketId; title: string }[] = [
  { id: 'overdue', title: '已逾期' },
  { id: 'today', title: '今天' },
  { id: 'week', title: '未来 7 天' },
  { id: 'later', title: '以后' },
  { id: 'none', title: '无截止' },
];

export function classifyDueBucket(
  due: ResolvedDue | null,
  todayYmd: string,
  nowLocalIso: string,
  endOfWeek?: string,
): DueBucketId {
  if (due === null) return 'none';
  if (isDueOverdue(due, todayYmd, nowLocalIso)) return 'overdue';
  const ymd = due.value.slice(0, 10);
  if (ymd === todayYmd) return 'today';
  if (ymd <= (endOfWeek ?? addDaysYmd(todayYmd, 6))) return 'week';
  return 'later';
}

export interface ProjectBoardOptions {
  index?: TreeIndex;
  dimension: BoardDimension;
  /** Optional narrowed candidate list (e.g. from a Custom Page section). Defaults to undone active tasks. */
  tasks?: readonly Task[];
  selectedTagIds?: readonly string[];
  parentId?: string | null;
  sortField: SortField;
  expandedIds: ReadonlySet<string>;
  expandedDoneGroupKeys: ReadonlySet<string>;
  showCompleted: boolean;
  todayYmd: string;
  nowLocalIso: string;
  keyPrefix?: string;
  /** Match cards within the board scope, without expanding unrelated descendants. */
  matchesTask?: (task: Task) => boolean;
}

export function projectBoardColumns(state: AppState, options: ProjectBoardOptions): BoardProjection {
  const index = options.index ?? buildTreeIndex(state.tasks);
  const keyPrefix = options.keyPrefix ?? `board:${options.dimension}:`;
  const matchesTask = options.matchesTask;
  const narrowed = options.tasks !== undefined;
  const flat = narrowed || Boolean(matchesTask);
  const candidates: Task[] = [];
  if (options.tasks) {
    const seen = new Set<string>();
    for (const item of options.tasks) {
      const task = state.tasks[item.id];
      if (!task || task.deletedAt !== null || seen.has(task.id)) continue;
      seen.add(task.id);
      if (!options.showCompleted && isTaskClosed(task.status)) continue;
      if (!matchesTask || matchesTask(task)) candidates.push(task);
    }
  } else if (options.dimension !== 'parent') {
    for (const task of index.liveTasks) {
      if (task.status === 'active' && (!matchesTask || matchesTask(task))) candidates.push(task);
    }
  }

  function toRows(items: readonly Task[], colId: string): ProjectedRow[] {
    if (!items.length) return [];
    const sortField = options.dimension === 'parent'
      ? getEffectiveSort(colId, state.tasks, options.sortField) : options.sortField;
    const sorted = narrowed && options.showCompleted
      ? sortFilteredTasks(state, index, items, sortField)
      : sortUndoneSiblings(items, sortField, state.tasks, index);
    return projectMappedRows(state, index, sorted, {
      ...options, sortField, keyPrefix: `${keyPrefix}${colId}:`, flat,
      rootId: options.dimension === 'parent' ? colId : undefined,
    });
  }

  const byColumn = new Map<string, Task[]>();
  if (options.dimension === 'priority' || options.dimension === 'due-bucket') {
    const weekEnd = options.dimension === 'due-bucket' ? addDaysYmd(options.todayYmd, 6) : undefined;
    for (const task of candidates) {
      const id = options.dimension === 'priority'
        ? resolveEffectivePriority(task.id, state.tasks, index.priorityMemo).value
        : classifyDueBucket(resolveDue(task), options.todayYmd, options.nowLocalIso, weekEnd);
      const list = byColumn.get(id);
      if (list) list.push(task);
      else byColumn.set(id, [task]);
    }
  }

  if (options.dimension === 'priority') {
    const columns: BoardColumn[] = PRIORITY_ORDER.map((prio) => {
      const matched = byColumn.get(prio) ?? [];
      return {
        id: prio,
        title: PRIORITY_COLUMN_LABELS[prio],
        priority: prio,
        count: matched.length,
        rows: toRows(matched, prio),
        createDefaults: { status: 'active', priority: prio },
      };
    });
    return { dimension: 'priority', missingParent: false, columns };
  }

  if (options.dimension === 'tag') {
    const allTags = listActiveTags(state.tags);
    const byTag = groupTasksByTag(candidates);
    const filterSet =
      options.selectedTagIds && options.selectedTagIds.length > 0 ? new Set(options.selectedTagIds) : null;
    const shownTags = filterSet ? allTags.filter((t) => filterSet.has(t.id)) : allTags;

    const columns: BoardColumn[] = shownTags.map((tag) => {
      const matched = byTag.get(tag.id) ?? [];
      return {
        id: tag.id,
        title: tag.name,
        accent: tag.color,
        count: matched.length,
        rows: toRows(matched, tag.id),
        createDefaults: { status: 'active', tagIds: [tag.id] },
      };
    });

    const untagged = byTag.get(null) ?? [];
    columns.push({
      id: UNTAGGED_COLUMN_ID,
      title: '未分类',
      count: untagged.length,
      rows: toRows(untagged, UNTAGGED_COLUMN_ID),
      createDefaults: { status: 'active' },
    });
    return { dimension: 'tag', missingParent: false, columns };
  }

  if (options.dimension === 'due-bucket') {
    const columns: BoardColumn[] = DUE_BUCKET_ORDER.map(({ id, title }) => {
      const matched = byColumn.get(id) ?? [];
      const createDefaults =
        id === 'overdue'
          ? { status: 'active' as const, dueAt: addDaysYmd(options.todayYmd, -1), dueHasTime: false }
          : id === 'today'
            ? { status: 'active' as const, dueAt: options.todayYmd, dueHasTime: false }
            : id === 'week'
              ? { status: 'active' as const, dueAt: addDaysYmd(options.todayYmd, 1), dueHasTime: false }
              : id === 'later'
                ? { status: 'active' as const, dueAt: addDaysYmd(options.todayYmd, 7), dueHasTime: false }
                : { status: 'active' as const };
      return {
        id,
        title,
        bucket: id,
        count: matched.length,
        rows: toRows(matched, id),
        createDefaults,
      };
    });
    return { dimension: 'due-bucket', missingParent: false, columns };
  }

  // dimension === 'parent': direct non-deleted children of boardParentId form the columns.
  const parentId = options.parentId ?? null;
  if (parentId !== null) {
    const parent = state.tasks[parentId];
    if (!parent || parent.deletedAt !== null) {
      return { dimension: 'parent', missingParent: true, columns: [] };
    }
  }
  const columnParents = sortUndoneSiblings(
    (index.childrenByParent.get(parentId) ?? []).filter((t) =>
      (parentId !== null || t.status !== 'inbox') &&
      (!isTaskClosed(t.status) || index.undoneDescendantMemo.has(t.id)),
    ),
    getEffectiveSort(parentId, state.tasks, 'manual'),
    state.tasks,
    index,
  );
  const candidateSet = narrowed ? new Set(candidates.map((t) => t.id)) : null;
  const columns: BoardColumn[] = columnParents.map((colParent) => {
    if (flat) {
      const matches = collectDescendants(index, colParent.id, (task) => candidateSet
        ? candidateSet.has(task.id) : !isTaskClosed(task.status) && matchesTask!(task));
      return {
        id: colParent.id, title: colParent.title, count: matches.length,
        rows: toRows(matches, colParent.id), createDefaults: { parentId: colParent.id },
      };
    }
    const children = index.childrenByParent.get(colParent.id) ?? [];
    const rows: ProjectedRow[] = [];
    let count = 0;
    for (const child of children) if (!isTaskClosed(child.status)) count++;
    appendChildren(rows, colParent.id, children, 0, `${keyPrefix}${colParent.id}:`, options.expandedIds,
      options.expandedDoneGroupKeys, options.showCompleted, state, index, options.todayYmd, options.nowLocalIso,
      undefined, options.sortField);
    return {
      id: colParent.id,
      title: colParent.title,
      count,
      rows,
      createDefaults: { parentId: colParent.id },
    };
  });
  return { dimension: 'parent', missingParent: false, columns };
}

export interface BoardDropInput {
  dimension: BoardDimension;
  taskId: string;
  sourceColumnId: string;
  targetColumnId: string;
  explicitDateYmd?: string;
}

export function applyBoardDrop(
  state: AppState,
  drop: BoardDropInput,
  now: string,
  todayYmd: string,
): BoardDropResult {
  const task = state.tasks[drop.taskId];
  if (!task || task.deletedAt !== null) return { ok: false, reason: 'NOT_FOUND' };
  if (isTaskClosed(task.status)) return { ok: false, reason: 'NO_OP' };
  if (drop.sourceColumnId === drop.targetColumnId) return { ok: false, reason: 'NO_OP' };

  if (drop.dimension === 'priority') {
    const targetPrio = drop.targetColumnId as EffectivePriority;
    if (!PRIORITY_ORDER.includes(targetPrio)) return { ok: false, reason: 'NOT_FOUND' };
    // Dropping into 'none' writes explicit 'none' to block ancestor inheritance.
    const next = updateTask(state, task.id, { priority: targetPrio }, now, todayYmd);
    return { ok: true, state: next, label: `优先级已改为「${PRIORITY_COLUMN_LABELS[targetPrio]}」` };
  }

  if (drop.dimension === 'tag') {
    if (drop.targetColumnId !== UNTAGGED_COLUMN_ID && state.tags[drop.targetColumnId]?.deletedAt !== null) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    const withoutSource =
      drop.sourceColumnId === UNTAGGED_COLUMN_ID
        ? [...task.tagIds]
        : task.tagIds.filter((id) => id !== drop.sourceColumnId);
    const nextTags =
      drop.targetColumnId === UNTAGGED_COLUMN_ID
        ? withoutSource
        : withoutSource.includes(drop.targetColumnId)
          ? withoutSource
          : [...withoutSource, drop.targetColumnId];
    if (nextTags.length === task.tagIds.length && nextTags.every((id, i) => id === task.tagIds[i])) {
      return { ok: false, reason: 'NO_OP' };
    }
    const next = updateTask(state, task.id, { tagIds: nextTags }, now, todayYmd);
    if (drop.targetColumnId === UNTAGGED_COLUMN_ID && nextTags.length > 0) {
      return { ok: true, state: next, label: '已移除来源标签，保留其他标签' };
    }
    const colLabel =
      drop.targetColumnId === UNTAGGED_COLUMN_ID
        ? '未分类'
        : `#${state.tags[drop.targetColumnId]?.name ?? ''}`;
    return { ok: true, state: next, label: `已移至 ${colLabel}` };
  }

  if (drop.dimension === 'due-bucket') {
    const bucket = drop.targetColumnId as DueBucketId;
    if (!DUE_BUCKET_ORDER.some((entry) => entry.id === bucket)) return { ok: false, reason: 'NOT_FOUND' };
    if (bucket === 'none') {
      // Silence schedule-to-due fallback without touching scheduledAt.
      const next = updateTask(state, task.id, { clearDue: true }, now, todayYmd);
      return { ok: true, state: next, label: '已清除截止日期' };
    }
    if (bucket === 'today') {
      const next = updateTask(
        state,
        task.id,
        { dueAt: todayYmd, dueHasTime: false, clearDue: false },
        now,
        todayYmd,
      );
      return { ok: true, state: next, label: '截止日期已设为今天' };
    }
    const date = drop.explicitDateYmd;
    if (!date || date.length !== 10 || !parseYmd(date) ||
        classifyDueBucket({ value: date, hasTime: false, fromSchedule: false }, todayYmd, todayYmd) !== bucket) {
      const suggestedYmd =
        bucket === 'overdue'
          ? addDaysYmd(todayYmd, -1)
          : bucket === 'week'
            ? addDaysYmd(todayYmd, 1)
            : addDaysYmd(todayYmd, 7);
      return { ok: false, reason: 'NEEDS_DATE_PICK', suggestedYmd, bucket };
    }
    const next = updateTask(
      state,
      task.id,
      { dueAt: date, dueHasTime: false, clearDue: false },
      now,
      todayYmd,
    );
    return { ok: true, state: next, label: `截止日期已改为 ${date}` };
  }

  const moved = moveTask(state, task.id, drop.targetColumnId, {}, now);
  if (!moved.ok) {
    return moved.reason === 'CYCLE' ? { ok: false, reason: 'CYCLE' } : { ok: false, reason: 'NOT_FOUND' };
  }
  const targetTitle = state.tasks[drop.targetColumnId]?.title ?? '';
  return { ok: true, state: moved.state, label: `已移入「${targetTitle}」` };
}
