import { isDateSkippedByRecurrence } from './recurrence';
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

export function normalizeReminderOffsets(raw: readonly number[] | null | undefined): number[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((n) => Number.isInteger(n) && n >= 0 && n <= 43200))]
    .sort((a, b) => a - b)
    .slice(0, 6);
}

export function formatReminderOffsetLabel(offsetMinutes: number): string {
  if (offsetMinutes <= 0) return '已到时间';
  if (offsetMinutes < 60) return `${offsetMinutes} 分钟后到期`;
  if (offsetMinutes % 1440 === 0) return `${offsetMinutes / 1440} 天后到期`;
  if (offsetMinutes % 60 === 0) return `${offsetMinutes / 60} 小时后到期`;
  return `${Math.floor(offsetMinutes / 60)} 小时 ${offsetMinutes % 60} 分钟后到期`;
}

function compareReminder(a: ScheduledReminder, b: ScheduledReminder): number {
  return (
    a.fireAtMs - b.fireAtMs ||
    a.taskId.localeCompare(b.taskId) ||
    (a.offsetMinutes ?? 0) - (b.offsetMinutes ?? 0)
  );
}

export function getTaskReminders(task: Task, defaultDateReminderTime: string | null): ScheduledReminder[] {
  if (
    task.deletedAt !== null ||
    task.status === 'done' ||
    task.status === 'abandoned' ||
    task.nonCompletable === true
  ) {
    return [];
  }

  let snoozeMs: number | null = null;
  if (typeof task.snoozedUntil === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(task.snoozedUntil)) {
    snoozeMs = parseLocalDateTimeMs(task.snoozedUntil.slice(0, 10), task.snoozedUntil.slice(11, 16));
  }

  let dueMs: number | null = null;
  const due = resolveDue(task);
  if (due) {
    const ymd = due.value.slice(0, 10);
    if (!isDateSkippedByRecurrence(ymd, task.recurrence)) {
      const hm = due.hasTime
        ? extractTimeHm(due.value, true)
        : (task.reminderTime ?? defaultDateReminderTime);
      if (hm) {
        dueMs = parseLocalDateTimeMs(ymd, hm);
      }
    }
  }

  const entries: ScheduledReminder[] = [];
  if (snoozeMs !== null) {
    entries.push({
      taskId: task.id,
      title: task.title,
      fireAtMs: snoozeMs,
      dueLabel: '稍后提醒',
      offsetMinutes: 0,
      isSnooze: true,
    });
  }

  if (dueMs !== null) {
    const normalized = normalizeReminderOffsets(task.reminderOffsets);
    const offsets = normalized.length > 0 ? normalized : [0];
    // Ascending offsets in reverse order produce ascending fire times after the snooze.
    for (let i = offsets.length - 1; i >= 0; i--) {
      const offset = offsets[i]!;
      const fireAtMs = dueMs - offset * 60_000;
      if (snoozeMs !== null && fireAtMs <= snoozeMs) continue;
      entries.push({
        taskId: task.id,
        title: task.title,
        fireAtMs,
        dueLabel: formatReminderOffsetLabel(offset),
        offsetMinutes: offset,
      });
    }
  }

  return entries;
}

export function getTaskReminderMs(task: Task, defaultDateReminderTime: string | null): number | null {
  const entries = getTaskReminders(task, defaultDateReminderTime);
  return entries.length > 0 ? entries[0]!.fireAtMs : null;
}

/** One pass for the foreground scheduler: (since, now] plus the next future wake-up. */
export function scanReminderWindow(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  sinceMs: number,
  nowMs: number,
): { due: ScheduledReminder[]; next: ScheduledReminder | null } {
  const due: ScheduledReminder[] = [];
  let next: ScheduledReminder | null = null;
  for (const task of Object.values(tasks)) {
    for (const rem of getTaskReminders(task, defaultDateReminderTime)) {
      if (rem.fireAtMs > nowMs) {
        if (next === null || compareReminder(rem, next) < 0) next = rem;
        break;
      }
      if (rem.fireAtMs > sinceMs) due.push(rem);
    }
  }
  due.sort(compareReminder);
  return { due, next };
}

export function computeNextReminder(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  nowMs: number,
): ScheduledReminder | null {
  return scanReminderWindow(tasks, defaultDateReminderTime, nowMs, nowMs).next;
}

export function findDueReminders(
  tasks: Readonly<Record<string, Task>>,
  defaultDateReminderTime: string | null,
  sinceMs: number,
  nowMs: number,
): ScheduledReminder[] {
  return scanReminderWindow(tasks, defaultDateReminderTime, sinceMs, nowMs).due;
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
    for (const rem of getTaskReminders(task, defaultDateReminderTime)) {
      if (rem.fireAtMs <= nowMs) continue;
      upcoming.push(rem);
    }
  }
  upcoming.sort(compareReminder);
  if (upcoming.length > limit) upcoming.length = Math.trunc(limit);
  return upcoming;
}
