import type { ResolvedDue, Task } from './types';

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function formatLocalYmd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalIso(date: Date): string {
  return `${formatLocalYmd(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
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
  return due.value.length === 16 ? `${due.value}:00.000` : due.value;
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
