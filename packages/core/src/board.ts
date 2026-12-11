import { PRIORITY_ORDER, resolveEffectivePriority } from './priority';
import { appendChildren, buildTreeIndex, makeTaskRow, sortUndoneSiblings } from './project';
import { listActiveTags } from './tags';
import { addDaysYmd, isDueOverdue, resolveDue } from './time';
import { isTaskClosed, moveTask, updateTask } from './tree';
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
): DueBucketId {
  if (due === null) return 'none';
  if (isDueOverdue(due, todayYmd, nowLocalIso)) return 'overdue';
  const ymd = due.value.slice(0, 10);
  if (ymd === todayYmd) return 'today';
  if (ymd <= addDaysYmd(todayYmd, 6)) return 'week';
  return 'later';
}

export interface ProjectBoardOptions {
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
  const index = buildTreeIndex(state.tasks);
  const keyPrefix = options.keyPrefix ?? `board:${options.dimension}:`;
  const matchesTask = options.matchesTask;
  const candidates = options.tasks !== undefined
    ? options.tasks.filter((t) => t.deletedAt === null && !isTaskClosed(t.status) && (!matchesTask || matchesTask(t)))
    : options.dimension === 'parent'
      ? []
      : Object.values(state.tasks).filter((t) => t.deletedAt === null && t.status === 'active' && (!matchesTask || matchesTask(t)));

  const toRows = (items: readonly Task[], colId: string, showBreadcrumb: boolean): ProjectedRow[] => {
    const colPrefix = `${keyPrefix}${colId}:`;
    const sorted = sortUndoneSiblings(items, options.sortField, state.tasks);
    const out: ProjectedRow[] = [];
    for (const item of sorted) {
      const children = index.childrenByParent.get(item.id) ?? [];
      const isExpanded = !matchesTask && options.expandedIds.has(`${colPrefix}${item.id}`);
      out.push(
        makeTaskRow(
          item,
          colPrefix,
          0,
          isExpanded && children.length > 0,
          false,
          showBreadcrumb,
          options.sortField,
          index,
          state.tasks,
          options.todayYmd,
          options.nowLocalIso,
          Boolean(matchesTask),
        ),
      );
      if (isExpanded && children.length > 0) {
        appendChildren(
          out,
          item.id,
          children,
          1,
          colPrefix,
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
    return out;
  };

  if (options.dimension === 'priority') {
    const columns: BoardColumn[] = PRIORITY_ORDER.map((prio) => {
      const matched = candidates.filter((t) => resolveEffectivePriority(t.id, state.tasks).value === prio);
      return {
        id: prio,
        title: PRIORITY_COLUMN_LABELS[prio],
        priority: prio,
        count: matched.length,
        rows: toRows(matched, prio, true),
        createDefaults: { status: 'active', priority: prio },
      };
    });
    return { dimension: 'priority', missingParent: false, columns };
  }

  if (options.dimension === 'tag') {
    const allTags = listActiveTags(state.tags);
    const filterSet =
      options.selectedTagIds && options.selectedTagIds.length > 0 ? new Set(options.selectedTagIds) : null;
    const shownTags = filterSet ? allTags.filter((t) => filterSet.has(t.id)) : allTags;

    const columns: BoardColumn[] = shownTags.map((tag) => {
      const matched = candidates.filter((t) => t.tagIds.includes(tag.id));
      return {
        id: tag.id,
        title: tag.name,
        accent: tag.color,
        count: matched.length,
        rows: toRows(matched, tag.id, true),
        createDefaults: { status: 'active', tagIds: [tag.id] },
      };
    });

    const untagged = candidates.filter((t) => t.tagIds.length === 0);
    columns.push({
      id: UNTAGGED_COLUMN_ID,
      title: '未分类',
      count: untagged.length,
      rows: toRows(untagged, UNTAGGED_COLUMN_ID, true),
      createDefaults: { status: 'active' },
    });
    return { dimension: 'tag', missingParent: false, columns };
  }

  if (options.dimension === 'due-bucket') {
    const columns: BoardColumn[] = DUE_BUCKET_ORDER.map(({ id, title }) => {
      const matched = candidates.filter(
        (t) => classifyDueBucket(resolveDue(t), options.todayYmd, options.nowLocalIso) === id,
      );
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
        rows: toRows(matched, id, true),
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
      parentId === null ? t.status === 'active' : !isTaskClosed(t.status),
    ),
    'manual',
    state.tasks,
  );
  const candidateSet = options.tasks !== undefined ? new Set(candidates.map((t) => t.id)) : null;
  function collectBoardMatches(parent: string, matches: (task: Task) => boolean, out: Task[]): void {
    for (const child of index.childrenByParent.get(parent) ?? []) {
      if (candidateSet ? candidateSet.has(child.id) : !isTaskClosed(child.status) && matches(child)) {
        out.push(child);
      }
      collectBoardMatches(child.id, matches, out);
    }
  }
  const columns: BoardColumn[] = columnParents.map((colParent) => {
    const children: Task[] = matchesTask ? [] : (index.childrenByParent.get(colParent.id) ?? []).filter(
      (c) => !isTaskClosed(c.status) && (candidateSet === null || candidateSet.has(c.id)),
    );
    if (matchesTask) collectBoardMatches(colParent.id, matchesTask, children);
    return {
      id: colParent.id,
      title: colParent.title,
      count: children.length,
      rows: toRows(children, colParent.id, Boolean(matchesTask)),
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
  if (drop.sourceColumnId === drop.targetColumnId) return { ok: false, reason: 'NO_OP' };

  if (drop.dimension === 'priority') {
    const targetPrio = drop.targetColumnId as EffectivePriority;
    // Dropping into 'none' writes explicit 'none' to block ancestor inheritance.
    const next = updateTask(state, task.id, { priority: targetPrio }, now, todayYmd);
    return { ok: true, state: next, label: `优先级已改为「${PRIORITY_COLUMN_LABELS[targetPrio]}」` };
  }

  if (drop.dimension === 'tag') {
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
    const next = updateTask(state, task.id, { tagIds: nextTags }, now, todayYmd);
    const colLabel =
      drop.targetColumnId === UNTAGGED_COLUMN_ID
        ? '未分类'
        : `#${state.tags[drop.targetColumnId]?.name ?? ''}`;
    return { ok: true, state: next, label: `已移至 ${colLabel}` };
  }

  if (drop.dimension === 'due-bucket') {
    const bucket = drop.targetColumnId as DueBucketId;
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
    if (!drop.explicitDateYmd) {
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
      { dueAt: drop.explicitDateYmd, dueHasTime: false, clearDue: false },
      now,
      todayYmd,
    );
    return { ok: true, state: next, label: `截止日期已改为 ${drop.explicitDateYmd}` };
  }

  const moved = moveTask(state, task.id, drop.targetColumnId, {}, now);
  if (!moved.ok) {
    return moved.reason === 'CYCLE' ? { ok: false, reason: 'CYCLE' } : { ok: false, reason: 'NOT_FOUND' };
  }
  const targetTitle = state.tasks[drop.targetColumnId]?.title ?? '';
  return { ok: true, state: moved.state, label: `已移入「${targetTitle}」` };
}
