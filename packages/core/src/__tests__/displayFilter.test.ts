import { describe, expect, it } from 'vitest';
import {
  applyBoardDrop,
  buildTreeIndex,
  collectSourceTasks,
  createEmptyState,
  createTag,
  createTask,
  createTaskMatcher,
  matchesTaskFilter,
  projectBoardColumns,
  projectCalendar,
  projectFilteredTasks,
  projectFocusRows,
  projectTagGroups,
  projectTrashItems,
  projectTreeRows,
  rescheduleCalendarEntry,
  resolveEffectivePriority,
  type CreateTaskInput,
  type ProjectedRow,
  type Task,
  type TaskFilterSpec,
} from '../index';

const NOW = '2026-12-10T09:00:00.000Z';
const CLOCK = { todayYmd: '2026-12-10', nowLocalIso: '2026-12-10T09:00:00' };

function makeFixture() {
  let state = createEmptyState();
  let seq = 0;
  const id = () => `display_${++seq}`;
  function tag(name: string): string {
    const created = createTag(state, name, null, NOW, id);
    state = created.state;
    return created.tag!.id;
  }
  function task(input: CreateTaskInput): string {
    const created = createTask(state, { status: 'active', ...input }, NOW, CLOCK.todayYmd, id);
    state = created.state;
    return created.task!.id;
  }
  const work = tag('工作');
  const action = tag('待处理');
  const tagIds = [work, action];
  const dueAt = CLOCK.todayYmd;
  const root = task({ title: '工作清单', isList: true, priority: 'high' });
  const nested = task({ title: '折叠的子清单', parentId: root, isList: true });
  const match = task({ title: '提交材料', parentId: nested, tagIds, dueAt, isList: true, isFocused: true });
  const missingTag = task({ title: '整理附件', parentId: match, tagIds: [action], dueAt });
  const sourceOnly = task({ title: '仅工作标签', parentId: nested, tagIds: [work], dueAt });
  task({ title: '已逾期', parentId: nested, tagIds, dueAt: '2026-12-09' });
  task({ title: '低优先级', parentId: nested, tagIds, dueAt, priority: 'low' });
  const unscheduled = task({ title: '尚未排期', parentId: nested, tagIds });
  const inbox = task({ title: '尚未分类', status: 'inbox', tagIds, dueAt, priority: 'high' });
  const filter: TaskFilterSpec = { tagIds, tagMatch: 'all', priorities: ['high'], dueState: 'today' };
  const matchesTask = (candidate: Task) => matchesTaskFilter(candidate, filter, state, CLOCK.todayYmd, CLOCK.nowLocalIso);
  return { state, root, nested, match, missingTag, sourceOnly, unscheduled, inbox, work, action, filter, matchesTask };
}

function taskIds(rows: readonly ProjectedRow[]): string[] {
  return rows.flatMap((row) => row.kind === 'task' ? [row.task.id] : []);
}

const baseOptions = {
  ...CLOCK,
  expandedIds: new Set<string>(),
  expandedDoneGroupKeys: new Set<string>(),
  showCompleted: false,
};

const sortedOptions = { ...baseOptions, sortField: 'manual' as const };

describe('current display task filter', () => {
  it('finds a matching descendant under collapsed unmatched lists without leaving tree scope', () => {
    const { state, root, nested, match, missingTag, sourceOnly, inbox, filter, matchesTask } = makeFixture();
    const options = { ...baseOptions, matchesTask };
    const rows = projectTreeRows(state, { ...options, scope: 'active' });
    expect(taskIds(rows)).toEqual([match]);
    expect(rows[0]).toMatchObject({ effectivePriority: 'high', breadcrumb: [{ id: root }, { id: nested }] });
    expect(taskIds(projectTreeRows(state, { ...options, scope: 'active', rootId: nested }))).toEqual([match]);
    expect(taskIds(projectTreeRows(state, { ...options, scope: 'inbox' }))).toEqual([inbox]);
    const anyTag = projectTreeRows(state, {
      ...baseOptions,
      scope: 'active',
      matchesTask: (candidate) => matchesTaskFilter(candidate, { ...filter, tagMatch: 'any' }, state, CLOCK.todayYmd, CLOCK.nowLocalIso),
    });
    expect(taskIds(anyTag)).toEqual([match, missingTag, sourceOnly]);
  });

  it('intersects a tag source with a section filter and never expands scoped-out children', () => {
    const { state, match, work, action, missingTag } = makeFixture();
    const keyPrefix = 'section:';
    const projected = projectFilteredTasks(state, {
      ...sortedOptions,
      source: { kind: 'tag', tagId: work },
      filter: { tagIds: [action] },
      matchesTask: (task) => matchesTaskFilter(task, { dueState: 'today', priorities: ['high'] }, state, CLOCK.todayYmd, CLOCK.nowLocalIso),
      keyPrefix,
      expandedIds: new Set([`${keyPrefix}${match}`]),
    });
    expect(projected.totalMatched).toBe(1);
    expect(taskIds(projected.rows)).toEqual([match]);
    expect(taskIds(projectFocusRows(state, new Set([`focus:${match}`]), new Set(), false,
      CLOCK.todayYmd, CLOCK.nowLocalIso, (t) => t.id === match || t.id === missingTag))).toEqual([match]);
  });

  it('keeps board cards in their columns and filters the calendar sidebar as well as dated entries', () => {
    const { state, root, match, unscheduled, filter, matchesTask } = makeFixture();
    const board = projectBoardColumns(state, { ...sortedOptions, dimension: 'parent', matchesTask });
    expect(board.columns.find((column) => column.id === root)).toMatchObject({ count: 1 });
    expect(taskIds(board.columns.flatMap((column) => column.rows))).toEqual([match]);
    const grouped = projectBoardColumns(state, {
      ...sortedOptions,
      dimension: 'due-bucket',
      matchesTask,
      expandedIds: new Set([`board:due-bucket:today:${match}`]),
    });
    expect(grouped.columns.filter((column) => column.count > 0).map((column) => column.id)).toEqual(['today']);
    expect(taskIds(grouped.columns.flatMap((column) => column.rows))).toEqual([match]);

    const calendar = { ...baseOptions, mode: 'week' as const, anchorYmd: CLOCK.todayYmd };
    const dated = projectCalendar(state, { ...calendar, matchesTask });
    expect(dated.days.flatMap((day) => day.entries.map((entry) => entry.task.id))).toEqual([match]);
    expect(dated.unscheduled).toHaveLength(0);
    const withoutDue = projectCalendar(state, {
      ...calendar,
      matchesTask: (task) => matchesTaskFilter(task, { ...filter, dueState: 'no-due' }, state, CLOCK.todayYmd, CLOCK.nowLocalIso),
    });
    expect(taskIds(withoutDue.unscheduled)).toEqual([unscheduled]);
  });
});

describe('projection scope, identity and expansion', () => {
  it('does not collect the source itself or leak children when expanding a section or a search hit', () => {
    const { state, root, nested, match, missingTag, work } = makeFixture();
    const index = buildTreeIndex(state.tasks);
    const source = { kind: 'parent' as const, parentId: nested };
    const ids = collectSourceTasks(state, source, false, index).tasks.map((t) => t.id);
    expect(ids).not.toContain(root);
    expect(ids).not.toContain(nested);
    expect(ids).toContain(missingTag);
    const options = { ...sortedOptions, index, keyPrefix: 'p:', expandedIds: new Set([`p:${match}`]) };
    for (const filter of [{ query: '提交' }, { tagIds: [work], query: '提交' }]) {
      const result = projectFilteredTasks(state, { ...options, source, filter });
      expect(taskIds(result.rows)).toEqual([match]);
      expect(result.rows[0]).toMatchObject({ hasChildren: false, isExpanded: false });
    }
    const search = projectFilteredTasks(state, { ...options, filter: { query: '提交' } });
    expect(taskIds(search.rows)).toEqual([match]);
    expect(search.rows[0]).toMatchObject({ breadcrumb: [{ id: root }, { id: nested }] });
  });

  it('renders a mapped descendant only once per group even if it sorts before its expanded parent', () => {
    const { state, match, missingTag, action, work } = makeFixture();
    const child = state.tasks[missingTag]!;
    child.isFocused = true;
    child.focusOrder = 0;
    child.isPinned = true;
    child.tagIds = [action, work];
    const index = buildTreeIndex(state.tasks);
    const expanded = (prefix: string) => new Set([`${prefix}${match}`]);
    const groups = projectTagGroups(state, expanded(`tag:${action}:`), new Set(), false,
      CLOCK.todayYmd, CLOCK.nowLocalIso, index);
    const board = projectBoardColumns(state, {
      ...sortedOptions, index, dimension: 'priority', expandedIds: expanded('board:priority:high:'),
    });
    const results = [
      projectFocusRows(state, expanded('focus:'), new Set(), false, CLOCK.todayYmd, CLOCK.nowLocalIso, undefined, index),
      groups.find((group) => group.tag?.id === action)!.rows,
      board.columns.find((column) => column.id === 'high')!.rows,
      projectFilteredTasks(state, { ...sortedOptions, index, filter: {}, keyPrefix: 's:', expandedIds: expanded('s:') }).rows,
    ];
    for (const rows of results) {
      expect(taskIds(rows).filter((id) => id === missingTag)).toEqual([missingTag]);
      expect(new Set(rows.map((row) => row.rowKey)).size).toBe(rows.length);
    }
    expect(taskIds(results[0]!)).toEqual([match, missingTag]);
    expect(results[0]![1]).toMatchObject({ depth: 1 });
    expect(taskIds(groups.find((group) => group.tag?.id === work)!.rows)).toContain(missingTag);
  });

  it('keeps a closed column and its closed context row reachable without counting either as active', () => {
    const { state, root, nested, match, missingTag } = makeFixture();
    state.tasks[root]!.status = 'done';
    state.tasks[nested]!.status = 'abandoned';
    const options = { ...sortedOptions, dimension: 'parent' as const, expandedIds: new Set([`board:parent:${root}:${nested}`]) };
    const column = projectBoardColumns(state, options).columns[0]!;
    expect(column).toMatchObject({ id: root, count: 0 });
    expect(column.rows[0]).toMatchObject({ isContextOnlyDone: true, isExpanded: true });
    expect(taskIds(column.rows)).toContain(match);
    const scoped = projectBoardColumns(state, { ...options, tasks: [state.tasks[missingTag]!] }).columns[0]!;
    expect(taskIds(scoped.rows)).toEqual([missingTag]);
    expect(scoped.rows[0]).toMatchObject({ breadcrumb: [{ id: root }, { id: nested }, { id: match }] });
  });

  it('respects explicit none and live children across filters, including after rebuilding an index', () => {
    const { state, match, missingTag } = makeFixture();
    state.tasks[match]!.priority = 'none';
    const filter = { priorities: ['none'], leavesOnly: true } satisfies TaskFilterSpec;
    const index = buildTreeIndex(state.tasks);
    const test = createTaskMatcher(filter, state, CLOCK.todayYmd, CLOCK.nowLocalIso, index);
    expect(test(state.tasks[match]!)).toBe(false);
    expect(test(state.tasks[missingTag]!)).toBe(true);
    expect(resolveEffectivePriority(missingTag, state.tasks, index.priorityMemo)).toEqual({ value: 'none', inherited: true });
    state.tasks[missingTag]!.deletedAt = NOW;
    expect(createTaskMatcher(filter, state, CLOCK.todayYmd, CLOCK.nowLocalIso)(state.tasks[match]!)).toBe(true);
  });

  it('keeps closed inbox descendants out of active sections and dated calendar entries', () => {
    const { state, inbox, missingTag } = makeFixture();
    const child = state.tasks[missingTag]!;
    child.parentId = inbox;
    child.status = 'done';
    const index = buildTreeIndex(state.tasks);
    const options = { ...sortedOptions, index, showCompleted: true, filter: { statuses: ['done'] } satisfies TaskFilterSpec, keyPrefix: 's:' };
    const active = projectFilteredTasks(state, { ...options, source: { kind: 'all-active' } });
    const inboxResult = projectFilteredTasks(state, { ...options, source: { kind: 'inbox' } });
    expect(taskIds(active.rows)).not.toContain(missingTag);
    expect(taskIds(inboxResult.rows)).toEqual([missingTag]);
    const calendar = projectCalendar(state, { ...options, mode: 'day', anchorYmd: CLOCK.todayYmd });
    expect(calendar.days[0]!.entries.map((entry) => entry.task.id)).not.toContain(missingTag);
  });

  it('sorts an expanded level by its own override and keeps pinned tasks above inherited priorities', () => {
    const { state, nested, match, sourceOnly, unscheduled } = makeFixture();
    state.tasks[nested]!.childSortOverride = 'priority';
    state.tasks[unscheduled]!.priority = 'urgent';
    state.tasks[sourceOnly]!.isPinned = true;
    const rows = projectTreeRows(state, { ...baseOptions, scope: 'active', rootId: nested });
    expect(taskIds(rows).slice(0, 3)).toEqual([sourceOnly, unscheduled, match]);
  });

  it('projects deeply nested closed parents, leaf filters and trash without recursive descent', () => {
    const state = createEmptyState();
    const seed = makeFixture().state;
    const base = Object.values(seed.tasks)[0]!;
    const depth = 12_000;
    const expandedIds = new Set<string>();
    for (let i = 0; i < depth; i++) {
      const id = String(i);
      expandedIds.add(id);
      state.tasks[id] = { ...base, id, parentId: i ? String(i - 1) : null, priority: i ? 'inherit' : 'high',
        status: i === depth - 1 ? 'active' : 'done' };
    }
    const index = buildTreeIndex(state.tasks);
    const leafId = String(depth - 1);
    const rows = projectTreeRows(state, { ...baseOptions, scope: 'active', index, expandedIds });
    expect(rows.at(-1)).toMatchObject({ depth: depth - 1, task: { id: leafId }, effectivePriority: 'high' });
    const result = projectFilteredTasks(state, {
      ...sortedOptions, index, source: { kind: 'parent', parentId: '0' },
      filter: { priorities: ['high'], leavesOnly: true }, keyPrefix: 'deep:',
    });
    expect(taskIds(result.rows)).toEqual([leafId]);
    expect(result.rows[0]?.kind === 'task' && result.rows[0].breadcrumb.length).toBe(depth - 1);
    const compact = projectFilteredTasks(state, {
      ...sortedOptions, index: buildTreeIndex(state.tasks, 8), filter: {}, keyPrefix: 'compact:',
    });
    const row = compact.rows[0]!;
    expect(row.kind === 'task' && row.breadcrumb.map((b) => b.id))
      .toEqual(Array.from({ length: 8 }, (_, i) => String(depth - 9 + i)));
    const board = projectBoardColumns(state, { ...sortedOptions, index, dimension: 'parent', matchesTask: () => true });
    expect(taskIds(board.columns[0]!.rows)).toEqual([leafId]);
    for (const task of Object.values(state.tasks)) task.deletedAt = NOW;
    expect(projectTrashItems(state)[0]?.descendantCount).toBe(depth - 1);
  });
});

describe('board moves and calendar rescheduling', () => {
  it('deduplicates supplied tasks without stripping intentional multi-tag membership', () => {
    const { state, match, work, action } = makeFixture();
    const task = state.tasks[match]!;
    const board = projectBoardColumns(state, {
      ...sortedOptions, dimension: 'tag', tasks: [task, task], expandedIds: new Set([`board:tag:${work}:${match}`]),
    });
    for (const tag of [work, action]) {
      const column = board.columns.find((col) => col.id === tag)!;
      expect(column.count).toBe(1);
      expect(taskIds(column.rows)).toEqual([match]);
      expect(column.rows[0]).toMatchObject({ hasChildren: false, isExpanded: false });
    }
  });

  it('never writes invalid or stale targets, and requests another date outside the selected bucket', () => {
    const { state, match, work } = makeFixture();
    const drop = { taskId: match, sourceColumnId: 'today', targetColumnId: 'week', dimension: 'due-bucket' as const };
    for (const explicitDateYmd of ['2026-12-17', '2026-12-11x', '2026-12-10']) {
      expect(applyBoardDrop(state, { ...drop, explicitDateYmd }, NOW, CLOCK.todayYmd))
        .toMatchObject({ ok: false, reason: 'NEEDS_DATE_PICK' });
    }
    const ok = applyBoardDrop(state, { ...drop, explicitDateYmd: '2026-12-16' }, NOW, CLOCK.todayYmd);
    expect(ok.ok && ok.state.tasks[match]!.dueAt).toBe('2026-12-16');
    for (const dimension of ['tag', 'priority', 'due-bucket'] as const) {
      expect(applyBoardDrop(state, { ...drop, dimension, sourceColumnId: work, targetColumnId: 'missing' }, NOW, CLOCK.todayYmd).ok).toBe(false);
    }
  });

  it('keeps out-of-range primaries independent from markers and preserves overnight spans on drop', () => {
    const { state, match, unscheduled } = makeFixture();
    const task = state.tasks[match]!;
    task.scheduledAt = '2026-12-08T23:30';
    task.scheduledEndAt = '2026-12-09T01:30';
    task.scheduledHasTime = true;
    task.dueAt = '2026-12-10T18:00';
    task.dueHasTime = true;
    const day = projectCalendar(state, { ...baseOptions, mode: 'day', anchorYmd: CLOCK.todayYmd, matchesTask: (t) => t === task });
    expect(day.days[0]!.entries.map((e) => e.kind)).toEqual(['due-marker']);
    const move = (id: string, kind: 'primary' | 'due-marker', date: string) =>
      rescheduleCalendarEntry(state, id, kind, date, NOW, CLOCK.todayYmd);
    expect(move(match, 'due-marker', CLOCK.todayYmd)).toBe(state);
    expect(move(unscheduled, 'due-marker', CLOCK.todayYmd)).toBe(state);
    expect(move(unscheduled, 'primary', '2026-02-29')).toBe(state);
    expect(move(match, 'primary', '2026-12-31').tasks[match]).toMatchObject({
      scheduledAt: '2026-12-31T23:30', scheduledEndAt: '2027-01-01T01:30', dueAt: task.dueAt,
    });
  });
});
