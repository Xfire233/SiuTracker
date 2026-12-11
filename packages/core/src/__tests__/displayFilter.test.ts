import { describe, expect, it } from 'vitest';
import {
  createEmptyState,
  createTag,
  createTask,
  matchesTaskFilter,
  projectBoardColumns,
  projectCalendar,
  projectFilteredTasks,
  projectFocusRows,
  projectTreeRows,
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
