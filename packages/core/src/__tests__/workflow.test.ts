import { describe, expect, it } from 'vitest';
import {
  advanceDateByRule,
  addNavEntry,
  applyUndo,
  buildAiScenarioContext,
  buildCustomPageFromTemplate,
  buildProposal,
  collectSourceTasks,
  commitProposal,
  completeAllChildren,
  createDefaultMenu,
  createDefaultNav,
  createEisenhowerSections,
  createEmptyState,
  createTag,
  createTask,
  createUndoEntry,
  eisenhowerMode,
  exportSnapshot,
  getTaskReminderMs,
  isDateSkippedByRecurrence,
  moveTask,
  normalizeRecurrenceExclusions,
  normalizeViewConfig,
  formatRecurrenceLabel,
  matchesTaskFilter,
  parseSnapshotToState,
  projectBoardColumns,
  projectFilteredTasks,
  projectTreeRows,
  removeNavEntry,
  reorderNavEntry,
  resolveNavEntryTarget,
  resolveSectionSource,
  restoreTask,
  runAiScenario,
  softDeleteTask,
  toggleTaskDone,
  triageInboxTask,
  updateTask,
  validateRawProposalOperations,
  type AppState,
  type CustomPageConfig,
  type HttpPort,
  type HttpRequest,
  type HttpResponse,
  type TaskFilterSpec,
} from '../index';

const TODAY_THU = '2026-12-10'; // Thursday
const NOW_THU = '2026-12-10T09:30:00.000Z';
const NOW_LOCAL_THU = '2026-12-10T17:30:00';
const TODAY_FRI = '2026-12-11'; // Friday
const NOW_FRI = '2026-12-11T09:30:00.000Z';

function makeIdGen(prefix = 'w') {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

describe('Restored navigation and scoped pages', () => {
  it('keeps the recovery slot usable even if another entry reused its ID', () => {
    const collision = { id: 'nav-menu', kind: 'builtin-view', view: 'inbox' };
    const config = normalizeViewConfig({ nav: { mobile: [collision], desktop: [collision, { id: 'nav-menu', kind: 'persistent-menu' }] } });
    for (const entries of [config.nav.mobile, config.nav.desktop]) {
      expect(entries.map((e) => e.kind)).toEqual(['persistent-menu']);
    }
  });

  it('keeps a missing list reference out of the full task library and removes duplicate keys', () => {
    const section = { id: 's1', source: { kind: 'parent' }, filter: { query: 4, priorities: ['high', 'inherit'], tagIds: 'bad' } };
    const page = { id: 'p1', sections: [section, section] };
    const config = normalizeViewConfig({ customPages: [page, page], defaultSort: 'constructor' });
    expect(config.defaultSort).toBe('manual');
    expect(config.customPages).toHaveLength(1);
    const sections = config.customPages[0]!.sections;
    expect(sections).toHaveLength(1);
    expect(resolveSectionSource(sections[0]!.source, createEmptyState()).status).toBe('deleted');
    expect(sections[0]!.filter).toEqual({ priorities: ['high'] });
  });
});

function buildCompositeScenario() {
  const id = makeIdGen();
  let state: AppState = createEmptyState();

  const tDev = createTag(state, '研发', null, NOW_THU, id);
  state = tDev.state;
  const tMeet = createTag(state, '沟通', null, NOW_THU, id);
  state = tMeet.state;
  const tRoutine = createTag(state, '工作日例行', null, NOW_THU, id);
  state = tRoutine.state;
  const tBuy = createTag(state, '采买', null, NOW_THU, id);
  state = tBuy.state;

  const add = (input: Parameters<typeof createTask>[1]) => {
    const res = createTask(state, input, NOW_THU, TODAY_THU, id);
    if (!res.task) throw new Error(`Failed to create task: ${input.title}`);
    state = res.state;
    return res.task;
  };

  // Top-level: 工作
  const work = add({ title: '工作', status: 'active' });
  const workRoutine = add({ title: '工作日例行', parentId: work.id, status: 'active' });
  const workDev = add({ title: '版本研发', parentId: work.id, status: 'active' });
  const workSync = add({ title: '沟通协作', parentId: work.id, status: 'active' });

  const weekdayRule = {
    freq: 'weekly' as const,
    interval: 1,
    weekdays: [1, 2, 3, 4, 5],
    basis: 'scheduled' as const,
    resetChildrenOnRepeat: false,
  };

  // Mon–Fri recurring work items (skip weekends)
  const standup = add({
    title: '晨会同步进度',
    parentId: workRoutine.id,
    status: 'active',
    priority: 'medium',
    scheduledAt: '2026-12-10T09:45',
    scheduledHasTime: true,
    recurrence: weekdayRule,
    tagIds: [tRoutine.tag!.id],
  });
  const dailyReport = add({
    title: '下班前写工作日日报',
    parentId: workRoutine.id,
    status: 'active',
    priority: 'low',
    scheduledAt: '2026-12-10T18:15',
    scheduledHasTime: true,
    recurrence: weekdayRule,
    tagIds: [tRoutine.tag!.id],
  });

  // Work items spanning all 4 Eisenhower quadrants
  const q1Overdue = add({
    title: '修复线上登录偶发超时',
    parentId: workDev.id,
    status: 'active',
    priority: 'urgent',
    isFocused: true,
    dueAt: '2026-12-09',
    dueHasTime: false,
    tagIds: [tDev.tag!.id],
  });
  const q1Soon = add({
    title: '补齐支付回调幂等重试',
    parentId: workDev.id,
    status: 'active',
    priority: 'high',
    dueAt: '2026-12-12',
    dueHasTime: false,
    tagIds: [tDev.tag!.id],
  });
  const q2Later = add({
    title: '重构打包缓存缩短构建时间',
    parentId: workDev.id,
    status: 'active',
    priority: 'high',
    dueAt: '2026-12-28',
    scheduledAt: TODAY_FRI, // Explicit later deadline wins over tomorrow's schedule.
    dueHasTime: false,
    tagIds: [tDev.tag!.id],
  });
  const q2NoDue = add({
    title: '整理来年技术债清单',
    parentId: workDev.id,
    status: 'active',
    priority: 'high',
    tagIds: [tDev.tag!.id],
  });
  const q3Soon = add({
    title: '回复客户灰度验收邮件',
    parentId: workSync.id,
    status: 'active',
    priority: 'medium',
    dueAt: '2026-12-11',
    dueHasTime: false,
    tagIds: [tMeet.tag!.id],
  });
  const q3Child = add({
    title: '核对验收附件',
    parentId: q3Soon.id,
    status: 'active',
    priority: 'inherit',
    scheduledAt: '2026-12-16', // Today + 6, inclusive.
  });
  const q4Range = add({
    title: '汇总反馈',
    parentId: workSync.id,
    status: 'active',
    priority: 'low',
    scheduledAt: TODAY_FRI,
    scheduledEndAt: '2026-12-17', // Today + 7, outside the urgent window.
  });
  const q4Cleared = add({
    title: '可选回访',
    parentId: workSync.id,
    status: 'active',
    priority: 'none',
    scheduledAt: TODAY_FRI,
    clearDue: true,
  });
  const q4NoDue = add({
    title: '归档旧版接口文档',
    parentId: workSync.id,
    status: 'active',
    priority: 'low',
    tagIds: [tMeet.tag!.id],
  });

  // Top-level: 生活 (with dateless 购物清单 + direct root errands)
  const life = add({ title: '生活', status: 'active' });
  const shopping = add({ title: '购物清单', parentId: life.id, status: 'active', tagIds: [tBuy.tag!.id] });
  const milk = add({ title: '鲜牛奶 2 盒', parentId: shopping.id, status: 'active' });
  const coffee = add({ title: '挂耳咖啡豆', parentId: shopping.id, status: 'active' });
  const detergent = add({ title: '洗衣液补充装', parentId: shopping.id, status: 'active' });
  const haircut = add({ title: '周末预约理发', parentId: life.id, status: 'active', scheduledAt: '2026-12-12', scheduledHasTime: false });
  const utility = add({ title: '缴本月水电燃气费', parentId: life.id, status: 'active', dueAt: '2026-12-15', dueHasTime: false });

  // Inbox items awaiting triage
  const inboxEggs = add({ title: '土鸡蛋一盒', status: 'inbox' });
  const inboxSlide = add({ title: '补一页周五复盘数据图', status: 'inbox' });

  // Pin 工作 onto mobile bottom nav (keeping quick-add & persistent menu; tags live in menu)
  const viewConfigWithWork = addNavEntry(state.viewConfig, 'mobile', {
    id: 'nav-work',
    kind: 'task',
    taskId: work.id,
    label: '工作',
  });

  // Build 工作四象限 custom page
  const quadrantPage: CustomPageConfig = {
    id: 'page-work-quadrant',
    ...buildCustomPageFromTemplate('eisenhower', { kind: 'parent', parentId: work.id }, id),
    title: '工作四象限',
  };

  state = {
    ...state,
    viewConfig: {
      ...viewConfigWithWork,
      customPages: [quadrantPage],
    },
  };

  return {
    state,
    ids: {
      work: work.id,
      workRoutine: workRoutine.id,
      workDev: workDev.id,
      workSync: workSync.id,
      standup: standup.id,
      dailyReport: dailyReport.id,
      q1Overdue: q1Overdue.id,
      q1Soon: q1Soon.id,
      q2Later: q2Later.id,
      q2NoDue: q2NoDue.id,
      q3Soon: q3Soon.id,
      q3Child: q3Child.id,
      q4Range: q4Range.id,
      q4Cleared: q4Cleared.id,
      q4NoDue: q4NoDue.id,
      life: life.id,
      shopping: shopping.id,
      milk: milk.id,
      coffee: coffee.id,
      detergent: detergent.id,
      haircut: haircut.id,
      utility: utility.id,
      inboxEggs: inboxEggs.id,
      inboxSlide: inboxSlide.id,
    },
    quadrantPage,
  };
}

describe('Default navigation and realistic work/life composite scenario', () => {
  it('places quick-add (not tags) in the default nav bar and moves tags into the secondary menu', () => {
    const nav = createDefaultNav();
    expect(nav.some((e) => e.kind === 'action' && e.action === 'quick-add')).toBe(true);
    expect(nav.some((e) => e.kind === 'builtin-view' && e.view === 'tags')).toBe(false);
    expect(nav.some((e) => e.kind === 'persistent-menu')).toBe(true);

    const menuItems = createDefaultMenu().flatMap((g) => g.items);
    expect(menuItems.some((e) => e.kind === 'builtin-view' && e.view === 'tags')).toBe(true);

    // Removing quick-add preserves persistent-menu safely.
    const trimmed = removeNavEntry(createEmptyState().viewConfig, 'mobile', 'nav-quick-add').nav.mobile;
    expect(trimmed.some((e) => e.kind === 'persistent-menu')).toBe(true);
  });

  it('advances Mon–Fri recurring work tasks from Thursday to Friday and from Friday straight to Monday', () => {
    const { state, ids } = buildCompositeScenario();
    const rule = state.tasks[ids.standup]!.recurrence!;
    expect(formatRecurrenceLabel(rule)).toBe('每个工作日');
    expect(formatRecurrenceLabel({ ...rule, weekdays: [0, 6] })).toBe('每周末');

    // Thursday 2026-12-10 -> Friday 2026-12-11
    const afterThu = toggleTaskDone(state, ids.standup, NOW_THU, TODAY_THU);
    expect(afterThu.repeatedNextDate).toBe('2026-12-11');
    expect(afterThu.state.tasks[ids.standup]!.scheduledAt).toBe('2026-12-11T09:45');
    expect(afterThu.state.tasks[ids.standup]!.status).toBe('active');

    // Friday 2026-12-11 -> Monday 2026-12-14 (skipping Saturday 12-12 & Sunday 12-13)
    const afterFri = toggleTaskDone(afterThu.state, ids.standup, NOW_FRI, TODAY_FRI);
    expect(afterFri.repeatedNextDate).toBe('2026-12-14');
    expect(afterFri.state.tasks[ids.standup]!.scheduledAt).toBe('2026-12-14T09:45');
  });

  it('restores and projects every scoped level exactly once, respecting effective dates and the 7-day boundary', () => {
    const { state, ids, quadrantPage } = buildCompositeScenario();
    const legacy = {
      ...quadrantPage,
      id: 'legacy',
      sections: quadrantPage.sections.map((s) => ({ ...s, filter: { ...s.filter, leavesOnly: true } })),
    };
    state.viewConfig.customPages.push(legacy);
    const restored = parseSnapshotToState(exportSnapshot(state, NOW_THU));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    const pages = restored.state.viewConfig.customPages;
    const sections = pages.find((p) => p.id === quadrantPage.id)!.sections;
    const oldSections = pages.find((p) => p.id === legacy.id)!.sections;
    expect(eisenhowerMode(sections)).toBe('all');
    expect(eisenhowerMode(oldSections)).toBe('leaves');

    const project = (section: CustomPageConfig['sections'][number]) => {
      const { rows, missingSource, totalMatched } = projectFilteredTasks(restored.state, {
        source: section.source,
        filter: section.filter,
        sortField: section.sort,
        expandedIds: new Set(),
        expandedDoneGroupKeys: new Set(),
        showCompleted: false,
        todayYmd: TODAY_THU,
        nowLocalIso: NOW_LOCAL_THU,
        keyPrefix: section.id,
      });
      expect(missingSource).toBe(false);
      const taskIds = rows.flatMap((row) => row.kind === 'task' ? [row.task.id] : []).sort();
      expect(taskIds).toHaveLength(totalMatched);
      return { rows, taskIds };
    };
    const projected = sections.map(project);
    const groups = projected.map((p) => p.taskIds);
    expect(groups).toEqual([
      [ids.q1Overdue, ids.q1Soon].sort(),
      [ids.q2Later, ids.q2NoDue].sort(),
      [ids.dailyReport, ids.q3Soon, ids.q3Child, ids.standup].sort(),
      [ids.workRoutine, ids.workDev, ids.workSync, ids.q4NoDue, ids.q4Range, ids.q4Cleared].sort(),
    ]);
    const combined = groups.flat();
    const scoped = collectSourceTasks(restored.state, { kind: 'parent', parentId: ids.work }, false);
    expect(combined.sort()).toEqual(scoped.tasks.map((t) => t.id).sort());
    expect(new Set(combined).size).toBe(combined.length);
    expect(project(oldSections[2]!).taskIds).toEqual([ids.dailyReport, ids.q3Child, ids.standup].sort());

    const projectedQ1 = projected[0]!;
    expect(projectedQ1.rows[0]?.kind).toBe('task');
    if (projectedQ1.rows[0]?.kind === 'task') {
      expect(projectedQ1.rows[0].breadcrumb.map((b) => b.title)).toEqual(['工作', '版本研发']);
    }
  });

  it('recognizes reordered all-active quadrants with renamed lists and inactive filter defaults', () => {
    const sections = createEisenhowerSections({ kind: 'all-active' }, makeIdGen()).reverse();
    for (const section of sections) {
      section.title = '改名';
      section.sort = 'manual';
      section.filter.priorities!.reverse();
    }
    sections[0]!.filter = {
      ...sections[0]!.filter, query: '  ', statuses: [], tagIds: [], tagMatch: 'all', dateState: 'any',
      focusedOnly: false, pinnedOnly: false, leavesOnly: false,
    };
    expect(eisenhowerMode(sections)).toBe('all');
    for (const section of sections) section.filter.leavesOnly = true;
    expect(eisenhowerMode(sections)).toBe('leaves');
  });

  it('does not offer a matrix switch for incomplete, mixed or customized sections', () => {
    const sections = createEisenhowerSections({ kind: 'parent', parentId: 'work' }, makeIdGen());
    const first = sections[0]!;
    const rest = sections.slice(1);
    expect(eisenhowerMode(rest)).toBeNull();
    expect(eisenhowerMode([...sections, first])).toBeNull();
    expect(eisenhowerMode([{ ...first, presentation: 'board' }, ...rest])).toBeNull();
    expect(eisenhowerMode([{ ...first, source: { kind: 'parent', parentId: 'life' } }, ...rest])).toBeNull();
    expect(eisenhowerMode([{ ...first, source: { kind: 'all-active' } }, ...rest])).toBeNull();
    expect(eisenhowerMode(createEisenhowerSections({ kind: 'tag', tagId: 'work' }, makeIdGen()))).toBeNull();
    const changes: TaskFilterSpec[] = [
      { dueState: 'later-or-none' }, // Repeats the second quadrant with a distinct section ID.
      { dueState: 'week' }, { priorities: ['urgent', 'urgent'] }, { priorities: ['high'] },
      { priorities: ['high', 'urgent', 'low'] }, { leavesOnly: true }, { statuses: ['active'] },
      { query: '工作' }, { tagIds: ['work'] }, { focusedOnly: true }, { pinnedOnly: true }, { dateState: 'has-date' },
    ];
    for (const change of changes) {
      expect(eisenhowerMode([{ ...first, filter: { ...first.filter, ...change } }, ...rest])).toBeNull();
    }
  });

  it('supports dateless shopping checklist ticking, inbox triage into shopping, snapshot round-trip, and delete/restore safety for pinned work', () => {
    let { state } = buildCompositeScenario();
    const { ids } = buildCompositeScenario();

    // Shopping list items carry no dates before or after checking.
    expect(state.tasks[ids.milk]!.scheduledAt).toBeNull();
    expect(state.tasks[ids.milk]!.dueAt).toBeNull();
    state = toggleTaskDone(state, ids.milk, NOW_THU, TODAY_THU).state;
    expect(state.tasks[ids.milk]!.status).toBe('done');
    expect(state.tasks[ids.milk]!.dueAt).toBeNull();

    // Triage inbox item directly under 购物清单.
    const triaged = triageInboxTask(state, ids.inboxEggs, { parentId: ids.shopping }, NOW_THU, TODAY_THU);
    expect(triaged.ok).toBe(true);
    if (triaged.ok) {
      state = triaged.state;
      expect(state.tasks[ids.inboxEggs]!.status).toBe('active');
      expect(state.tasks[ids.inboxEggs]!.parentId).toBe(ids.shopping);
    }

    // Export and re-import preserves the all-level matrix and mobile pinned work nav.
    const json = exportSnapshot(state, NOW_THU);
    const parsed = parseSnapshotToState(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const page = parsed.state.viewConfig.customPages.find((p) => p.id === 'page-work-quadrant');
    expect(page?.layout).toBe('grid-2');
    expect(page?.sections[0]?.filter.dueState).toBe('due-soon');
    for (const section of page!.sections) expect(section.filter.leavesOnly).toBeUndefined();
    expect(parsed.state.viewConfig.nav.mobile.some((e) => e.id === 'nav-work')).toBe(true);
    expect(parsed.state.viewConfig.nav.desktop.some((e) => e.id === 'nav-work')).toBe(false);

    // Soft-deleting 工作 masks pinned nav and quadrant source without leaking 生活 items; restoring reconnects cleanly.
    const workRef = parsed.state.viewConfig.nav.mobile.find((e) => e.id === 'nav-work')!;
    const deleted = softDeleteTask(parsed.state, ids.work, NOW_THU);
    expect(resolveNavEntryTarget(workRef, deleted).status).toBe('deleted');
    expect(resolveSectionSource({ kind: 'parent', parentId: ids.work }, deleted).status).toBe('deleted');
    expect(collectSourceTasks(deleted, { kind: 'parent', parentId: ids.work }, false)).toEqual({ missing: true, tasks: [] });

    const restored = restoreTask(deleted, ids.work, NOW_THU);
    expect(resolveNavEntryTarget(workRef, restored)).toMatchObject({ status: 'ok', label: '工作' });
  });
});

describe('nonCompletable containers, reorderNavEntry, and board-design AI proposals', () => {
  it('enforces nonCompletable invariants, excludes from completion & leavesOnly, and survives snapshot round-trip', () => {
    const id = makeIdGen('nc');
    let state = createEmptyState();

    // Creating with nonCompletable: true coerces done -> active and strips focus & recurrence.
    const stageRes = createTask(
      state,
      {
        title: '进行中阶段',
        status: 'done',
        isFocused: true,
        focusedDate: TODAY_THU,
        recurrence: { freq: 'daily', interval: 1, basis: 'scheduled', resetChildrenOnRepeat: false },
        nonCompletable: true,
      },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = stageRes.state;
    const stage = stageRes.task!;
    expect(stage.nonCompletable).toBe(true);
    expect(stage.status).toBe('active');
    expect(stage.completedAt).toBeNull();
    expect(stage.isFocused).toBe(false);
    expect(stage.focusedDate).toBeNull();
    expect(stage.focusOrder).toBeNull();
    expect(stage.recurrence).toBeNull();

    // toggleTaskDone is a no-op on nonCompletable.
    const toggledStage = toggleTaskDone(state, stage.id, NOW_THU, TODAY_THU);
    expect(toggledStage.state).toBe(state);
    expect(toggledStage.allSiblingsDoneParentId).toBeNull();
    expect(toggledStage.repeatedNextDate).toBeNull();

    // Add a regular done task and toggle nonCompletable on -> clears done/focus/recurrence; toggling false omits flag.
    const itemRes = createTask(
      state,
      {
        title: '临时检查清单',
        parentId: stage.id,
        status: 'active',
        isFocused: true,
        recurrence: { freq: 'weekly', interval: 1, weekdays: [1], basis: 'scheduled', resetChildrenOnRepeat: false },
      },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = itemRes.state;
    const itemId = itemRes.task!.id;
    state = toggleTaskDone(state, itemId, NOW_THU, TODAY_THU, { stopRecurrence: true }).state;
    expect(state.tasks[itemId]!.status).toBe('done');

    state = updateTask(state, itemId, { nonCompletable: true }, NOW_THU, TODAY_THU);
    expect(state.tasks[itemId]!.nonCompletable).toBe(true);
    expect(state.tasks[itemId]!.status).toBe('active');
    expect(state.tasks[itemId]!.completedAt).toBeNull();
    expect(state.tasks[itemId]!.isFocused).toBe(false);
    expect(state.tasks[itemId]!.recurrence).toBeNull();

    // Add another completable child under stage + one nonCompletable sub-container.
    const subStageRes = createTask(
      state,
      { title: '子阶段容器', parentId: stage.id, status: 'active', nonCompletable: true },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = subStageRes.state;
    const subStageId = subStageRes.task!.id;

    const leafRes = createTask(
      state,
      { title: '真实可执行项', parentId: stage.id, status: 'active' },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = leafRes.state;
    const leafId = leafRes.task!.id;

    // Revert itemId back to regular completable task: nonCompletable key is cleanly deleted.
    state = updateTask(state, itemId, { nonCompletable: false }, NOW_THU, TODAY_THU);
    expect('nonCompletable' in state.tasks[itemId]!).toBe(false);
    expect(state.tasks[itemId]!.nonCompletable).toBeUndefined();

    // Completing all completable siblings under a nonCompletable parent does NOT prompt to complete the parent.
    const afterItemDone = toggleTaskDone(state, itemId, NOW_THU, TODAY_THU);
    expect(afterItemDone.allSiblingsDoneParentId).toBeNull();
    const afterLeafDone = toggleTaskDone(afterItemDone.state, leafId, NOW_THU, TODAY_THU);
    expect(afterLeafDone.allSiblingsDoneParentId).toBeNull();

    // Check childTotal/childDone exclude nonCompletable children while hasChildren stays true.
    const treeRows = projectTreeRows(state, {
      scope: 'active',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: true,
      todayYmd: TODAY_THU,
      nowLocalIso: NOW_LOCAL_THU,
    });
    const stageRow = treeRows.find((r) => r.kind === 'task' && r.task.id === stage.id);
    expect(stageRow?.kind).toBe('task');
    if (stageRow?.kind === 'task') {
      expect(stageRow.hasChildren).toBe(true);
      expect(stageRow.childTotal).toBe(2); // itemId + leafId, excluding subStageId
      expect(stageRow.childDone).toBe(0);
    }

    // completeAllChildren skips nonCompletable children.
    const completedAll = completeAllChildren(state, stage.id, NOW_THU);
    expect(completedAll.tasks[itemId]!.status).toBe('done');
    expect(completedAll.tasks[leafId]!.status).toBe('done');
    expect(completedAll.tasks[subStageId]!.status).toBe('active');

    // leavesOnly excludes nonCompletable tasks even when childless.
    expect(matchesTaskFilter(completedAll.tasks[subStageId]!, { leavesOnly: true }, completedAll, TODAY_THU, NOW_LOCAL_THU)).toBe(false);
    expect(matchesTaskFilter(state.tasks[leafId]!, { leavesOnly: true }, state, TODAY_THU, NOW_LOCAL_THU)).toBe(true);

    // Backup round-trip preserves nonCompletable: true and omits false on normal tasks.
    const rawJson = exportSnapshot(completedAll, NOW_THU);
    const parsed = parseSnapshotToState(rawJson);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.state.tasks[stage.id]!.nonCompletable).toBe(true);
      expect(parsed.state.tasks[subStageId]!.nonCompletable).toBe(true);
      expect('nonCompletable' in parsed.state.tasks[leafId]!).toBe(false);
    }
  });

  it('reorders navigation entries cleanly via reorderNavEntry while preserving persistent-menu', () => {
    const cfg = createEmptyState().viewConfig;
    const originalIds = cfg.nav.mobile.map((e) => e.id);
    expect(originalIds.length).toBeGreaterThanOrEqual(3);

    // Out-of-bounds or equal indices return exact config reference.
    expect(reorderNavEntry(cfg, 'mobile', -1, 1)).toBe(cfg);
    expect(reorderNavEntry(cfg, 'mobile', 0, 99)).toBe(cfg);
    expect(reorderNavEntry(cfg, 'mobile', 1, 1)).toBe(cfg);

    const reordered = reorderNavEntry(cfg, 'mobile', 0, 2);
    expect(reordered.nav.mobile[2]!.id).toBe(originalIds[0]);
    expect(reordered.nav.mobile.some((e) => e.kind === 'persistent-menu')).toBe(true);
    expect(reordered.nav.desktop).toEqual(cfg.nav.desktop);
  });

  it('builds board-design AI context, validates & executes create_custom_page with nonCompletable stage columns, and undoes cleanly', async () => {
    const id = makeIdGen('bd');
    let state = createEmptyState();
    const tagRes = createTag(state, '产品线', null, NOW_THU, id);
    state = tagRes.state;
    const containerRes = createTask(
      state,
      { title: '研发项目群', status: 'active', nonCompletable: true },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = containerRes.state;
    const deletedRes = createTask(
      state,
      { title: '已删除秘密容器', status: 'active', nonCompletable: true },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = softDeleteTask(deletedRes.state, deletedRes.task!.id, NOW_THU);

    const ctx = buildAiScenarioContext({
      state,
      scenario: 'board-design',
      userPrompt: '帮我做一个产品研发阶段看板',
      todayYmd: TODAY_THU,
      nowLocalIso: NOW_LOCAL_THU,
    });
    expect(ctx.systemPrompt).toContain('create_custom_page');
    expect(ctx.userMessage).toContain('研发项目群');
    expect(ctx.userMessage).toContain('产品线');
    expect(ctx.userMessage).not.toContain('已删除秘密容器');

    // Reject toggle_done targeting a nonCompletable task.
    const badToggle = buildProposal(
      state,
      { operations: [{ op: 'toggle_done', taskId: containerRes.task!.id }] },
      { nowIso: NOW_THU, todayYmd: TODAY_THU, nextId: id },
    );
    expect(badToggle.ok).toBe(false);

    const rawOps = [
      { op: 'create_task', tempId: 'board_root', title: '研发流看板', status: 'active', nonCompletable: true },
      { op: 'create_task', tempId: 'col_todo', parentTempId: 'board_root', title: '待排期', status: 'active', nonCompletable: true },
      { op: 'create_task', tempId: 'col_doing', parentTempId: 'board_root', title: '开发中', status: 'active', nonCompletable: true },
      { op: 'create_task', parentTempId: 'col_todo', title: '接入看板设计 AI', tagNames: ['产品线', 'AI功能'] },
      {
        op: 'create_custom_page',
        title: '产品研发看板',
        layout: 'stack',
        pinToNav: true,
        sections: [
          {
            title: '阶段推进',
            source: { kind: 'parent', parentTempId: 'board_root' },
            presentation: 'board',
            boardDimension: 'parent',
            boardParentTempId: 'board_root',
            sort: 'manual',
          },
          {
            title: '产品线紧急事项',
            source: { kind: 'tag', tagName: '产品线' },
            filter: { priorities: ['urgent', 'high'], leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
        ],
      },
    ];

    const validated = validateRawProposalOperations(rawOps);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const built = buildProposal(
      state,
      { summary: '搭建产品研发看板', operations: validated.operations },
      { nowIso: NOW_THU, todayYmd: TODAY_THU, nextId: id },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.proposal.createdPageIds).toHaveLength(1);
    const createdPageId = built.proposal.createdPageIds![0]!;
    expect(built.proposal.diffs.some((d) => d.op === 'create_custom_page' && d.label === '新建看板页')).toBe(true);

    const committed = commitProposal(state, built.proposal);
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;

    const after = committed.state;
    const page = after.viewConfig.customPages.find((p) => p.id === createdPageId);
    expect(page).toBeDefined();
    expect(page?.sections).toHaveLength(2);
    const boardSec = page!.sections[0]!;
    expect(boardSec.source.kind).toBe('parent');
    expect(boardSec.boardParentId).toBe(boardSec.source.kind === 'parent' ? boardSec.source.parentId : null);
    expect(after.viewConfig.nav.desktop.some((e) => e.kind === 'custom-page' && e.pageId === createdPageId)).toBe(true);
    expect(after.viewConfig.nav.mobile.some((e) => e.kind === 'custom-page' && e.pageId === createdPageId)).toBe(true);
    expect(after.viewConfig.menu[0]?.items.some((e) => e.kind === 'custom-page' && e.pageId === createdPageId)).toBe(true);

    // Parent board projection renders the two nonCompletable columns with the child card inside 待排期.
    const boardProj = projectBoardColumns(after, {
      dimension: 'parent',
      parentId: boardSec.boardParentId,
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY_THU,
      nowLocalIso: NOW_LOCAL_THU,
    });
    expect(boardProj.columns.map((c) => c.title)).toEqual(['待排期', '开发中']);
    expect(boardProj.columns[0]!.count).toBe(1);

    // Undo removes the created custom page, nav entries, menu item, and scaffolded tasks.
    const undo = createUndoEntry(committed.undoLabel, state, after, id);
    expect(undo).not.toBeNull();
    const reverted = applyUndo(after, undo!, NOW_THU);
    expect(reverted.ok).toBe(true);
    if (reverted.ok) {
      expect(reverted.state.viewConfig.customPages).toHaveLength(0);
      expect(reverted.state.viewConfig.nav.desktop.some((e) => e.kind === 'custom-page')).toBe(false);
      expect(Object.values(reverted.state.tasks).some((t) => t.title === '研发流看板')).toBe(false);
    }

    // runAiScenario uses 3072 max_tokens for board-design and passes through createdPageIds.
    let capturedBody = '';
    const mockHttp: HttpPort = {
      async request(req: HttpRequest): Promise<HttpResponse> {
        capturedBody = req.body ?? '';
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: '已设计敏捷看板页。',
                    summary: '生成敏捷看板',
                    operations: [
                      {
                        op: 'create_custom_page',
                        title: '敏捷看板',
                        sections: [{ title: '优先级看板', source: { kind: 'all-active' }, presentation: 'board', boardDimension: 'priority' }],
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      },
    };
    const aiRes = await runAiScenario({
      config: { enabled: true, provider: 'openai-compatible', baseUrl: 'https://llm.local/v1', model: 'm1' },
      apiKey: 'sk-test-1234',
      state,
      scenario: 'board-design',
      userPrompt: '生成敏捷看板',
      todayYmd: TODAY_THU,
      nowLocalIso: NOW_LOCAL_THU,
      nowIso: NOW_THU,
      nextId: id,
      http: mockHttp,
    });
    expect(JSON.parse(capturedBody).max_tokens).toBe(3072);
    expect(aiRes.ok).toBe(true);
    if (aiRes.ok) {
      expect(aiRes.proposal?.createdPageIds).toHaveLength(1);
    }
  });
});

describe('Recurrence exclusions, isList invariants, and rowActions config normalization', () => {
  it('skips excluded weekdays and skipDates on daily and monthly recurrences and suppresses skipped reminders', () => {
    const dailyWorkdays = normalizeRecurrenceExclusions({
      freq: 'daily',
      interval: 1,
      skipWeekdays: [0, 6],
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    });
    expect(dailyWorkdays.skipWeekdays).toEqual([6, 0]);
    expect(formatRecurrenceLabel(dailyWorkdays)).toBe('每个工作日');
    // Friday 2026-12-11 -> Monday 2026-12-14
    expect(advanceDateByRule('2026-12-11', dailyWorkdays)).toBe('2026-12-14');

    const dailyWithHoliday = normalizeRecurrenceExclusions({
      ...dailyWorkdays,
      skipDates: ['2026-12-14', '2026-12-14'],
    });
    expect(dailyWithHoliday.skipDates).toEqual(['2026-12-14']);
    expect(formatRecurrenceLabel(dailyWithHoliday)).toBe('每个工作日 · 跳过 1 个日期');
    expect(advanceDateByRule('2026-12-11', dailyWithHoliday)).toBe('2026-12-15');

    const dailyWeekends = normalizeRecurrenceExclusions({
      freq: 'daily',
      interval: 1,
      skipWeekdays: [5, 3, 1, 4, 2],
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    });
    expect(formatRecurrenceLabel(dailyWeekends)).toBe('每周末');

    // Monthly 12th landing on Saturday 2026-12-12 shifts to Monday 2026-12-14 while keeping anchorDay: 12
    const id = makeIdGen('rec');
    let state = createEmptyState();
    const monthlyRes = createTask(
      state,
      {
        title: '月度账单',
        status: 'active',
        scheduledAt: '2026-11-12',
        recurrence: {
          freq: 'monthly',
          interval: 1,
          anchorDay: 12,
          skipWeekdays: [6, 0],
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        },
      },
      NOW_THU,
      TODAY_THU,
      id,
    );
    state = monthlyRes.state;
    const monthlyId = monthlyRes.task!.id;
    const decStep = toggleTaskDone(state, monthlyId, NOW_THU, '2026-11-12');
    expect(decStep.repeatedNextDate).toBe('2026-12-14');
    expect(decStep.state.tasks[monthlyId]!.recurrence?.anchorDay).toBe(12);
    const janStep = toggleTaskDone(decStep.state, monthlyId, NOW_THU, '2026-12-14');
    expect(janStep.repeatedNextDate).toBe('2027-01-12');

    // All 7 weekdays normalized away cleanly without hanging
    const allSeven = normalizeRecurrenceExclusions({
      freq: 'daily',
      interval: 1,
      skipWeekdays: [0, 1, 2, 3, 4, 5, 6],
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    });
    expect(allSeven.skipWeekdays).toBeUndefined();
    expect(isDateSkippedByRecurrence('2026-12-12', { ...dailyWorkdays, skipWeekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe(false);
    expect(advanceDateByRule('2026-12-11', { ...dailyWorkdays, skipWeekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe('2026-12-12');

    // getTaskReminderMs suppresses skipped Saturday and fires on Monday
    const satTask = createTask(
      state,
      {
        title: '工作日提醒',
        status: 'active',
        dueAt: '2026-12-12',
        dueHasTime: false,
        reminderTime: '09:00',
        recurrence: dailyWorkdays,
      },
      NOW_FRI,
      TODAY_FRI,
      id,
    );
    expect(getTaskReminderMs(satTask.task!, '09:00')).toBeNull();
    const monState = updateTask(satTask.state, satTask.task!.id, { dueAt: '2026-12-14', dueHasTime: false }, NOW_FRI, TODAY_FRI);
    const monMs = getTaskReminderMs(monState.tasks[satTask.task!.id]!, '09:00');
    expect(monMs).toBe(new Date(2026, 11, 14, 9, 0, 0, 0).getTime());
  });

  it('enforces isList invariants across create, move, update, and legacy backup import', () => {
    const id = makeIdGen('list');
    let state = createEmptyState();

    const plainRes = createTask(state, { title: '普通待办', status: 'active' }, NOW_THU, TODAY_THU, id);
    state = plainRes.state;
    const plainId = plainRes.task!.id;
    expect(state.tasks[plainId]!.isList).toBeUndefined();
    expect('isList' in state.tasks[plainId]!).toBe(false);

    // nonCompletable: true forces isList: true
    const ncRes = createTask(state, { title: '看板列', status: 'active', nonCompletable: true }, NOW_THU, TODAY_THU, id);
    state = ncRes.state;
    expect(ncRes.task!.isList).toBe(true);

    // Creating a child auto-promotes parent to isList: true
    const childRes = createTask(state, { title: '子步骤', parentId: plainId, status: 'active' }, NOW_THU, TODAY_THU, id);
    state = childRes.state;
    const childId = childRes.task!.id;
    expect(state.tasks[plainId]!.isList).toBe(true);
    expect(state.tasks[plainId]!.rev).toBe(2);

    // Moving a child under another plain task auto-promotes target parent
    const targetRes = createTask(state, { title: '新清单', status: 'active' }, NOW_THU, TODAY_THU, id);
    state = targetRes.state;
    const targetId = targetRes.task!.id;
    expect(state.tasks[targetId]!.isList).toBeUndefined();
    const moved = moveTask(state, childId, targetId, {}, NOW_THU);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    state = moved.state;
    expect(state.tasks[targetId]!.isList).toBe(true);

    // Refuses clearing isList: false while live child exists; succeeds after child is deleted (and clears nonCompletable)
    state = updateTask(state, targetId, { nonCompletable: true }, NOW_THU, TODAY_THU);
    state = updateTask(state, targetId, { isList: false }, NOW_THU, TODAY_THU);
    expect(state.tasks[targetId]!.isList).toBe(true);
    expect(state.tasks[targetId]!.nonCompletable).toBe(true);

    state = softDeleteTask(state, childId, NOW_THU);
    state = updateTask(state, targetId, { isList: false }, NOW_THU, TODAY_THU);
    expect(state.tasks[targetId]!.isList).toBeUndefined();
    expect('isList' in state.tasks[targetId]!).toBe(false);
    expect(state.tasks[targetId]!.nonCompletable).toBeUndefined();
    expect('nonCompletable' in state.tasks[targetId]!).toBe(false);

    // Importing legacy backup with unlabeled parent having a live child auto-populates isList: true
    const legacyBackup = JSON.stringify({
      schemaVersion: 2,
      exportedAt: NOW_THU,
      tasks: [
        { id: 'leg-parent', parentId: null, order: 1000, title: '旧父项', status: 'active', rev: 1 },
        { id: 'leg-child', parentId: 'leg-parent', order: 1000, title: '旧子项', status: 'active', rev: 1 },
        { id: 'leg-leaf', parentId: null, order: 2000, title: '独立项', status: 'active', rev: 1 },
      ],
      tags: [],
      viewConfig: {},
    });
    const imported = parseSnapshotToState(legacyBackup);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state.tasks['leg-parent']!.isList).toBe(true);
      expect(imported.state.tasks['leg-child']!.isList).toBeUndefined();
      expect(imported.state.tasks['leg-leaf']!.isList).toBeUndefined();
    }
  });

  it('normalizes legacy and custom rowActions + addChildInSwipe, and validates AI exclusions & isList diffs', () => {
    const legacy = normalizeViewConfig({
      rowDisplay: {
        showQuickActions: false,
        density: 'compact',
      },
    });
    expect(legacy.rowDisplay.rowActions).toEqual(['add-child', 'none']);
    expect(legacy.rowDisplay.addChildInSwipe).toBe(false);
    expect(legacy.rowDisplay.showQuickActions).toBe(false);

    const custom = normalizeViewConfig({
      rowDisplay: {
        rowActions: ['focus', 'pin'],
        addChildInSwipe: true,
      },
    });
    expect(custom.rowDisplay.rowActions).toEqual(['focus', 'pin']);
    expect(custom.rowDisplay.addChildInSwipe).toBe(true);

    const partialBad = normalizeViewConfig({
      rowDisplay: {
        rowActions: ['unknown-action', 'due'],
      },
    });
    expect(partialBad.rowDisplay.rowActions).toEqual(['add-child', 'due']);

    // AI validation rejects 7 skipped weekdays and accepts valid exclusions + isList diffs
    const rejected = validateRawProposalOperations([
      {
        op: 'create_task',
        title: '无效重复',
        recurrence: { freq: 'daily', interval: 1, skipWeekdays: [0, 1, 2, 3, 4, 5, 6] },
      },
    ]);
    expect(rejected.ok).toBe(false);

    const id = makeIdGen('ai');
    let state = createEmptyState();
    const listParent = createTask(state, { title: '旅行清单', status: 'active', isList: true }, NOW_THU, TODAY_THU, id);
    state = listParent.state;
    const singleTask = createTask(state, { title: '单条任务', status: 'active' }, NOW_THU, TODAY_THU, id);
    state = singleTask.state;

    const ctx = buildAiScenarioContext({
      state,
      scenario: 'inbox-triage',
      userPrompt: '整理',
      todayYmd: TODAY_THU,
      nowLocalIso: NOW_LOCAL_THU,
    });
    const parsedMsg = JSON.parse(ctx.userMessage) as { candidateParents: Array<{ id: string }> };
    expect(parsedMsg.candidateParents.map((p) => p.id)).toEqual([listParent.task!.id]);

    const validOps = validateRawProposalOperations([
      {
        op: 'update_task',
        taskId: singleTask.task!.id,
        patch: {
          isList: true,
          recurrence: { freq: 'daily', interval: 1, skipWeekdays: [6, 0], skipDates: ['2026-12-14'] },
        },
      },
    ]);
    expect(validOps.ok).toBe(true);
    if (!validOps.ok) return;
    const built = buildProposal(state, { operations: validOps.operations }, { nowIso: NOW_THU, todayYmd: TODAY_THU, nextId: id });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.proposal.diffs[0]!.changes).toContainEqual({
      field: '清单模式',
      before: '普通待办',
      after: '清单',
    });
  });
});
