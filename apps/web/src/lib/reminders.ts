import { computeNextReminder, findDueReminders, type ScheduledReminder, type Task } from '@siutracker/core';

const MAX_TIMEOUT_MS = 2_147_483_000;

export type NotificationPermissionState = 'supported-default' | 'granted' | 'denied' | 'unsupported';

export function getNotificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return 'supported-default';
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
  const result = await Notification.requestPermission();
  if (result === 'granted') return 'granted';
  if (result === 'denied') return 'denied';
  return 'supported-default';
}

/** Single-shot timer scheduler — zero setInterval polling while idle. */
export class WebReminderScheduler {
  private timer: number | null = null;
  private lastCheckedMs = Date.now();
  private onFire: (items: ScheduledReminder[]) => void;

  constructor(onFire: (items: ScheduledReminder[]) => void) {
    this.onFire = onFire;
  }

  sync(
    tasks: Readonly<Record<string, Task>>,
    defaultDateReminderTime: string | null,
    enabled: boolean,
  ): void {
    this.clear();
    const nowMs = Date.now();
    if (!enabled) {
      this.lastCheckedMs = nowMs;
      return;
    }

    const due = findDueReminders(tasks, defaultDateReminderTime, this.lastCheckedMs, nowMs);
    this.lastCheckedMs = nowMs;
    if (due.length > 0) {
      this.onFire(due);
    }

    const next = computeNextReminder(tasks, defaultDateReminderTime, nowMs);
    if (!next || typeof window === 'undefined') return;
    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(500, next.fireAtMs - nowMs + 100));
    this.timer = window.setTimeout(() => {
      this.sync(tasks, defaultDateReminderTime, enabled);
    }, delay);
  }

  clear(): void {
    if (this.timer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
