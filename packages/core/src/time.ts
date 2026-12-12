import type { ResolvedDue, Task } from './types';

export const pad2 = (n: number): string => String(n).padStart(2, '0');

export function formatLocalYmd(date: Date): string {
  return buildYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function formatLocalIso(date: Date): string {
  return `${formatLocalYmd(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

export function parseYmd(ymd: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?=$|T)/.exec(ymd);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return null;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return null;
  return { year, month, day };
}

export function buildYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

// Calendar arithmetic only: no local midnight gaps or Date's 1900 offset for years 00–99.
function calendarDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

export function addDaysYmd(baseYmd: string, deltaDays: number): string {
  const parts = parseYmd(baseYmd);
  if (!parts) return baseYmd.slice(0, 10);
  const d = calendarDate(parts.year, parts.month, parts.day + deltaDays);
  return buildYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return 0;
  const utcA = calendarDate(a.year, a.month, a.day).getTime();
  const utcB = calendarDate(b.year, b.month, b.day).getTime();
  return Math.round((utcB - utcA) / 86_400_000);
}

/** 0 = Sunday .. 6 = Saturday in local calendar semantics. */
export function weekdayOfYmd(ymd: string): number {
  const p = parseYmd(ymd);
  if (!p) return 0;
  return calendarDate(p.year, p.month, p.day).getUTCDay();
}

/** Monday-start week anchor YYYY-MM-DD containing `ymd`. */
export function startOfWeekYmd(ymd: string): string {
  const dow = weekdayOfYmd(ymd);
  const offset = dow === 0 ? -6 : 1 - dow;
  return addDaysYmd(ymd, offset);
}

export function extractTimeHm(value: string | null, hasTime: boolean): string | null {
  if (!value || !hasTime || value.length < 16) return null;
  const hm = value.slice(11, 16);
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hm) ? hm : null;
}

export function combineDateAndTime(ymd: string, timeHm: string | null): string {
  return timeHm ? `${ymd.slice(0, 10)}T${timeHm}` : ymd.slice(0, 10);
}

export function addMinutesToLocalIso(startIso: string, minutes: number): string {
  const parts = parseYmd(startIso);
  if (!parts) return startIso;
  const hm = extractTimeHm(startIso, startIso.length >= 16) ?? '00:00';
  const [h, min] = hm.split(':').map(Number);
  const d = new Date(0);
  d.setFullYear(parts.year, parts.month - 1, parts.day);
  d.setHours(h!, min! + minutes, 0, 0);
  return `${formatLocalYmd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function shiftLocalValueByDays(value: string, hasTime: boolean, deltaDays: number): string {
  const nextYmd = addDaysYmd(value.slice(0, 10), deltaDays);
  return combineDateAndTime(nextYmd, extractTimeHm(value, hasTime));
}

export function resolveDue(
  task: Pick<Task, 'dueAt' | 'dueHasTime' | 'clearDue' | 'scheduledAt' | 'scheduledEndAt' | 'scheduledHasTime'>,
): ResolvedDue | null {
  if (task.dueAt !== null) {
    return { value: task.dueAt, hasTime: task.dueHasTime, fromSchedule: false };
  }
  if (task.clearDue) {
    return null;
  }
  if (task.scheduledAt !== null) {
    return {
      value: task.scheduledEndAt ?? task.scheduledAt,
      hasTime: task.scheduledHasTime,
      fromSchedule: true,
    };
  }
  return null;
}

function dueSortKey(due: ResolvedDue): string {
  if (!due.hasTime) {
    return `${due.value.slice(0, 10)}T23:59:59.999`;
  }
  return due.value.length === 16 ? `${due.value}:00` : due.value;
}

export function compareDue(a: ResolvedDue | null, b: ResolvedDue | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const ka = dueSortKey(a);
  const kb = dueSortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

export function isDueOverdue(due: ResolvedDue | null, todayYmd: string, nowLocalIso: string): boolean {
  if (due === null) return false;
  if (!due.hasTime) {
    return due.value.slice(0, 10) < todayYmd;
  }
  return due.value.slice(0, 16) < nowLocalIso.slice(0, 16);
}
