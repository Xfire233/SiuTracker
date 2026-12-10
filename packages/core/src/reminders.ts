import { extractTimeHm, parseYmd, resolveDue } from './time';
import type { ScheduledReminder, Task } from './types';

export function parseLocalDateTimeMs(ymd: string, timeHm: string): number | null {
  const parts = parseYmd(ymd);
  const m = /^(\d{2}):(\d{2})$/.exec(timeHm);
  if (!parts || !m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return new Date(parts.year, parts.month - 1, parts.day, h, min, 0, 0).getTime();
}

export function getTaskReminderMs(task: Task, defaultDateReminderTime: string | null): number | null {
  if (task.deletedAt !== null || task.status === 'done') return null;
  const due = resolveDue(task);
  if (!due) return null;
  const ymd = due.value.slice(0, 10);
  const hm = due.hasTime
    ? extractTimeHm(due.value, true)
    : (task.reminderTime ?? defaultDateReminderTime);
  if (!hm) return null;
  return parseLocalDateTimeMs(ymd, hm);
}

export function computeNextReminder(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  nowMs: number,
): ScheduledReminder | null {
  let best: ScheduledReminder | null = null;
  for (const task of Object.values(tasks)) {
    const fireAtMs = getTaskReminderMs(task, defaultDateReminderTime);
    if (fireAtMs === null || fireAtMs <= nowMs) continue;
    if (best === null || fireAtMs < best.fireAtMs) {
      const due = resolveDue(task)!;
      best = { taskId: task.id, title: task.title, fireAtMs, dueLabel: due.value };
    }
  }
  return best;
}

export function findDueReminders(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  sinceMs: number,
  nowMs: number,
): ScheduledReminder[] {
  const hits: ScheduledReminder[] = [];
  for (const task of Object.values(tasks)) {
    const fireAtMs = getTaskReminderMs(task, defaultDateReminderTime);
    if (fireAtMs === null) continue;
    if (fireAtMs > sinceMs && fireAtMs <= nowMs) {
      const due = resolveDue(task)!;
      hits.push({ taskId: task.id, title: task.title, fireAtMs, dueLabel: due.value });
    }
  }
  hits.sort((a, b) => a.fireAtMs - b.fireAtMs || a.taskId.localeCompare(b.taskId));
  return hits;
}

/** Returns up to `limit` future scheduled reminders ordered earliest-first (single source for Android AlarmManager). */
export function listUpcomingReminders(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  nowMs: number,
  limit = 64,
): ScheduledReminder[] {
  if (limit <= 0) return [];
  const upcoming: ScheduledReminder[] = [];
  for (const task of Object.values(tasks)) {
    const fireAtMs = getTaskReminderMs(task, defaultDateReminderTime);
    if (fireAtMs === null || fireAtMs <= nowMs) continue;
    const due = resolveDue(task)!;
    upcoming.push({ taskId: task.id, title: task.title, fireAtMs, dueLabel: due.value });
  }
  upcoming.sort((a, b) => a.fireAtMs - b.fireAtMs || a.taskId.localeCompare(b.taskId));
  return upcoming.slice(0, limit);
}
