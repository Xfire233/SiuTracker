import {
  addDaysYmd,
  buildYmd,
  daysInMonth,
  diffDaysYmd,
  parseYmd,
  shiftLocalValueByDays,
  startOfWeekYmd,
  weekdayOfYmd,
} from './time';
import type { RecurrenceRule, Task } from './types';

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'] as const;

export function addMonthsClamped(baseYmd: string, deltaMonths: number, anchorDay?: number): string {
  const parts = parseYmd(baseYmd);
  if (!parts) return baseYmd.slice(0, 10);
  const targetAnchor = Math.max(1, Math.min(31, anchorDay ?? parts.day));
  const zeroMonth = parts.year * 12 + (parts.month - 1) + deltaMonths;
  const nextYear = Math.floor(zeroMonth / 12);
  const nextMonth = (zeroMonth % 12 + 12) % 12 + 1;
  const clampedDay = Math.min(targetAnchor, daysInMonth(nextYear, nextMonth));
  return buildYmd(nextYear, nextMonth, clampedDay);
}

function advanceWeekly(baseYmd: string, interval: number, weekdays?: readonly number[]): string {
  const stepWeeks = Math.max(1, Math.floor(interval));
  if (!weekdays || weekdays.length === 0) {
    return addDaysYmd(baseYmd, stepWeeks * 7);
  }
  const uniqueDays = [...new Set(weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  if (uniqueDays.length === 0) {
    return addDaysYmd(baseYmd, stepWeeks * 7);
  }
  // Order weekdays Monday (1) .. Saturday (6), Sunday (0) matching Monday-start weeks.
  const monRank = (d: number) => (d === 0 ? 7 : d);
  uniqueDays.sort((a, b) => monRank(a) - monRank(b));

  const currentRank = monRank(weekdayOfYmd(baseYmd));
  const weekStart = startOfWeekYmd(baseYmd);
  const laterThisWeek = uniqueDays.find((d) => monRank(d) > currentRank);
  if (laterThisWeek !== undefined) {
    return addDaysYmd(weekStart, monRank(laterThisWeek) - 1);
  }
  const nextCycleStart = addDaysYmd(weekStart, stepWeeks * 7);
  return addDaysYmd(nextCycleStart, monRank(uniqueDays[0]!) - 1);
}

export function advanceDateByRule(baseYmd: string, rule: RecurrenceRule): string {
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  if (rule.freq === 'daily' || rule.freq === 'interval_days') {
    return addDaysYmd(baseYmd, interval);
  }
  if (rule.freq === 'weekly') {
    return advanceWeekly(baseYmd, interval, rule.weekdays);
  }
  return addMonthsClamped(baseYmd, interval, rule.anchorDay);
}

export interface NextOccurrence {
  scheduledAt: string | null;
  scheduledEndAt: string | null;
  dueAt: string | null;
  anchorDay?: number;
  primaryNextYmd: string;
}

export function computeNextOccurrence(task: Task, rule: RecurrenceRule, todayYmd: string): NextOccurrence {
  const currentPrimaryYmd =
    task.scheduledAt !== null
      ? task.scheduledAt.slice(0, 10)
      : task.dueAt !== null
        ? task.dueAt.slice(0, 10)
        : todayYmd;

  const anchorDay =
    rule.freq === 'monthly'
      ? (rule.anchorDay ?? parseYmd(currentPrimaryYmd)?.day ?? parseYmd(todayYmd)?.day)
      : rule.anchorDay;

  const baseYmd = rule.basis === 'completion' ? todayYmd : currentPrimaryYmd;
  const nextPrimaryYmd = advanceDateByRule(baseYmd, { ...rule, anchorDay });
  const deltaDays = diffDaysYmd(currentPrimaryYmd, nextPrimaryYmd);

  if (task.scheduledAt !== null) {
    return {
      scheduledAt: shiftLocalValueByDays(task.scheduledAt, task.scheduledHasTime, deltaDays),
      scheduledEndAt: task.scheduledEndAt
        ? shiftLocalValueByDays(task.scheduledEndAt, task.scheduledHasTime, deltaDays)
        : null,
      dueAt: task.dueAt ? shiftLocalValueByDays(task.dueAt, task.dueHasTime, deltaDays) : null,
      anchorDay,
      primaryNextYmd: nextPrimaryYmd,
    };
  }

  if (task.dueAt !== null) {
    return {
      scheduledAt: null,
      scheduledEndAt: null,
      dueAt: shiftLocalValueByDays(task.dueAt, task.dueHasTime, deltaDays),
      anchorDay,
      primaryNextYmd: nextPrimaryYmd,
    };
  }

  return {
    scheduledAt: nextPrimaryYmd,
    scheduledEndAt: null,
    dueAt: null,
    anchorDay,
    primaryNextYmd: nextPrimaryYmd,
  };
}

export function formatRecurrenceLabel(rule: RecurrenceRule): string {
  const n = Math.max(1, Math.floor(rule.interval || 1));
  let base: string;
  if (rule.freq === 'daily' || rule.freq === 'interval_days') {
    base = n === 1 ? '每天' : `每 ${n} 天`;
  } else if (rule.freq === 'weekly') {
    const prefix = n === 1 ? '每周' : `每 ${n} 周`;
    if (rule.weekdays && rule.weekdays.length > 0) {
      const monRank = (d: number) => (d === 0 ? 7 : d);
      const labels = [...new Set(rule.weekdays)]
        .filter((d) => d >= 0 && d <= 6)
        .sort((a, b) => monRank(a) - monRank(b))
        .map((d) => WEEKDAY_NAMES[d]!);
      base = `${prefix}${labels.join('、')}`;
    } else {
      base = prefix;
    }
  } else {
    const prefix = n === 1 ? '每月' : `每 ${n} 月`;
    base = rule.anchorDay ? `${prefix} ${rule.anchorDay} 日` : prefix;
  }
  return rule.basis === 'completion' ? `${base}（完成后顺延）` : base;
}
