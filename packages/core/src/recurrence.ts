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
import type { RecurrenceHolidayMode, RecurrenceRule, Task } from './types';

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'] as const;
const LUNAR_MONTH_LABELS = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'] as const;
const LUNAR_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;

const monRank = (d: number): number => (d === 0 ? 7 : d);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SKIP_SEARCH_STEPS = 732;

export const CN_HOLIDAY_YEARS = [2026, 2027] as const;

function expandYmdRanges(ranges: readonly (readonly [string, string])[]): Set<string> {
  const set = new Set<string>();
  for (const [start, end] of ranges) {
    let cur = start;
    while (cur <= end) {
      set.add(cur);
      cur = addDaysYmd(cur, 1);
    }
  }
  return set;
}

// 2026 (国办发明电〔2025〕7号) & 2027 (国办发明电〔2026〕10号)
const CN_STATUTORY_HOLIDAYS = expandYmdRanges([
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  ['2027-01-01', '2027-01-03'],
  ['2027-02-05', '2027-02-13'],
  ['2027-04-03', '2027-04-05'],
  ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'],
  ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
]);

const CN_MAKEUP_WORKDAYS = new Set<string>([
  '2026-01-04',
  '2026-02-14',
  '2026-02-28',
  '2026-05-09',
  '2026-09-20',
  '2026-10-10',
  '2027-01-31',
  '2027-02-14',
  '2027-05-08',
  '2027-09-26',
  '2027-10-09',
]);

const COVERED_CN_HOLIDAY_YEARS = new Set<number>(CN_HOLIDAY_YEARS);

export function isCnWorkday(ymd: string): boolean {
  const dayYmd = ymd.slice(0, 10);
  const parsed = parseYmd(dayYmd);
  if (!parsed) return false;
  if (COVERED_CN_HOLIDAY_YEARS.has(parsed.year)) {
    if (CN_MAKEUP_WORKDAYS.has(dayYmd)) return true;
    if (CN_STATUTORY_HOLIDAYS.has(dayYmd)) return false;
  }
  const wd = weekdayOfYmd(dayYmd);
  return wd >= 1 && wd <= 5;
}

export function isCnHoliday(ymd: string): boolean {
  const dayYmd = ymd.slice(0, 10);
  if (!parseYmd(dayYmd)) return false;
  return !isCnWorkday(dayYmd);
}

export interface LunarDateParts {
  lunarYear: number;
  month: number;
  day: number;
  isLeap: boolean;
}

let cachedChineseFormatter: Intl.DateTimeFormat | null | undefined;

function getChineseFormatter(): Intl.DateTimeFormat | null {
  if (cachedChineseFormatter !== undefined) return cachedChineseFormatter;
  try {
    cachedChineseFormatter = new Intl.DateTimeFormat('en-u-ca-chinese', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
  } catch {
    cachedChineseFormatter = null;
  }
  return cachedChineseFormatter;
}

export function getLunarDateParts(ymd: string): LunarDateParts | null {
  const parsed = parseYmd(ymd.slice(0, 10));
  if (!parsed) return null;
  const fmt = getChineseFormatter();
  if (!fmt) return null;
  try {
    const parts = fmt.formatToParts(new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12)));
    let monthRaw = '';
    let dayRaw = '';
    let yearRaw = '';
    for (const part of parts) {
      if (part.type === 'month') monthRaw = part.value;
      else if (part.type === 'day') dayRaw = part.value;
      else if ((part.type as string) === 'relatedYear') yearRaw = part.value;
      else if (part.type === 'year' && !yearRaw) yearRaw = part.value;
    }
    const mMatch = /^(\d+)(bis)?$/i.exec(monthRaw.trim());
    if (!mMatch) return null;
    const month = Number(mMatch[1]);
    const isLeap = Boolean(mMatch[2]);
    const day = Number(dayRaw.trim());
    const lunarYear = Number(yearRaw.trim());
    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(day) ||
      day < 1 ||
      day > 30 ||
      !Number.isInteger(lunarYear)
    ) {
      return null;
    }
    return { lunarYear, month, day, isLeap };
  } catch {
    return null;
  }
}

function findLunarDateInYear(targetLunarYear: number, month: number, day: number, isLeap: boolean): string | null {
  const scanStart = buildYmd(targetLunarYear, 1, 15);
  let exact29: string | null = null;
  let nonLeapExact: string | null = null;
  let nonLeap29: string | null = null;
  let seenTargetYear = false;

  for (let offset = 0; offset < 425; offset += 1) {
    const curYmd = addDaysYmd(scanStart, offset);
    const parts = getLunarDateParts(curYmd);
    if (!parts) return null;
    if (parts.lunarYear === targetLunarYear) {
      seenTargetYear = true;
      if (parts.month === month) {
        if (parts.isLeap === isLeap) {
          if (parts.day === day) return curYmd;
          if (day === 30 && parts.day === 29) exact29 = curYmd;
        } else if (isLeap && !parts.isLeap) {
          if (parts.day === day) nonLeapExact = curYmd;
          if (day === 30 && parts.day === 29) nonLeap29 = curYmd;
        }
      }
    } else if (seenTargetYear && parts.lunarYear > targetLunarYear) {
      break;
    }
  }
  return exact29 ?? nonLeapExact ?? nonLeap29;
}

export function findNextLunarDate(
  afterYmd: string,
  month: number,
  day: number,
  isLeap: boolean,
  freq: 'yearly' | 'monthly',
  interval: number,
  inclusive = false,
): string {
  const baseYmd = afterYmd.slice(0, 10);
  const stepInterval = Math.max(1, Math.min(365, Math.floor(interval || 1)));
  const targetMonth = Math.max(1, Math.min(12, Math.trunc(month)));
  const targetDay = Math.max(1, Math.min(30, Math.trunc(day)));
  const afterLunar = getLunarDateParts(baseYmd);
  if (!afterLunar) {
    return inclusive ? baseYmd : addMonthsClamped(baseYmd, freq === 'yearly' ? stepInterval * 12 : stepInterval, targetDay);
  }

  if (freq === 'yearly') {
    let targetYear = inclusive ? afterLunar.lunarYear : afterLunar.lunarYear + stepInterval;
    let found = findLunarDateInYear(targetYear, targetMonth, targetDay, isLeap);
    if (inclusive && (!found || found < baseYmd)) {
      targetYear = afterLunar.lunarYear + stepInterval;
      found = findLunarDateInYear(targetYear, targetMonth, targetDay, isLeap);
    }
    return found ?? addMonthsClamped(baseYmd, stepInterval * 12, targetDay);
  }

  if (inclusive && afterLunar.day === targetDay) {
    return baseYmd;
  }

  const limit = Math.max(400, stepInterval * 35);
  let transitions = 0;
  let prev = afterLunar;
  let prevDay29Ymd: string | null = inclusive && afterLunar.day === 29 && targetDay === 30 ? baseYmd : null;

  for (let offset = 1; offset <= limit; offset += 1) {
    const curYmd = addDaysYmd(baseYmd, offset);
    const cur = getLunarDateParts(curYmd);
    if (!cur) break;
    const changedMonth = cur.lunarYear !== prev.lunarYear || cur.month !== prev.month || cur.isLeap !== prev.isLeap;
    if (changedMonth) {
      if (prevDay29Ymd !== null && (transitions === stepInterval || (inclusive && transitions === 0))) {
        return prevDay29Ymd;
      }
      transitions += 1;
      prevDay29Ymd = null;
    }
    if (transitions === stepInterval || (inclusive && transitions === 0 && cur.day >= afterLunar.day)) {
      if (cur.day === targetDay) return curYmd;
      if (targetDay === 30 && cur.day === 29) prevDay29Ymd = curYmd;
    }
    prev = cur;
  }
  return prevDay29Ymd ?? addMonthsClamped(baseYmd, stepInterval, targetDay);
}

export function nthWeekdayOfMonth(
  year: number,
  month1To12: number,
  week: 1 | 2 | 3 | 4 | -1,
  weekday: number,
): string {
  const targetWd = ((Math.trunc(weekday) % 7) + 7) % 7;
  const totalDays = daysInMonth(year, month1To12);
  if (week === -1) {
    const lastWd = weekdayOfYmd(buildYmd(year, month1To12, totalDays));
    const back = (lastWd - targetWd + 7) % 7;
    return buildYmd(year, month1To12, totalDays - back);
  }
  const firstWd = weekdayOfYmd(buildYmd(year, month1To12, 1));
  const offset = (targetWd - firstWd + 7) % 7;
  const day = 1 + offset + (week - 1) * 7;
  return buildYmd(year, month1To12, Math.min(day, totalDays));
}

export function normalizeRecurrenceExclusions(rule: RecurrenceRule): RecurrenceRule {
  const {
    skipWeekdays: rawSkipWeekdays,
    skipDates: rawSkipDates,
    weekdays,
    monthDayNth: rawMonthDayNth,
    endDate: rawEndDate,
    maxCount: rawMaxCount,
    completedCount: rawCompletedCount,
    calendar: rawCalendar,
    lunarMonth: rawLunarMonth,
    lunarDay: rawLunarDay,
    lunarLeap: rawLunarLeap,
    holidayMode: rawHolidayMode,
    ...rest
  } = rule;
  const next: RecurrenceRule = {
    ...rest,
    ...(weekdays ? { weekdays: [...weekdays] } : {}),
  };

  if (Array.isArray(rawSkipWeekdays)) {
    const unique = [...new Set(rawSkipWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
    if (unique.length > 0 && unique.length < 7) {
      unique.sort((a, b) => monRank(a) - monRank(b));
      next.skipWeekdays = unique;
    }
  }

  if (Array.isArray(rawSkipDates)) {
    const uniqueDates = [
      ...new Set(
        rawSkipDates
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim())
          .filter((s) => YMD_RE.test(s) && parseYmd(s) !== null),
      ),
    ].sort();
    if (uniqueDates.length > 0) {
      next.skipDates = uniqueDates;
    }
  }

  if (rawMonthDayNth && typeof rawMonthDayNth === 'object') {
    const w = rawMonthDayNth.week;
    const wd = rawMonthDayNth.weekday;
    if ((w === 1 || w === 2 || w === 3 || w === 4 || w === -1) && Number.isInteger(wd) && wd >= 0 && wd <= 6) {
      next.monthDayNth = { week: w, weekday: wd };
    }
  }

  if (typeof rawEndDate === 'string') {
    const trimmed = rawEndDate.trim();
    if (YMD_RE.test(trimmed) && parseYmd(trimmed) !== null) {
      next.endDate = trimmed;
    }
  }

  if (typeof rawMaxCount === 'number' && Number.isFinite(rawMaxCount)) {
    next.maxCount = Math.max(1, Math.min(999, Math.trunc(rawMaxCount)));
  }

  if (typeof rawCompletedCount === 'number' && Number.isFinite(rawCompletedCount) && rawCompletedCount >= 0) {
    next.completedCount = Math.trunc(rawCompletedCount);
  }

  if (rawCalendar === 'lunar' || rawCalendar === 'gregorian') {
    next.calendar = rawCalendar;
  }

  if (typeof rawLunarMonth === 'number' && Number.isInteger(rawLunarMonth) && rawLunarMonth >= 1 && rawLunarMonth <= 12) {
    next.lunarMonth = rawLunarMonth;
  }

  if (typeof rawLunarDay === 'number' && Number.isInteger(rawLunarDay) && rawLunarDay >= 1 && rawLunarDay <= 30) {
    next.lunarDay = rawLunarDay;
  }

  if (typeof rawLunarLeap === 'boolean') {
    next.lunarLeap = rawLunarLeap;
  }

  const validHoliday: RecurrenceHolidayMode | undefined =
    rawHolidayMode === 'none' || rawHolidayMode === 'cn-workday' || rawHolidayMode === 'cn-holiday'
      ? rawHolidayMode
      : undefined;
  if (validHoliday !== undefined) {
    next.holidayMode = validHoliday;
  }

  return next;
}

export function isDateSkippedByRecurrence(ymd: string, rule: RecurrenceRule | null | undefined): boolean {
  if (!rule) return false;
  const dayYmd = ymd.slice(0, 10);
  if (!parseYmd(dayYmd)) return false;
  if (rule.skipDates && rule.skipDates.length > 0 && rule.skipDates.includes(dayYmd)) {
    return true;
  }
  if (rule.skipWeekdays && rule.skipWeekdays.length > 0) {
    const valid = new Set(rule.skipWeekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6));
    if (valid.size > 0 && valid.size < 7 && valid.has(weekdayOfYmd(dayYmd))) {
      return true;
    }
  }
  if (rule.holidayMode === 'cn-workday' && !isCnWorkday(dayYmd)) {
    return true;
  }
  if (rule.holidayMode === 'cn-holiday' && !isCnHoliday(dayYmd)) {
    return true;
  }
  return false;
}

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

function advanceRawDateByRule(baseYmd: string, rule: RecurrenceRule): string {
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  if (rule.freq === 'daily' || rule.freq === 'interval_days') {
    return addDaysYmd(baseYmd, interval);
  }
  if (rule.freq === 'weekly') {
    return advanceWeekly(baseYmd, interval, rule.weekdays);
  }
  if (rule.calendar === 'lunar' && (rule.freq === 'yearly' || rule.freq === 'monthly')) {
    const baseLunar = getLunarDateParts(baseYmd);
    const gParsed = parseYmd(baseYmd);
    const lunarMonth = rule.lunarMonth ?? baseLunar?.month ?? gParsed?.month ?? 1;
    const lunarDay = rule.lunarDay ?? baseLunar?.day ?? gParsed?.day ?? 1;
    const lunarLeap = rule.lunarLeap ?? baseLunar?.isLeap ?? false;
    return findNextLunarDate(baseYmd, lunarMonth, lunarDay, lunarLeap, rule.freq, interval, false);
  }
  if (rule.freq === 'monthly') {
    if (rule.monthDayNth) {
      const parts = parseYmd(baseYmd);
      if (!parts) return baseYmd.slice(0, 10);
      const zeroMonth = parts.year * 12 + (parts.month - 1) + interval;
      const nextYear = Math.floor(zeroMonth / 12);
      const nextMonth = (zeroMonth % 12 + 12) % 12 + 1;
      return nthWeekdayOfMonth(nextYear, nextMonth, rule.monthDayNth.week, rule.monthDayNth.weekday);
    }
    return addMonthsClamped(baseYmd, interval, rule.anchorDay);
  }
  return addMonthsClamped(baseYmd, interval * 12, rule.anchorDay);
}

function nextAllowedDate(candidate: string, rule: RecurrenceRule, first: boolean): string | null {
  const hasHolidayConstraint = rule.holidayMode === 'cn-workday' || rule.holidayMode === 'cn-holiday';
  if (!rule.skipWeekdays && !rule.skipDates && !hasHolidayConstraint) return candidate;
  const skipDates = rule.skipDates ? new Set(rule.skipDates) : null;
  const constraints = skipDates ? { ...rule, skipDates: undefined } : rule;
  const maxSteps = MAX_SKIP_SEARCH_STEPS + (skipDates?.size ?? 0) * 7;
  for (let step = 0; step <= maxSteps; step += 1) {
    if (!skipDates?.has(candidate) && !isDateSkippedByRecurrence(candidate, constraints)) return candidate;
    if (first && rule.freq === 'weekly' && rule.weekdays?.length) {
      candidate = advanceWeekly(candidate, 1, rule.weekdays);
    } else if (first || rule.freq === 'monthly' || rule.freq === 'yearly') {
      candidate = addDaysYmd(candidate, 1);
    } else {
      candidate = advanceRawDateByRule(candidate, rule);
    }
  }
  return null;
}

export function advanceDateByRule(baseYmd: string, rule: RecurrenceRule): string {
  const normalized = normalizeRecurrenceExclusions(rule);
  let anchor = baseYmd;
  if (normalized.freq === 'monthly' && normalized.calendar !== 'lunar' && normalized.basis === 'scheduled' &&
      (normalized.skipWeekdays || normalized.skipDates || (normalized.holidayMode && normalized.holidayMode !== 'none')) &&
      (normalized.anchorDay || normalized.monthDayNth)) {
    // A skipped month-end may have landed in this month. Advance from its
    // nominal month so the current month's installment isn't lost.
    const previous = addMonthsClamped(baseYmd, -1, normalized.anchorDay);
    const parts = parseYmd(previous);
    const nth = normalized.monthDayNth;
    const nominal = nth && parts ? nthWeekdayOfMonth(parts.year, parts.month, nth.week, nth.weekday) : previous;
    if (nextAllowedDate(nominal, normalized, false) === baseYmd) anchor = nominal;
  }
  const next = nextAllowedDate(advanceRawDateByRule(anchor, normalized), normalized, false);
  // A long exclusion can coalesce two consecutive nominal dates. The next
  // occurrence must still move forward from the actual date on the task.
  if (anchor !== baseYmd && next !== null && next <= baseYmd) {
    return nextAllowedDate(advanceRawDateByRule(baseYmd, normalized), normalized, false) ?? baseYmd;
  }
  return next ?? baseYmd;
}

export function findFirstMatchingRecurrenceDate(todayYmd: string, rule: RecurrenceRule): string {
  const baseToday = todayYmd.slice(0, 10);
  const normalized = normalizeRecurrenceExclusions(rule);
  let candidate = baseToday;

  if (normalized.calendar === 'lunar' && (normalized.freq === 'yearly' || normalized.freq === 'monthly')) {
    const todayLunar = getLunarDateParts(baseToday);
    const gParsed = parseYmd(baseToday);
    const lunarMonth = normalized.lunarMonth ?? todayLunar?.month ?? gParsed?.month ?? 1;
    const lunarDay = normalized.lunarDay ?? todayLunar?.day ?? gParsed?.day ?? 1;
    const lunarLeap = normalized.lunarLeap ?? false;
    candidate = findNextLunarDate(baseToday, lunarMonth, lunarDay, lunarLeap, normalized.freq, 1, true);
  } else if (normalized.freq === 'weekly' && normalized.weekdays && normalized.weekdays.length > 0) {
    candidate = advanceWeekly(addDaysYmd(baseToday, -1), 1, normalized.weekdays);
  } else if (normalized.freq === 'monthly') {
    if (normalized.monthDayNth) {
      const parts = parseYmd(baseToday);
      if (parts) {
        const thisMonth = nthWeekdayOfMonth(
          parts.year,
          parts.month,
          normalized.monthDayNth.week,
          normalized.monthDayNth.weekday,
        );
        if (thisMonth >= baseToday) {
          candidate = thisMonth;
        } else {
          const zeroMonth = parts.year * 12 + (parts.month - 1) + 1;
          const nextYear = Math.floor(zeroMonth / 12);
          const nextMonth = (zeroMonth % 12 + 12) % 12 + 1;
          candidate = nthWeekdayOfMonth(
            nextYear,
            nextMonth,
            normalized.monthDayNth.week,
            normalized.monthDayNth.weekday,
          );
        }
      }
    } else if (normalized.anchorDay !== undefined) {
      const thisMonth = addMonthsClamped(baseToday, 0, normalized.anchorDay);
      candidate = thisMonth >= baseToday ? thisMonth : addMonthsClamped(baseToday, 1, normalized.anchorDay);
    }
  }

  return nextAllowedDate(candidate, normalized, true) ?? baseToday;
}

export interface NextOccurrence {
  scheduledAt: string | null;
  scheduledEndAt: string | null;
  dueAt: string | null;
  anchorDay?: number;
  primaryNextYmd: string;
  ended?: boolean;
  nextCompletedCount?: number;
}

export function computeNextOccurrence(task: Task, rule: RecurrenceRule, todayYmd: string): NextOccurrence {
  const currentPrimaryYmd =
    task.scheduledAt !== null
      ? task.scheduledAt.slice(0, 10)
      : task.dueAt !== null
        ? task.dueAt.slice(0, 10)
        : todayYmd;

  const normalized = normalizeRecurrenceExclusions(rule);
  const shouldPreserveAnchorDay =
    ((normalized.freq === 'monthly' && !normalized.monthDayNth) || normalized.freq === 'yearly') &&
    normalized.calendar !== 'lunar';
  const baseYmd = normalized.basis === 'completion' ? todayYmd : currentPrimaryYmd;
  const anchorDay = shouldPreserveAnchorDay
    ? (normalized.basis === 'completion' ? parseYmd(todayYmd)?.day : normalized.anchorDay ?? parseYmd(baseYmd)?.day)
    : normalized.anchorDay;

  const nextPrimaryYmd = advanceDateByRule(baseYmd, { ...normalized, anchorDay });
  const deltaDays = diffDaysYmd(currentPrimaryYmd, nextPrimaryYmd);
  const nextCompletedCount = (normalized.completedCount ?? 0) + 1;
  const ended =
    nextPrimaryYmd <= baseYmd || !parseYmd(nextPrimaryYmd) ||
    (normalized.maxCount !== undefined && nextCompletedCount >= normalized.maxCount) ||
    (normalized.endDate !== undefined && nextPrimaryYmd > normalized.endDate);

  if (task.scheduledAt !== null) {
    return {
      scheduledAt: shiftLocalValueByDays(task.scheduledAt, task.scheduledHasTime, deltaDays),
      scheduledEndAt: task.scheduledEndAt
        ? shiftLocalValueByDays(task.scheduledEndAt, task.scheduledHasTime, deltaDays)
        : null,
      dueAt: task.dueAt ? shiftLocalValueByDays(task.dueAt, task.dueHasTime, deltaDays) : null,
      anchorDay,
      primaryNextYmd: nextPrimaryYmd,
      ended,
      nextCompletedCount,
    };
  }

  if (task.dueAt !== null) {
    return {
      scheduledAt: null,
      scheduledEndAt: null,
      dueAt: shiftLocalValueByDays(task.dueAt, task.dueHasTime, deltaDays),
      anchorDay,
      primaryNextYmd: nextPrimaryYmd,
      ended,
      nextCompletedCount,
    };
  }

  return {
    scheduledAt: nextPrimaryYmd,
    scheduledEndAt: null,
    dueAt: null,
    anchorDay,
    primaryNextYmd: nextPrimaryYmd,
    ended,
    nextCompletedCount,
  };
}

function formatLunarDayLabel(day: number): string {
  const d = Math.max(1, Math.min(30, Math.trunc(day)));
  if (d <= 10) return `初${LUNAR_DIGITS[d - 1]!}`;
  if (d < 20) return `十${LUNAR_DIGITS[d - 11]!}`;
  if (d === 20) return '二十';
  if (d < 30) return `廿${LUNAR_DIGITS[d - 21]!}`;
  return '三十';
}

export function formatRecurrenceLabel(rule: RecurrenceRule): string {
  const norm = normalizeRecurrenceExclusions(rule);
  const n = Math.max(1, Math.floor(norm.interval || 1));
  const skipKey = norm.skipWeekdays?.join(',') ?? '';
  let base: string;
  let usedSkipAlias = false;
  let usedHolidayAlias = false;

  if (norm.freq === 'daily' || norm.freq === 'interval_days') {
    if (n === 1 && norm.holidayMode === 'cn-workday' && !skipKey) {
      base = '每个法定工作日';
      usedHolidayAlias = true;
    } else if (n === 1 && norm.holidayMode === 'cn-holiday' && !skipKey) {
      base = '每个法定节假日';
      usedHolidayAlias = true;
    } else if (n === 1 && skipKey === '6,0') {
      base = '每个工作日';
      usedSkipAlias = true;
    } else if (n === 1 && skipKey === '1,2,3,4,5') {
      base = '每周末';
      usedSkipAlias = true;
    } else {
      base = n === 1 ? '每天' : `每 ${n} 天`;
    }
  } else if (norm.freq === 'weekly') {
    const prefix = n === 1 ? '每周' : `每 ${n} 周`;
    if (norm.weekdays && norm.weekdays.length > 0) {
      const sorted = [...new Set(norm.weekdays)]
        .filter((d) => d >= 0 && d <= 6)
        .sort((a, b) => monRank(a) - monRank(b));
      const key = sorted.join(',');
      if (n === 1 && key === '1,2,3,4,5') {
        base = '每个工作日';
      } else if (n === 1 && key === '6,0') {
        base = '每周末';
      } else {
        base = `${prefix}${sorted.map((d) => WEEKDAY_NAMES[d]!).join('、')}`;
      }
    } else {
      base = prefix;
    }
  } else if (norm.freq === 'yearly') {
    const prefix = n === 1 ? '每年' : `每 ${n} 年`;
    if (norm.calendar === 'lunar') {
      const leap = norm.lunarLeap ? '闰' : '';
      const mLabel = norm.lunarMonth ? `${LUNAR_MONTH_LABELS[norm.lunarMonth - 1] ?? norm.lunarMonth}月` : '';
      const dLabel = norm.lunarDay ? formatLunarDayLabel(norm.lunarDay) : '';
      base = `${prefix}农历${leap}${mLabel}${dLabel}`;
    } else {
      base = prefix;
    }
  } else {
    const prefix = n === 1 ? '每月' : `每 ${n} 月`;
    if (norm.calendar === 'lunar') {
      const dLabel = norm.lunarDay ? formatLunarDayLabel(norm.lunarDay) : '';
      base = `${prefix}农历${dLabel}`;
    } else if (norm.monthDayNth) {
      const nth = norm.monthDayNth.week === -1 ? '最后一个' : `第${norm.monthDayNth.week}个`;
      base = `${prefix}${nth}周${WEEKDAY_NAMES[norm.monthDayNth.weekday] ?? ''}`;
    } else {
      base = norm.anchorDay ? `${prefix} ${norm.anchorDay} 日` : prefix;
    }
  }

  let label = base;
  if (!usedSkipAlias && norm.skipWeekdays && norm.skipWeekdays.length > 0) {
    label += `（跳过周${norm.skipWeekdays.map((d) => WEEKDAY_NAMES[d]!).join('、')}）`;
  }
  if (norm.basis === 'completion') {
    label += '（完成后顺延）';
  }
  if (!usedHolidayAlias && norm.holidayMode && norm.holidayMode !== 'none') {
    label += norm.holidayMode === 'cn-workday' ? ' · 仅法定工作日' : ' · 仅法定节假日';
  }
  if (norm.skipDates && norm.skipDates.length > 0) {
    label += ` · 跳过 ${norm.skipDates.length} 个日期`;
  }
  if (norm.endDate) {
    label += ` · 截至 ${norm.endDate}`;
  }
  if (norm.maxCount !== undefined) {
    const done = norm.completedCount ?? 0;
    label += done > 0 ? ` · ${done}/${norm.maxCount} 次` : ` · 共 ${norm.maxCount} 次`;
  }
  return label;
}
