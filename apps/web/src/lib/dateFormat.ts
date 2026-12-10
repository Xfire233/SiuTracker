import { formatLocalYmd, type ResolvedDue } from '@siutracker/core';

function addDaysYmd(baseYmd: string, delta: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const date = new Date(y!, m! - 1, d! + delta);
  return formatLocalYmd(date);
}

export function getQuickDatePresets(todayYmd: string): readonly { label: string; ymd: string }[] {
  const [y, m, d] = todayYmd.split('-').map(Number);
  const dow = new Date(y!, m! - 1, d!).getDay(); // 0=Sun..6=Sat
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  return [
    { label: '今天', ymd: todayYmd },
    { label: '明天', ymd: addDaysYmd(todayYmd, 1) },
    { label: '后天', ymd: addDaysYmd(todayYmd, 2) },
    { label: '下周一', ymd: addDaysYmd(todayYmd, daysToMon) },
  ];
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

export function formatShortDate(ymd: string, todayYmd: string): string {
  return formatDueLabel({ value: ymd, hasTime: false, fromSchedule: false }, todayYmd);
}
