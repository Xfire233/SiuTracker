import { addDaysYmd, extractTimeHm, weekdayOfYmd, type ResolvedDue } from '@siutracker/core';

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function getQuickDatePresets(
  todayYmd: string,
  offsets: readonly number[] = [0, 1, 2, 7],
): readonly { label: string; ymd: string }[] {
  return offsets.map((delta) => {
    const ymd = addDaysYmd(todayYmd, delta);
    if (delta === 0) return { label: '今天', ymd };
    if (delta === 1) return { label: '明天', ymd };
    if (delta === 2) return { label: '后天', ymd };
    if (delta === 7) return { label: '一周后', ymd };
    return { label: `${delta}天后`, ymd };
  });
}

export function formatDueLabel(due: ResolvedDue, todayYmd: string): string {
  const ymd = due.value.slice(0, 10);
  const timePart = due.hasTime && due.value.length >= 16 ? ` ${due.value.slice(11, 16)}` : '';
  if (ymd === todayYmd) return `今天${timePart}`;
  if (ymd === addDaysYmd(todayYmd, 1)) return `明天${timePart}`;
  if (ymd === addDaysYmd(todayYmd, -1)) return `昨天${timePart}`;
  const [y, m, d] = ymd.split('-').map(Number);
  const curYear = Number(todayYmd.slice(0, 4));
  const prefix = y !== curYear ? `${y}年` : '';
  return `${prefix}${m}月${d}日${timePart}`;
}

export function formatScheduleLabel(
  scheduledAt: string,
  scheduledEndAt: string | null,
  hasTime: boolean,
  todayYmd: string,
): string {
  const base = formatDueLabel({ value: scheduledAt, hasTime, fromSchedule: true }, todayYmd);
  if (!hasTime || !scheduledEndAt) return base;
  const endHm = extractTimeHm(scheduledEndAt, true);
  if (!endHm) return base;
  if (scheduledEndAt.slice(0, 10) === scheduledAt.slice(0, 10)) {
    return `${base}–${endHm}`;
  }
  return `${base} – ${formatDueLabel({ value: scheduledEndAt, hasTime: true, fromSchedule: true }, todayYmd)}`;
}

export function formatShortDate(ymd: string, todayYmd: string): string {
  return formatDueLabel({ value: ymd, hasTime: false, fromSchedule: false }, todayYmd);
}

export function formatWeekdayShort(ymd: string): string {
  return WEEKDAY_LABELS[weekdayOfYmd(ymd)] ?? '';
}

export function formatDurationLabel(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60}小时`;
  if (minutes > 60) return `${Math.floor(minutes / 60)}小时${minutes % 60}分`;
  return `${minutes}分钟`;
}
