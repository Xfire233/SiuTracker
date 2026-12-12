import { describe, expect, it } from 'vitest';
import {
  advanceDateByRule,
  applyUndo,
  completeAllChildren,
  countTasksByStatus,
  createDefaultFuzzyTimes,
  createEmptyState,
  createTag,
  createTask,
  createUndoEntry,
  parseSnapshotToState,
  deferTasks,
  exportSnapshot,
  extractTaskTemplate,
  findNextLunarDate,
  getLunarDateParts,
  getTaskReminders,
  instantiateTaskTemplate,
  isCnHoliday,
  isCnWorkday,
  nthWeekdayOfMonth,
  normalizeFuzzyTimes,
  normalizeViewConfig,
  projectTreeRows,
  parseIcsOverlayEvents,
  parseQuickCapture,
  purgeExpiredTrash,
  resolveIcsTimeZone,
  restoreTask,
  setTaskAbandoned,
  softDeleteTask,
  toggleTaskDone,
} from '../index';

const NOW = '2026-12-11T09:00:00.000Z';
const TODAY = '2026-12-11';

function idGen(): () => string {
  let n = 0;
  return () => `id-${++n}`;
}

describe('multi-offset reminders and snooze', () => {
  it('emits sorted multi-offset reminders and lets snoozedUntil supersede passed offsets', () => {
    const nextId = idGen();
    const { task } = createTask(
      createEmptyState(),
      {
        title: '评审会议',
        status: 'active',
        dueAt: '2026-12-12T10:00',
        dueHasTime: true,
        reminderOffsets: [60, 0, 15, 15],
      },
      NOW,
      TODAY,
      nextId,
    );
    expect(task!.reminderOffsets).toEqual([0, 15, 60]);
    const list = getTaskReminders(task!, null);
    expect(list.map((r) => r.offsetMinutes)).toEqual([60, 15, 0]);
    expect(list[0]!.dueLabel).toBe('1 小时后到期');
    expect(list[1]!.dueLabel).toBe('15 分钟后到期');
    expect(list[2]!.dueLabel).toBe('已到时间');

    const snoozed = { ...task!, snoozedUntil: '2026-12-12T09:50' };
    const afterSnooze = getTaskReminders(snoozed, null);
    expect(afterSnooze.map((r) => [r.isSnooze ?? false, r.offsetMinutes])).toEqual([
      [true, 0],
      [false, 0],
    ]);
  });
});

describe('advanced recurrence (yearly, nth weekday, end limits, lunar, CN 2026-2027 holidays)', () => {
  it('handles 2026 and 2027 statutory holidays and makeup workdays', () => {
    expect(isCnHoliday('2026-02-15')).toBe(true);
    expect(isCnWorkday('2026-02-14')).toBe(true); // Saturday makeup workday
    expect(isCnHoliday('2026-10-01')).toBe(true);
    expect(isCnWorkday('2026-10-10')).toBe(true); // Saturday makeup workday
    expect(isCnHoliday('2027-02-05')).toBe(true);
    expect(isCnWorkday('2027-01-31')).toBe(true); // Sunday makeup workday
    expect(isCnWorkday('2027-05-08')).toBe(true);
    // Uncovered year falls back to Mon-Fri
    expect(isCnWorkday('2030-01-07')).toBe(true);
    expect(isCnHoliday('2030-01-05')).toBe(true);
  });

  it('computes nth weekday of month and yearly Feb 29 clamping', () => {
    expect(nthWeekdayOfMonth(2026, 12, -1, 5)).toBe('2026-12-25');
    expect(nthWeekdayOfMonth(2026, 12, 2, 2)).toBe('2026-12-08');
    expect(
      advanceDateByRule('2024-02-29', {
        freq: 'yearly',
        interval: 1,
        anchorDay: 29,
        basis: 'scheduled',
        resetChildrenOnRepeat: false,
      }),
    ).toBe('2025-02-28');
    expect(
      advanceDateByRule('2026-12-08', {
        freq: 'monthly',
        interval: 1,
        monthDayNth: { week: -1, weekday: 5 },
        basis: 'scheduled',
        resetChildrenOnRepeat: false,
      }),
    ).toBe('2027-01-29');
  });

  it('resolves Chinese lunar dates via Intl without third-party data', () => {
    const cny2026 = getLunarDateParts('2026-02-17');
    expect(cny2026).toMatchObject({ month: 1, day: 1, isLeap: false });
    const nextDragonBoat = findNextLunarDate('2026-01-01', 5, 5, false, 'yearly', 1, true);
    expect(nextDragonBoat).toBe('2026-06-19');
  });

  it('completes permanently when maxCount or endDate is reached', () => {
    const nextId = idGen();
    const { state, task } = createTask(
      createEmptyState(),
      {
        title: '服药',
        status: 'active',
        dueAt: '2026-12-11',
        recurrence: {
          freq: 'daily',
          interval: 1,
          maxCount: 2,
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        },
      },
      NOW,
      TODAY,
      nextId,
    );
    const r1 = toggleTaskDone(state, task!.id, NOW, TODAY);
    expect(r1.repeatedNextDate).toBe('2026-12-12');
    expect(r1.state.tasks[task!.id]!.status).toBe('active');
    expect(r1.state.tasks[task!.id]!.recurrence!.completedCount).toBe(1);

    const r2 = toggleTaskDone(r1.state, task!.id, NOW, '2026-12-12');
    expect(r2.repeatedNextDate).toBeNull();
    expect(r2.recurrenceEnded).toBe(true);
    expect(r2.state.tasks[task!.id]!.status).toBe('done');
    const reopened = toggleTaskDone(r2.state, task!.id, NOW, '2026-12-12');
    expect(reopened.state.tasks[task!.id]!.recurrence!.completedCount).toBe(1);
    const redone = toggleTaskDone(reopened.state, task!.id, NOW, '2026-12-12');
    expect(redone.state.tasks[task!.id]!.recurrence!.completedCount).toBe(2);
    const stopped = toggleTaskDone(redone.state, task!.id, NOW, TODAY, { stopRecurrence: true });
    expect(stopped.state.tasks[task!.id]).toMatchObject({ status: 'done', recurrence: null });
  });

  it('anchors monthly completion intervals on the actual completion and preserves wall-time spans', () => {
    const created = createTask(createEmptyState(), {
      title: 'Service', status: 'active', scheduledAt: '2026-01-31T10:00', scheduledHasTime: true,
      scheduledEndAt: '2026-02-01T11:00', dueAt: '2026-02-02',
      recurrence: { freq: 'monthly', interval: 1, anchorDay: 31, basis: 'completion', resetChildrenOnRepeat: false },
    }, NOW, TODAY, idGen());
    const advanced = toggleTaskDone(created.state, created.task!.id, NOW, '2026-02-05');
    expect(advanced.state.tasks[created.task!.id]).toMatchObject({
      scheduledAt: '2026-03-05T10:00', scheduledEndAt: '2026-03-06T11:00', dueAt: '2026-03-07',
    });
  });

  it('keeps the next monthly slot after an excluded month-end rolls into the following month', () => {
    const created = createTask(createEmptyState(), {
      title: 'Month end', dueAt: '2026-09-30',
      recurrence: {
        freq: 'monthly', interval: 1, anchorDay: 31, basis: 'scheduled', skipWeekdays: [6, 0],
        resetChildrenOnRepeat: false, endDate: '2026-11-30',
      },
    }, NOW, TODAY, idGen());
    const key = created.task!.id;
    const first = toggleTaskDone(created.state, key, NOW, TODAY);
    expect(first.repeatedNextDate).toBe('2026-11-02');
    const second = toggleTaskDone(first.state, key, NOW, TODAY);
    expect(second.repeatedNextDate).toBe('2026-11-30');
    const last = toggleTaskDone(second.state, key, NOW, TODAY);
    expect(last.recurrenceEnded).toBe(true);
    expect(last.state.tasks[key]).toMatchObject({ dueAt: '2026-11-30', status: 'done' });
  });

  it('does not silently schedule an excluded weekday years in the future when no slot is possible', () => {
    const created = createTask(createEmptyState(), {
      title: 'No available slot', scheduledAt: TODAY,
      recurrence: {
        freq: 'weekly', interval: 1, weekdays: [5], skipWeekdays: [5], basis: 'scheduled', resetChildrenOnRepeat: false,
      },
    }, NOW, TODAY, idGen());
    const result = toggleTaskDone(created.state, created.task!.id, NOW, TODAY);
    expect(result.repeatedNextDate).toBeNull();
    expect(result.state.tasks[created.task!.id]).toMatchObject({ status: 'done', scheduledAt: TODAY });
  });

  it('advances each recurring child once, resets its checklist and reverses the whole operation together', () => {
    const id = idGen();
    const root = createTask(createEmptyState(), { title: 'Parent', status: 'active' }, NOW, TODAY, id);
    const recurring = createTask(root.state, {
      title: 'Daily', parentId: root.task!.id, dueAt: TODAY,
      recurrence: { freq: 'daily', interval: 1, basis: 'scheduled', resetChildrenOnRepeat: true },
    }, NOW, TODAY, id);
    const leaf = createTask(recurring.state, { title: 'Check', status: 'done', parentId: recurring.task!.id }, NOW, TODAY, id);
    const abandoned = createTask(leaf.state, { title: 'Dropped', status: 'abandoned', parentId: recurring.task!.id }, NOW, TODAY, id);
    const all = completeAllChildren(abandoned.state, root.task!.id, NOW);
    expect(all.tasks[recurring.task!.id]).toMatchObject({ status: 'active', dueAt: '2026-12-12', recurrence: { completedCount: 1 } });
    expect(all.tasks[leaf.task!.id]).toMatchObject({ status: 'active', completedAt: null });
    expect(all.tasks[abandoned.task!.id]).toBe(abandoned.task);
    const undo = createUndoEntry('All', abandoned.state, all, id)!;
    const undone = applyUndo(all, undo, NOW);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.state.tasks[recurring.task!.id]!.dueAt).toBe(TODAY);
    expect(undone.state.tasks[recurring.task!.id]!.recurrence?.completedCount).toBeUndefined();
    expect(undone.state.tasks[leaf.task!.id]).toMatchObject({ status: 'done', completedAt: NOW });
  });
});

describe('bare natural-language date, time range, and recurrence parsing', () => {
  it('parses Chinese sentences without @ and supports range and recurrence', () => {
    const r1 = parseQuickCapture('明天下午3点开会', TODAY);
    expect(r1.title).toBe('开会');
    expect(r1.scheduledAt).toBe('2026-12-12T15:00');
    expect(r1.scheduledHasTime).toBe(true);

    const r2 = parseQuickCapture('今晚8点半到9点半打球', TODAY);
    expect(r2.title).toBe('打球');
    expect(r2.scheduledAt).toBe('2026-12-11T20:30');
    expect(r2.scheduledEndAt).toBe('2026-12-11T21:30');

    const r3 = parseQuickCapture('每周五下午5点发周报', TODAY);
    expect(r3.title).toBe('发周报');
    expect(r3.recurrence?.freq).toBe('weekly');
    expect(r3.recurrence?.weekdays).toEqual([5]);
    expect(r3.scheduledAt).toBe('2026-12-11T17:00');
    expect(r3.defaultedDateFromRecurrence).toBe(true);

    const ignored = parseQuickCapture('明天下午3点开会', TODAY, { ignoreAutoDate: true });
    expect(ignored.title).toBe('明天下午3点开会');
    expect(ignored.scheduledAt).toBeNull();

    const ignoredRec = parseQuickCapture('每周五发周报', TODAY, { ignoreAutoRecurrence: true });
    expect(ignoredRec.title).toBe('每周五发周报');
    expect(ignoredRec.recurrence).toBeNull();
    expect(ignoredRec.scheduledAt).toBeNull();

    const ignoredYearly = parseQuickCapture('每年1月1日复盘', TODAY, { ignoreAutoRecurrence: true });
    expect(ignoredYearly.title).toBe('每年1月1日复盘');
    expect(ignoredYearly.recurrence).toBeNull();
    expect(ignoredYearly.scheduledAt).toBeNull();
  });

  it('avoids false positives on plain numeric titles', () => {
    expect(parseQuickCapture('买3瓶水', TODAY).scheduledAt).toBeNull();
    expect(parseQuickCapture('修500错误', TODAY).scheduledAt).toBeNull();
    expect(parseQuickCapture('10月复盘', TODAY).scheduledAt).toBeNull();
  });

  it('resolves default 7 fuzzy time slots, guards mid-sentence/compound false positives, and keeps explicit clock priority', () => {
    expect(parseQuickCapture('今天下午开会', TODAY)).toMatchObject({
      title: '开会',
      scheduledAt: '2026-12-11T14:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('明早交报告', TODAY)).toMatchObject({
      title: '交报告',
      scheduledAt: '2026-12-12T09:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('今晚看书', TODAY)).toMatchObject({
      title: '看书',
      scheduledAt: '2026-12-11T20:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('明天中午吃饭', TODAY)).toMatchObject({
      title: '吃饭',
      scheduledAt: '2026-12-12T12:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('后天傍晚跑步', TODAY)).toMatchObject({
      title: '跑步',
      scheduledAt: '2026-12-13T18:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('下午取快递', TODAY)).toMatchObject({
      title: '取快递',
      scheduledAt: '2026-12-11T14:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('每周五下午发周报', TODAY)).toMatchObject({
      title: '发周报',
      scheduledAt: '2026-12-11T14:00',
      scheduledHasTime: true,
    });
    // dawn defaults to null to avoid accidental late-night alarms
    expect(parseQuickCapture('今天凌晨上线', TODAY)).toMatchObject({
      title: '凌晨上线',
      scheduledAt: '2026-12-11',
      scheduledHasTime: false,
    });
    // Explicit clock time overrides fuzzy slot
    expect(parseQuickCapture('明早8点半开会', TODAY)).toMatchObject({
      title: '开会',
      scheduledAt: '2026-12-12T08:30',
      scheduledHasTime: true,
    });
    // False-positive guards
    expect(parseQuickCapture('下午茶预算', TODAY).scheduledAt).toBeNull();
    expect(parseQuickCapture('准备项目下午汇报材料', TODAY).scheduledAt).toBeNull();
    // Dismissing auto date keeps raw text
    expect(parseQuickCapture('今天下午开会', TODAY, { ignoreAutoDate: true })).toMatchObject({
      title: '今天下午开会',
      scheduledAt: null,
      scheduledHasTime: false,
    });
    // Explicit @ syntax also uses fuzzy slots
    expect(parseQuickCapture('开会 @明早', TODAY)).toMatchObject({
      title: '开会',
      scheduledAt: '2026-12-12T09:00',
      scheduledHasTime: true,
    });
    expect(parseQuickCapture('评审 @今天下午', TODAY)).toMatchObject({
      title: '评审',
      scheduledAt: '2026-12-11T14:00',
      scheduledHasTime: true,
    });
  });

  it('supports custom fuzzy time rules, overrides, toggle-off, and normalization limits', () => {
    const defaults = createDefaultFuzzyTimes();
    const customCfg = {
      enabled: true,
      slots: { ...defaults.slots, dawn: '06:00', afternoon: '15:00' },
      custom: [
        { keyword: '下班后', time: '18:30' },
        { keyword: '睡前', time: '22:30' },
        { keyword: '下午茶后', time: '15:30' },
        { keyword: 'eod', time: '17:45' },
      ],
    };
    expect(parseQuickCapture('今天凌晨上线', TODAY, { fuzzyTimes: customCfg })).toMatchObject({
      title: '上线',
      scheduledAt: '2026-12-11T06:00',
    });
    expect(parseQuickCapture('下班后买牛奶', TODAY, { fuzzyTimes: customCfg })).toMatchObject({
      title: '买牛奶',
      scheduledAt: '2026-12-11T18:30',
    });
    expect(parseQuickCapture('今晚睡前吃药', TODAY, { fuzzyTimes: customCfg })).toMatchObject({
      title: '吃药',
      scheduledAt: '2026-12-11T22:30',
    });
    expect(parseQuickCapture('明天下午茶后开会', TODAY, { fuzzyTimes: customCfg })).toMatchObject({
      title: '开会',
      scheduledAt: '2026-12-12T15:30',
    });
    expect(parseQuickCapture('查看geodesic笔记', TODAY, { fuzzyTimes: customCfg }).scheduledAt).toBeNull();
    expect(parseQuickCapture('提交周报 EOD', TODAY, { fuzzyTimes: customCfg })).toMatchObject({
      title: '提交周报',
      scheduledAt: '2026-12-11T17:45',
    });

    const disabled = { ...customCfg, enabled: false };
    expect(parseQuickCapture('今天下午开会', TODAY, { fuzzyTimes: disabled })).toMatchObject({
      title: '下午开会',
      scheduledAt: '2026-12-11',
      scheduledHasTime: false,
    });
    expect(parseQuickCapture('下班后买牛奶', TODAY, { fuzzyTimes: disabled }).scheduledAt).toBeNull();

    const normalized = normalizeFuzzyTimes({
      enabled: true,
      slots: { dawn: '05:45', morning: '', afternoon: '99:99' },
      custom: [
        { keyword: ' 下班后 ', time: '18:30' },
        { keyword: '下班后', time: '19:00' },
        { keyword: '坏时间', time: '25:00' },
        { keyword: '', time: '10:00' },
      ],
    });
    expect(normalized.slots.dawn).toBe('05:45');
    expect(normalized.slots.morning).toBeNull();
    expect(normalized.slots.afternoon).toBe('14:00');
    expect(normalized.custom).toEqual([{ keyword: '下班后', time: '18:30' }]);
  });
});

describe('abandoned status, deferTasks, purgeExpiredTrash, and task subtree templates', () => {
  it('separates abandoned counts, clears reminders, and excludes abandoned children from progress total', () => {
    const nextId = idGen();
    let s = createEmptyState();
    const p = createTask(s, { title: '发布', status: 'active', isList: true }, NOW, TODAY, nextId);
    s = p.state;
    const c1 = createTask(s, { title: '写说明', parentId: p.task!.id, status: 'active' }, NOW, TODAY, nextId);
    s = c1.state;
    const c2 = createTask(s, { title: '可选调研', parentId: p.task!.id, status: 'active', dueAt: '2026-12-09' }, NOW, TODAY, nextId);
    s = c2.state;
    s = setTaskAbandoned(s, c2.task!.id, true, NOW).state;

    const counts = countTasksByStatus(s.tasks);
    expect(counts.abandoned).toBe(1);
    expect(counts.done).toBe(0);
    expect(getTaskReminders(s.tasks[c2.task!.id]!, '09:00')).toEqual([]);

    const rows = projectTreeRows(s, {
      scope: 'active',
      rootId: null,
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: '2026-12-11T09:00',
    });
    const parentRow = rows.find((r) => r.kind === 'task' && r.task.id === p.task!.id)!;
    expect(parentRow.kind === 'task' ? parentRow.childTotal : -1).toBe(1);

    const restored = parseSnapshotToState(exportSnapshot(s, NOW));
    if (restored.ok) {
      expect(restored.state.tasks[c2.task!.id]!.status).toBe('abandoned');
    }
  });

  it('defers dated (preserving span/time) and undated tasks and purges only expired trash', () => {
    const nextId = idGen();
    let s = createEmptyState();
    const t1 = createTask(
      s,
      { title: '出差', status: 'active', scheduledAt: '2026-12-11T08:00', scheduledEndAt: '2026-12-13T18:00', scheduledHasTime: true, dueAt: '2026-12-13' },
      NOW,
      TODAY,
      nextId,
    );
    s = t1.state;
    const t2 = createTask(s, { title: '无日期', status: 'active' }, NOW, TODAY, nextId);
    s = t2.state;
    const deferred = deferTasks(s, [t1.task!.id, t2.task!.id], { kind: 'days', days: 2 }, NOW, TODAY);
    expect(deferred.count).toBe(2);
    expect(deferred.state.tasks[t1.task!.id]!.scheduledAt).toBe('2026-12-13T08:00');
    expect(deferred.state.tasks[t1.task!.id]!.scheduledEndAt).toBe('2026-12-15T18:00');
    expect(deferred.state.tasks[t1.task!.id]!.dueAt).toBe('2026-12-15');
    expect(deferred.state.tasks[t2.task!.id]!.dueAt).toBe('2026-12-13');

    const monday = deferTasks(s, [t1.task!.id], { kind: 'next-monday' }, NOW, TODAY);
    expect(monday.state.tasks[t1.task!.id]).toMatchObject({
      scheduledAt: '2026-12-14T08:00', scheduledEndAt: '2026-12-16T18:00', dueAt: '2026-12-16',
    });

    const oldDel = softDeleteTask(s, t1.task!.id, '2026-10-01T00:00:00.000Z');
    const mixedDel = softDeleteTask(oldDel, t2.task!.id, '2026-12-05T00:00:00.000Z');
    const kept = purgeExpiredTrash(mixedDel, NOW, 0);
    expect(kept.purgedCount).toBe(0);
    const purged = purgeExpiredTrash(mixedDel, NOW, 30);
    expect(purged.purgedCount).toBe(1);
    expect(purged.state.tasks[t1.task!.id]).toBeUndefined();
    expect(purged.state.tasks[t2.task!.id]).toBeDefined();
  });

  it('purges by each record’s own timestamp, keeping newer and malformed entries restorable', () => {
    const id = idGen();
    const parent = createTask(createEmptyState(), { title: 'Older' }, NOW, TODAY, id);
    const newer = createTask(parent.state, { title: 'Newer', parentId: parent.task!.id }, NOW, TODAY, id);
    const invalid = createTask(newer.state, { title: 'Invalid stamp', parentId: parent.task!.id }, NOW, TODAY, id);
    const mixed = softDeleteTask(
      softDeleteTask(softDeleteTask(invalid.state, newer.task!.id, NOW), invalid.task!.id, '2026-02-31T01:00:00.000Z'),
      parent.task!.id, '2026-10-01T00:00:00.000Z',
    );
    const result = purgeExpiredTrash(mixed, NOW, 30);
    expect(result.purgedCount).toBe(1);
    expect(result.state.tasks[parent.task!.id]).toBeUndefined();
    expect(result.state.tasks[invalid.task!.id]!.parentId).toBeNull();
    expect(result.state.tasks[newer.task!.id]).toMatchObject({ parentId: null, deletedAt: NOW });
    expect(restoreTask(result.state, newer.task!.id, NOW).tasks[newer.task!.id]).toMatchObject({
      parentId: null, deletedAt: null, title: 'Newer',
    });
  });

  it('extracts and instantiates a subtree template stripping deleted tags and completedCount', () => {
    const nextId = idGen();
    let s = createEmptyState();
    const tag = createTag(s, '差旅', '#2a6558', NOW, nextId);
    s = tag.state;
    const root = createTask(s, { title: '出差打包', status: 'active', isList: true, tagIds: [tag.tag!.id] }, NOW, TODAY, nextId);
    s = root.state;
    const child = createTask(
      s,
      {
        title: '带充电器',
        parentId: root.task!.id,
        status: 'active',
        recurrence: { freq: 'daily', interval: 1, completedCount: 4, basis: 'scheduled', resetChildrenOnRepeat: false },
      },
      NOW,
      TODAY,
      nextId,
    );
    s = child.state;
    const tpl = extractTaskTemplate(s, root.task!.id, '出差模板', NOW, 'tpl-1')!;
    expect(tpl.root.children).toHaveLength(1);
    expect(tpl.root.children[0]!.recurrence?.completedCount).toBeUndefined();

    // Soft-delete tag before instantiation
    s = { ...s, tags: { ...s.tags, [tag.tag!.id]: { ...s.tags[tag.tag!.id]!, deletedAt: NOW } } };
    const inst = instantiateTaskTemplate(s, tpl, { parentId: null, status: 'inbox' }, NOW, TODAY, nextId);
    expect(inst.count).toBe(2);
    expect(inst.rootId).not.toBe(root.task!.id);
    expect(inst.state.tasks[inst.rootId!]!.status).toBe('inbox');
    expect(inst.state.tasks[inst.rootId!]!.tagIds).toEqual([]);
  });

  it('preserves nested icon colors when extracting, normalizing, and applying a template', () => {
    const nextId = idGen();
    const parent = createTask(createEmptyState(), { title: 'Project', iconColor: '#cfaf40' }, NOW, TODAY, nextId);
    const child = createTask(parent.state, { title: 'Child', parentId: parent.task!.id, iconColor: '#482ffa' }, NOW, TODAY, nextId);
    const template = extractTaskTemplate(child.state, parent.task!.id, 'Colored template', NOW, 'tpl-colors')!;
    expect(template.root.iconColor).toBe('#CFAF40');
    expect(template.root.children[0]?.iconColor).toBe('#482FFA');

    const [normalized] = normalizeViewConfig({
      taskTemplates: [{
        ...template,
        root: {
          ...template.root,
          iconColor: '#cfaf40',
          children: [...template.root.children, { title: 'Legacy' }, { title: 'Invalid', iconColor: 'red' }, { title: 'Reset', iconColor: null }],
        },
      }],
    }).taskTemplates;
    const { state, rootId } = instantiateTaskTemplate(createEmptyState(), normalized!, { parentId: null, status: 'active' }, NOW, TODAY, nextId);
    expect(state.tasks[rootId!]?.iconColor).toBe('#CFAF40');
    expect(Object.fromEntries(Object.values(state.tasks).filter((t) => t.parentId === rootId).map((t) => [t.title, t.iconColor]))).toStrictEqual({
      Child: '#482FFA', Legacy: undefined, Invalid: undefined, Reset: null,
    });
  });
});

describe('ICS TZID aliases, EXDATE, BYSETPOS, and read-only overlay expansion', () => {
  it('maps Outlook Windows timezone IDs to IANA zones and expands recurring overlay honoring EXDATE and CANCELLED override', () => {
    expect(resolveIcsTimeZone('"China Standard Time"')).toBe('Asia/Shanghai');
    expect(resolveIcsTimeZone('Eastern Standard Time')).toBe('America/New_York');
    expect(resolveIcsTimeZone('Not/A_Zone')).toBeNull();

    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:series-1@outlook.com',
      'SUMMARY:站会',
      'DTSTART;VALUE=DATE:20261214',
      'DTEND;VALUE=DATE:20261215',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE;VALUE=DATE:20261215',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:series-1@outlook.com',
      'RECURRENCE-ID;VALUE=DATE:20261216',
      'STATUS:CANCELLED',
      'SUMMARY:站会',
      'DTSTART;VALUE=DATE:20261216',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:month-end@outlook.com',
      'SUMMARY:月末结算',
      'DTSTART;VALUE=DATE:20261030',
      'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const events = parseIcsOverlayEvents(raw, { id: 'sub-1', name: 'Outlook', color: '#2b5f8a' }, '2026-10-01', '2026-12-31');
    const standups = events.filter((e) => e.title === '站会').map((e) => e.startYmd);
    expect(standups).toEqual(['2026-12-14', '2026-12-17']);
    const monthEnds = events.filter((e) => e.title === '月末结算').map((e) => e.startYmd);
    expect(monthEnds).toEqual(['2026-10-30', '2026-11-30', '2026-12-31']);
  });
});
