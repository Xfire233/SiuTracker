import { describe, expect, it } from 'vitest';
import {
  createEmptyState,
  createTask,
  listUpcomingReminders,
  projectCalendarPushItems,
  projectWidgetSummary,
  scanReminderWindow,
  softDeleteTask,
  toggleTaskDone,
  updateTask,
} from '../index';

const NOW_ISO = '2026-12-10T08:00:00.000Z';
const TODAY = '2026-12-10';

describe('M3b core projections (reminders, calendar push, widget summary)', () => {
  it('lists upcoming reminders sorted earliest-first and enforces limit', () => {
    let state = createEmptyState();
    const r1 = createTask(state, { title: '晚间提醒', status: 'active', dueAt: '2026-12-10T20:00', dueHasTime: true }, NOW_ISO, TODAY, () => 't-late');
    state = r1.state;
    const r2 = createTask(state, { title: '早间提醒', status: 'active', dueAt: '2026-12-10T09:30', dueHasTime: true }, NOW_ISO, TODAY, () => 't-early');
    state = r2.state;
    const r3 = createTask(state, { title: '纯日期提醒', status: 'active', dueAt: '2026-12-11', dueHasTime: false }, NOW_ISO, TODAY, () => 't-date');
    state = r3.state;
    const rPast = createTask(state, { title: '已过期', status: 'active', dueAt: '2026-12-09T09:00', dueHasTime: true }, NOW_ISO, TODAY, () => 't-past');
    state = rPast.state;

    const nowMs = new Date(2026, 11, 10, 8, 0, 0, 0).getTime();
    const top2 = listUpcomingReminders(state.tasks, '09:00', nowMs, 2);
    expect(top2.map((x) => x.taskId)).toEqual(['t-early', 't-late']);

    const withoutDefault = listUpcomingReminders(state.tasks, null, nowMs, 10);
    expect(withoutDefault.map((x) => x.taskId)).toEqual(['t-early', 't-late']);

    const withDefault = listUpcomingReminders(state.tasks, '09:00', nowMs, 10);
    expect(withDefault.map((x) => x.taskId)).toEqual(['t-early', 't-late', 't-date']);
  });

  it('delivers snooze once, suppresses offsets through it and keeps the next deadline', () => {
    const { state } = createTask(createEmptyState(), {
      title: '多次提醒', status: 'active', dueAt: `${TODAY}T10:00`, dueHasTime: true,
      reminderOffsets: [0, 15, 30, 60], snoozedUntil: `${TODAY}T09:30`,
    }, NOW_ISO, TODAY, () => 'alarm');
    const at = (minutes: number) => new Date(2026, 11, 10, 9, minutes).getTime();
    const first = scanReminderWindow(state.tasks, null, at(-1), at(30));
    expect(first.due.map((item) => [item.fireAtMs, item.isSnooze])).toEqual([[at(30), true]]);
    expect(first.next?.fireAtMs).toBe(at(45));
    const afterResume = scanReminderWindow(state.tasks, null, at(30), at(65));
    expect(afterResume.due.map((item) => item.fireAtMs)).toEqual([at(45), at(60)]);
    expect(afterResume.next).toBeNull();
    const done = toggleTaskDone(state, 'alarm', NOW_ISO, TODAY).state;
    expect(scanReminderWindow(done.tasks, null, at(0), at(35))).toEqual({ due: [], next: null });
  });

  it('pushes only remaining occurrences and never invents excluded future events', () => {
    const { state } = createTask(createEmptyState(), {
      title: '每日复盘', status: 'active', scheduledAt: `${TODAY}T23:30`, scheduledHasTime: true,
      recurrence: { freq: 'daily', interval: 1, basis: 'scheduled', maxCount: 3, resetChildrenOnRepeat: false },
    }, NOW_ISO, TODAY, () => 'daily');
    const advanced = toggleTaskDone(state, 'daily', NOW_ISO, TODAY).state;
    expect(projectCalendarPushItems(advanced.tasks)[0]).toMatchObject({
      startYmd: '2026-12-11', endYmd: '2026-12-12', endTimeHm: '00:30', rrule: 'FREQ=DAILY;COUNT=2',
    });
    const skipped = updateTask(advanced, 'daily', {
      recurrence: { ...advanced.tasks.daily!.recurrence!, skipDates: ['2026-12-12'] },
    }, NOW_ISO, TODAY);
    expect(projectCalendarPushItems(skipped.tasks)[0]?.rrule).toBeNull();
  });

  it('updates syncToDeviceCalendar via updateTask cleanly', () => {
    let state = createEmptyState();
    state = createTask(state, { title: '报销截止', status: 'active', dueAt: '2026-12-12', dueHasTime: false }, NOW_ISO, TODAY, () => 't1').state;
    expect(state.tasks.t1?.syncToDeviceCalendar).toBeUndefined();

    state = updateTask(state, 't1', { syncToDeviceCalendar: true }, NOW_ISO, TODAY);
    expect(state.tasks.t1?.syncToDeviceCalendar).toBe(true);

    state = updateTask(state, 't1', { syncToDeviceCalendar: false }, NOW_ISO, TODAY);
    expect(state.tasks.t1?.syncToDeviceCalendar).toBeUndefined();
  });

  it('projects scheduled and explicitly opted-in due tasks for one-way Android CalendarContract push', () => {
    let state = createEmptyState();
    state = createTask(
      state,
      {
        title: '双日出差',
        note: '带充电器',
        status: 'active',
        scheduledAt: '2026-12-12',
        scheduledEndAt: '2026-12-13',
        scheduledHasTime: false,
      },
      NOW_ISO,
      TODAY,
      () => 't-allday',
    ).state;
    state = createTask(
      state,
      {
        title: '周会',
        status: 'active',
        scheduledAt: '2026-12-14T10:00',
        scheduledEndAt: '2026-12-14T11:30',
        scheduledHasTime: true,
        recurrence: { freq: 'weekly', interval: 1, weekdays: [1], basis: 'scheduled', resetChildrenOnRepeat: false },
      },
      NOW_ISO,
      TODAY,
      () => 't-recur-sched',
    ).state;
    state = createTask(
      state,
      {
        title: '换滤芯',
        status: 'active',
        scheduledAt: '2026-12-15T18:00',
        scheduledHasTime: true,
        recurrence: { freq: 'interval_days', interval: 30, basis: 'completion', resetChildrenOnRepeat: false },
      },
      NOW_ISO,
      TODAY,
      () => 't-recur-comp',
    ).state;
    state = createTask(
      state,
      { title: '普通截止不推', status: 'active', dueAt: '2026-12-16', dueHasTime: false },
      NOW_ISO,
      TODAY,
      () => 't-due-skip',
    ).state;
    state = createTask(
      state,
      { title: '勾选截止推送', status: 'active', dueAt: '2026-12-17T14:00', dueHasTime: true },
      NOW_ISO,
      TODAY,
      () => 't-due-optin',
    ).state;
    state = updateTask(state, 't-due-optin', { syncToDeviceCalendar: true }, NOW_ISO, TODAY);
    state = createTask(state, { title: '已完成', status: 'active', scheduledAt: '2026-12-11', scheduledHasTime: false }, NOW_ISO, TODAY, () => 't-done').state;
    state = toggleTaskDone(state, 't-done', NOW_ISO, TODAY).state;
    state = createTask(state, { title: '已删除', status: 'active', scheduledAt: '2026-12-11', scheduledHasTime: false }, NOW_ISO, TODAY, () => 't-del').state;
    state = softDeleteTask(state, 't-del', NOW_ISO);

    const items = projectCalendarPushItems(state.tasks);
    expect(items.map((i) => i.taskId)).toEqual(['t-allday', 't-due-optin', 't-recur-comp', 't-recur-sched']);

    const allday = items.find((i) => i.taskId === 't-allday')!;
    expect(allday.allDay).toBe(true);
    expect(allday.startYmd).toBe('2026-12-12');
    expect(allday.endExclusiveYmd).toBe('2026-12-14');
    expect(allday.durationIso).toBe('P2D');
    expect(allday.rrule).toBeNull();

    const recurSched = items.find((i) => i.taskId === 't-recur-sched')!;
    expect(recurSched.allDay).toBe(false);
    expect(recurSched.durationIso).toBe('PT5400S');
    expect(recurSched.rrule).toBe('FREQ=WEEKLY;BYDAY=MO');

    const recurComp = items.find((i) => i.taskId === 't-recur-comp')!;
    expect(recurComp.endTimeHm).toBe('19:00');
    expect(recurComp.durationIso).toBe('PT3600S');
    expect(recurComp.rrule).toBeNull();

    const optin = items.find((i) => i.taskId === 't-due-optin')!;
    expect(optin.startTimeHm).toBe('14:00');
    expect(optin.endTimeHm).toBe('15:00');

    // Fingerprint changes when title mutates.
    const renamed = updateTask(state, 't-allday', { title: '双日出差（改）' }, NOW_ISO, TODAY);
    const alldayRenamed = projectCalendarPushItems(renamed.tasks).find((i) => i.taskId === 't-allday')!;
    expect(alldayRenamed.fingerprint).not.toBe(allday.fingerprint);
  });

  it('builds widget summary prioritizing focused tasks, then pinned roots, then active roots', () => {
    let state = createEmptyState();
    state = createTask(state, { title: '收集箱想法', status: 'inbox' }, NOW_ISO, TODAY, () => 'i1').state;
    state = createTask(state, { title: '普通根项', status: 'active' }, NOW_ISO, TODAY, () => 'a1').state;
    state = createTask(state, { title: '置顶根项', status: 'active', isPinned: true }, NOW_ISO, TODAY, () => 'p1').state;
    state = createTask(state, { title: '焦点延续', status: 'active', isFocused: true, dueAt: '2026-12-10T16:00', dueHasTime: true }, NOW_ISO, TODAY, () => 'f1').state;
    state = updateTask(state, 'f1', { focusedDate: '2026-12-09' }, NOW_ISO, TODAY);

    const summary = projectWidgetSummary(state, TODAY, 5);
    expect(summary.focusCount).toBe(1);
    expect(summary.inboxCount).toBe(1);
    expect(summary.items.map((x) => x.id)).toEqual(['f1', 'p1', 'a1']);
    expect(summary.items[0]?.meta).toBe('延续 · 今天 16:00');

    const limited = projectWidgetSummary(state, TODAY, 1);
    expect(limited.items.map((row) => row.id)).toEqual(['f1']);
    expect(limited.inboxCount).toBe(1);
    const done = toggleTaskDone(state, 'f1', NOW_ISO, TODAY).state;
    const removed = softDeleteTask(done, 'p1', NOW_ISO);
    expect(projectWidgetSummary(removed, TODAY, 1).items.map((row) => row.id)).toEqual(['a1']);
  });
});
