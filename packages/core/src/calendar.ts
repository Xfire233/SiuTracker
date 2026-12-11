import { resolveEffectivePriority } from './priority';
import { buildTreeIndex, makeTaskRow, sortUndoneSiblings } from './project';
import { addMonthsClamped } from './recurrence';
import {
  addDaysYmd,
  buildYmd,
  combineDateAndTime,
  daysInMonth,
  diffDaysYmd,
  extractTimeHm,
  isDueOverdue,
  parseYmd,
  resolveDue,
  shiftLocalValueByDays,
  startOfWeekYmd,
  weekdayOfYmd,
} from './time';
import { isTaskClosed, updateTask } from './tree';
import type {
  AppState,
  CalendarDay,
  CalendarEntry,
  CalendarEntryKind,
  CalendarMode,
  CalendarProjection,
  Task,
} from './types';

export interface ProjectCalendarOptions {
  mode: CalendarMode;
  anchorYmd: string;
  todayYmd: string;
  nowLocalIso: string;
  showCompleted: boolean;
  agendaDays?: number;
  matchesTask?: (task: Task) => boolean;
}

function buildRange(mode: CalendarMode, anchorYmd: string, agendaDays: number): {
  dates: string[];
  currentMonth: number;
  rangeLabel: string;
} {
  const parsed = parseYmd(anchorYmd) ?? { year: 2026, month: 1, day: 1 };

  if (mode === 'day') {
    return {
      dates: [anchorYmd],
      currentMonth: parsed.month,
      rangeLabel: `${parsed.year}年${parsed.month}月${parsed.day}日`,
    };
  }

  if (mode === 'week') {
    const start = startOfWeekYmd(anchorYmd);
    const dates = Array.from({ length: 7 }, (_, i) => addDaysYmd(start, i));
    const end = parseYmd(dates[6]!)!;
    const sp = parseYmd(start)!;
    const rangeLabel =
      sp.month === end.month
        ? `${sp.year}年${sp.month}月${sp.day}日 – ${end.day}日`
        : `${sp.year}年${sp.month}月${sp.day}日 – ${end.month}月${end.day}日`;
    return { dates, currentMonth: parsed.month, rangeLabel };
  }

  if (mode === 'agenda') {
    const count = Math.max(1, agendaDays);
    const dates = Array.from({ length: count }, (_, i) => addDaysYmd(anchorYmd, i));
    const end = parseYmd(dates[dates.length - 1]!)!;
    return {
      dates,
      currentMonth: parsed.month,
      rangeLabel: `${parsed.month}月${parsed.day}日 起 ${count} 天（至 ${end.month}月${end.day}日）`,
    };
  }

  // Month view (Monday-start rows covering every day of anchor month).
  const firstOfMonth = buildYmd(parsed.year, parsed.month, 1);
  const lastOfMonth = buildYmd(parsed.year, parsed.month, daysInMonth(parsed.year, parsed.month));
  const gridStart = startOfWeekYmd(firstOfMonth);
  const endDow = weekdayOfYmd(lastOfMonth);
  const trailing = endDow === 0 ? 0 : 7 - endDow;
  const totalDays = diffDaysYmd(gridStart, lastOfMonth) + 1 + trailing;
  const dates = Array.from({ length: totalDays }, (_, i) => addDaysYmd(gridStart, i));
  return {
    dates,
    currentMonth: parsed.month,
    rangeLabel: `${parsed.year}年${parsed.month}月`,
  };
}

export function shiftCalendarAnchor(anchorYmd: string, mode: CalendarMode, direction: -1 | 1): string {
  if (mode === 'month') return addMonthsClamped(anchorYmd, direction, 1);
  if (mode === 'week') return addDaysYmd(anchorYmd, direction * 7);
  if (mode === 'agenda') return addDaysYmd(anchorYmd, direction * 14);
  return addDaysYmd(anchorYmd, direction);
}

export function projectCalendar(state: AppState, options: ProjectCalendarOptions): CalendarProjection {
  const { dates, currentMonth, rangeLabel } = buildRange(
    options.mode,
    options.anchorYmd,
    options.agendaDays ?? 14,
  );
  const entriesByDate = new Map<string, CalendarEntry[]>();
  for (const ymd of dates) entriesByDate.set(ymd, []);

  const unscheduledTasks = [];
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null || task.status === 'inbox') continue;
    if (!options.showCompleted && isTaskClosed(task.status)) continue;
    if (options.matchesTask && !options.matchesTask(task)) continue;

    const prio = resolveEffectivePriority(task.id, state.tasks);
    const effectiveDue = resolveDue(task);
    const overdue = !isTaskClosed(task.status) && isDueOverdue(effectiveDue, options.todayYmd, options.nowLocalIso);

    const schedYmd = task.scheduledAt ? task.scheduledAt.slice(0, 10) : null;
    const explicitDueYmd = task.dueAt ? task.dueAt.slice(0, 10) : null;

    if (schedYmd === null && explicitDueYmd === null) {
      if (!isTaskClosed(task.status)) unscheduledTasks.push(task);
      continue;
    }

    const primaryYmd = schedYmd ?? explicitDueYmd!;
    const primaryBucket = entriesByDate.get(primaryYmd);
    if (primaryBucket) {
      const hasTime = schedYmd !== null ? task.scheduledHasTime : task.dueHasTime;
      const startVal = schedYmd !== null ? task.scheduledAt : task.dueAt;
      primaryBucket.push({
        key: `primary:${task.id}:${primaryYmd}`,
        task,
        dateYmd: primaryYmd,
        kind: 'primary',
        hasTime,
        timeLabel: extractTimeHm(startVal, hasTime),
        endTimeLabel: schedYmd !== null ? extractTimeHm(task.scheduledEndAt, task.scheduledHasTime) : null,
        overdue,
        effectivePriority: prio.value,
        priorityInherited: prio.inherited,
        effectiveDue,
        sameDayExplicitDue: schedYmd !== null && explicitDueYmd === schedYmd,
      });
    }

    // When both scheduledAt and explicit dueAt exist on distinct days, pin a due-marker on dueAt day.
    if (schedYmd !== null && explicitDueYmd !== null && explicitDueYmd !== schedYmd) {
      const dueBucket = entriesByDate.get(explicitDueYmd);
      if (dueBucket) {
        dueBucket.push({
          key: `due:${task.id}:${explicitDueYmd}`,
          task,
          dateYmd: explicitDueYmd,
          kind: 'due-marker',
          hasTime: task.dueHasTime,
          timeLabel: extractTimeHm(task.dueAt, task.dueHasTime),
          endTimeLabel: null,
          overdue,
          effectivePriority: prio.value,
          priorityInherited: prio.inherited,
          effectiveDue,
          sameDayExplicitDue: false,
        });
      }
    }
  }

  const compareEntry = (a: CalendarEntry, b: CalendarEntry): number => {
    if (isTaskClosed(a.task.status) !== isTaskClosed(b.task.status)) {
      return isTaskClosed(a.task.status) ? 1 : -1;
    }
    if (a.hasTime !== b.hasTime) return a.hasTime ? 1 : -1;
    if (a.timeLabel && b.timeLabel && a.timeLabel !== b.timeLabel) {
      return a.timeLabel.localeCompare(b.timeLabel);
    }
    if (a.kind !== b.kind) return a.kind === 'primary' ? -1 : 1;
    return a.task.order - b.task.order || a.task.id.localeCompare(b.task.id);
  };

  const days: CalendarDay[] = dates.map((ymd) => {
    const p = parseYmd(ymd)!;
    const list = entriesByDate.get(ymd) ?? [];
    list.sort(compareEntry);
    return {
      ymd,
      dayOfMonth: p.day,
      weekday: weekdayOfYmd(ymd),
      inCurrentMonth: p.month === currentMonth,
      isToday: ymd === options.todayYmd,
      entries: list,
    };
  });

  const index = buildTreeIndex(state.tasks);
  const unscheduled = sortUndoneSiblings(unscheduledTasks, state.viewConfig.defaultSort, state.tasks).map(
    (task) =>
      makeTaskRow(
        task,
        'cal-unsched:',
        0,
        false,
        false,
        true,
        state.viewConfig.defaultSort,
        index,
        state.tasks,
        options.todayYmd,
        options.nowLocalIso,
      ),
  );

  return {
    mode: options.mode,
    anchorYmd: options.anchorYmd,
    rangeLabel,
    days,
    unscheduled,
  };
}

/**
 * Primary calendar entry drops update Scheduled Time (preserving time-of-day and span duration).
 * Due-marker drops update only Due Time without mutating Scheduled Time.
 */
export function rescheduleCalendarEntry(
  state: AppState,
  taskId: string,
  entryKind: CalendarEntryKind,
  targetYmd: string,
  now: string,
  todayYmd: string,
): AppState {
  const task = state.tasks[taskId];
  if (!task || task.deletedAt !== null) return state;

  if (entryKind === 'due-marker') {
    const timeHm = extractTimeHm(task.dueAt, task.dueHasTime);
    return updateTask(
      state,
      task.id,
      { dueAt: combineDateAndTime(targetYmd, timeHm), dueHasTime: timeHm !== null, clearDue: false },
      now,
      todayYmd,
    );
  }

  if (task.scheduledAt !== null) {
    const delta = diffDaysYmd(task.scheduledAt.slice(0, 10), targetYmd);
    if (delta === 0) return state;
    return updateTask(
      state,
      task.id,
      {
        scheduledAt: shiftLocalValueByDays(task.scheduledAt, task.scheduledHasTime, delta),
        scheduledEndAt: task.scheduledEndAt
          ? shiftLocalValueByDays(task.scheduledEndAt, task.scheduledHasTime, delta)
          : null,
      },
      now,
      todayYmd,
    );
  }

  return updateTask(
    state,
    task.id,
    { scheduledAt: targetYmd, scheduledEndAt: null, scheduledHasTime: false },
    now,
    todayYmd,
  );
}
