import type { PluginListenerHandle } from '@capacitor/core';
import { SvelteMap } from 'svelte/reactivity';
import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  getTaskReminders,
  projectCalendarPushItems,
  projectWidgetSummary,
  type AppState,
  type Task,
} from '@siutracker/core';
import {
  androidNative,
  isAndroidNative,
  loadAndroidCalendarPrefs,
  saveAndroidCalendarPrefs,
  type AndroidCalendarPermissions,
  type AndroidCalendarPrefs,
  type AndroidDeviceCalendar,
  type AndroidReminderStatus,
  type ExternalCalendarEvent,
  type PendingCaptureItem,
  type PendingReminderAction,
} from './androidBridge';

export interface AndroidHostHooks {
  getState: () => AppState;
  getTodayYmd: () => string;
  importCapturedItems: (items: PendingCaptureItem[]) => Promise<void>;
  applyReminderActions: (items: PendingReminderAction[]) => Promise<void>;
  openTask: (taskId: string) => void;
  onResume: () => void;
  onPause: () => void;
  handleBack: () => boolean;
}

export class AndroidController {
  readonly isNative = isAndroidNative();

  reminderStatus = $state<AndroidReminderStatus | null>(null);
  calendarPermissions = $state<AndroidCalendarPermissions>({ read: false, write: false });
  deviceCalendars = $state<AndroidDeviceCalendar[]>([]);
  calendarPrefs = $state<AndroidCalendarPrefs>(
    this.isNative
      ? loadAndroidCalendarPrefs()
      : { readCalendarIds: [], pushEnabled: false, targetCalendarId: null },
  );
  externalEvents = $state<ExternalCalendarEvent[]>([]);
  calendarBusy = $state(false);
  calendarStatusMessage = $state('');
  calendarReadError = $state('');
  reminderError = $state('');

  private hosts: AndroidHostHooks;
  private listeners: PluginListenerHandle[] = [];
  private lastRange: { startYmd: string; endYmd: string } | null = null;
  private rangeSeq = 0;
  private pushTimer: number | null = null;
  private draining = false;
  private drainAgain = false;
  private lastWidget = '';
  private widgetDay = '';
  private lastTasks: Readonly<Record<string, Task>> | null = null;
  private reminderTime: string | null = null;
  private remindersEnabled = false;
  private reminderZone = '';
  private calendarSeq = 0;
  private pushSeq = 0;
  private lastPush: { targetId: string; fingerprints: Map<string, string> } | null = null;
  private initialized = false;

  selectedTargetCalendar = $derived(
    this.deviceCalendars.find((c) => c.id === this.calendarPrefs.targetCalendarId) ?? null,
  );

  targetIsCloudCalendar = $derived(
    this.selectedTargetCalendar !== null && !this.selectedTargetCalendar.isLocal,
  );

  constructor(hosts: AndroidHostHooks) {
    this.hosts = hosts;
  }

  async init(): Promise<void> {
    if (!this.isNative || this.initialized) return;
    this.initialized = true;

    const registrations = await Promise.allSettled([
      androidNative.onAppResumed(() => {
        // Recheck native rows on the next push, even if only the provider changed.
        this.lastPush = null;
        this.hosts.onResume();
        void this.refreshReminderStatus();
        void this.drainQueues();
        void this.refreshCalendarState();
      }),
      androidNative.onAppPaused(() => {
        if (this.pushTimer !== null) void this.pushCalendarNow(false);
        this.hosts.onPause();
      }),
      androidNative.onQueueChanged(() => void this.drainQueues()),
      androidNative.onOpenTask((taskId) => {
        this.hosts.openTask(taskId);
      }),
      androidNative.onHardwareBack(() => {
        if (!this.hosts.handleBack()) {
          void androidNative.exitApp();
        }
      }),
    ]);
    for (const registration of registrations) {
      if (registration.status === 'rejected') {
        M3eSnackbar.open('部分系统事件监听失败，请重新打开应用。', { duration: 4000 });
      } else if (this.initialized) {
        this.listeners.push(registration.value);
      } else {
        void registration.value.remove();
      }
    }
    if (!this.initialized) return;

    await Promise.all([
      this.reminderStatus ? undefined : this.refreshReminderStatus(),
      this.refreshCalendarState(),
      this.drainQueues(),
    ]);
    if (!this.initialized) return;
    this.syncWidget();
    if (this.calendarPrefs.pushEnabled) void this.pushCalendarNow(false);

    const launchTaskId = await androidNative.consumeLaunchTaskId().catch(() => {
      M3eSnackbar.open('无法打开指定待办，请在列表中查看。', { duration: 4000 });
      return null;
    });
    if (launchTaskId) {
      this.hosts.openTask(launchTaskId);
    }
  }

  dispose(): void {
    if (this.pushTimer !== null) {
      window.clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    for (const handle of this.listeners) {
      void handle.remove();
    }
    this.listeners = [];
    this.initialized = false;
    this.calendarSeq++;
    this.rangeSeq++;
    this.pushSeq++;
    this.lastTasks = null;
    this.lastWidget = '';
    this.lastPush = null;
  }

  // --- Capture queue (ACTION_SEND share + widget quick-add) ---

  private async drainQueues(): Promise<void> {
    if (this.draining) {
      this.drainAgain = true;
      return;
    }
    this.draining = true;
    try {
      do {
        this.drainAgain = false;
        // Both callbacks commit to the same store. ACK exactly the peeked IDs only after
        // the corresponding durable write, including when another action arrived meanwhile.
        try {
          const actions = await androidNative.peekReminderActions();
          if (actions.length) {
            await this.hosts.applyReminderActions(actions);
            await androidNative.ackReminderActions(actions.map((item) => item.id));
            // While actions are unacknowledged, native sync masks the affected task.
            // Publish again after ACK so a completed recurring task gets its next alarm.
            this.lastTasks = null;
            const state = this.hosts.getState();
            this.syncReminders(state.tasks, state.viewConfig.createDefaults.defaultDateReminderTime, this.remindersEnabled);
          }
        } catch {
          M3eSnackbar.open('提醒操作尚未确认，已保留队列。请检查存储空间后重新打开应用。', { duration: 5000 });
        }
        try {
          const captures = await androidNative.peekCaptureQueue();
          if (captures.length) {
            await this.hosts.importCapturedItems(captures);
            await androidNative.ackCaptureQueue(captures.map((item) => item.id));
          }
        } catch {
          M3eSnackbar.open('快捷记录尚未确认，已保留队列。请检查存储空间后重新打开应用。', { duration: 5000 });
        }
      } while (this.drainAgain && this.initialized);
    } finally {
      this.draining = false;
    }
  }

  // --- Widget snapshot ---

  syncWidget(): void {
    if (!this.isNative) return;
    this.widgetDay = this.hosts.getTodayYmd();
    const summary = projectWidgetSummary(this.hosts.getState(), this.widgetDay);
    const signature = JSON.stringify(summary);
    if (signature === this.lastWidget) return;
    this.lastWidget = signature;
    void androidNative.updateWidgetSummary(summary).catch(() => {
      if (this.lastWidget === signature) this.lastWidget = '';
      M3eSnackbar.open('桌面小组件刷新失败，请重新打开应用。', { duration: 4000 });
    });
  }

  // --- Native AlarmManager reminders ---

  async refreshReminderStatus(): Promise<AndroidReminderStatus | null> {
    if (!this.isNative) return null;
    try {
      const status = await androidNative.getReminderStatus();
      this.reminderStatus = status;
      return status;
    } catch {
      this.reminderStatus = null;
      return null;
    }
  }

  async requestReminderPermission(): Promise<AndroidReminderStatus | null> {
    if (!this.isNative) return null;
    try {
      const status = await androidNative.requestReminderPermission();
      this.reminderStatus = status;
      return status;
    } catch {
      M3eSnackbar.open('无法请求通知权限，请打开系统设置检查。', { duration: 4000 });
      return null;
    }
  }

  async openExactAlarmSettings(): Promise<void> {
    if (!this.isNative) return;
    await androidNative.openExactAlarmSettings().catch(() => {
      M3eSnackbar.open('无法打开精确闹钟设置，请在系统设置中检查。', { duration: 4000 });
    });
  }

  syncReminders(
    tasks: Readonly<Record<string, Task>>,
    defaultDateReminderTime: string | null,
    enabled: boolean,
  ): void {
    if (!this.isNative) return;
    if (this.initialized && this.widgetDay !== this.hosts.getTodayYmd()) this.syncWidget();
    if (!enabled && !this.remindersEnabled && this.lastTasks) return;
    const zone = enabled ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
    if (enabled && this.remindersEnabled && this.lastTasks === tasks &&
        this.reminderTime === defaultDateReminderTime && this.reminderZone === zone) return;
    if (enabled && this.reminderZone && this.reminderZone !== zone) {
      this.lastPush = null;
      this.scheduleCalendarPush();
    }
    this.lastTasks = enabled ? tasks : {};
    this.reminderTime = defaultDateReminderTime;
    this.remindersEnabled = enabled;
    this.reminderZone = zone;
    // Include elapsed offsets: only native knows which ones are still awaiting delivery.
    const items = enabled ? Object.values(tasks).flatMap((task) => getTaskReminders(task, defaultDateReminderTime)) : [];
    void androidNative.syncReminders(enabled, items).then((status) => {
      this.reminderStatus = status;
      this.reminderError = '';
    }).catch(() => {
      this.lastTasks = null;
      this.reminderError = '系统提醒排程失败，请检查存储空间后重新打开应用。';
      M3eSnackbar.open(this.reminderError, { duration: 5000 });
    });
  }

  // --- Device calendar (read-many / push-one, ADR-0005) ---

  async refreshCalendarState(): Promise<void> {
    if (!this.isNative) return;
    const seq = ++this.calendarSeq;
    try {
      const perms = await androidNative.getCalendarPermissions();
      if (seq !== this.calendarSeq) return;
      if (this.calendarPrefs.readFailed) {
        this.calendarPrefs = loadAndroidCalendarPrefs();
        this.calendarStatusMessage = '';
      }
      const regained = perms.read && perms.write && !(this.calendarPermissions.read && this.calendarPermissions.write);
      this.calendarPermissions = perms;
      if (this.calendarPrefs.readFailed) {
        this.calendarStatusMessage = '未能读取日历绑定，已暂停推送并保留原设置。请检查本机存储后重试。';
        this.deviceCalendars = [];
        this.rangeSeq++;
        this.externalEvents = [];
        return;
      }
      if (!perms.read) {
        this.deviceCalendars = [];
        this.rangeSeq++;
        this.externalEvents = [];
        return;
      }
      const calendars = await androidNative.listCalendars();
      if (seq !== this.calendarSeq) return;
      this.deviceCalendars = calendars;
      if (regained && this.calendarPrefs.pushEnabled) {
        this.lastPush = null;
        this.scheduleCalendarPush();
      }
      await this.reloadExternalEvents();
    } catch {
      if (seq !== this.calendarSeq) return;
      this.calendarReadError = '未能读取系统日历列表，请检查权限并刷新。';
    }
  }

  async requestCalendarPermissions(): Promise<boolean> {
    if (!this.isNative) return false;
    this.calendarBusy = true;
    try {
      await androidNative.requestCalendarPermissions();
      await this.refreshCalendarState();
      const perms = this.calendarPermissions;
      if (!perms.read || !perms.write) {
        M3eSnackbar.open('日历权限未完整授予，写入和清理日程需要读写权限。', { duration: 4000 });
      }
      return perms.read && perms.write;
    } catch {
      this.calendarStatusMessage = '无法请求日历权限，请在系统设置中检查。';
      return false;
    } finally {
      this.calendarBusy = false;
    }
  }

  private updateCalendarPrefs(next: AndroidCalendarPrefs): boolean {
    if (this.calendarPrefs.readFailed) return false;
    if (!saveAndroidCalendarPrefs(next)) {
      this.calendarStatusMessage = '日历设置保存失败，未更改绑定。请检查本机存储空间。';
      return false;
    }
    this.calendarPrefs = next;
    return true;
  }

  toggleReadCalendar(calendarId: string, enabled: boolean): void {
    const nextIds = enabled
      ? this.calendarPrefs.readCalendarIds.includes(calendarId)
        ? this.calendarPrefs.readCalendarIds
        : [...this.calendarPrefs.readCalendarIds, calendarId]
      : this.calendarPrefs.readCalendarIds.filter((id) => id !== calendarId);
    if (!this.updateCalendarPrefs({ ...this.calendarPrefs, readCalendarIds: nextIds })) return;
    void this.reloadExternalEvents();
  }

  async setCalendarPushEnabled(enabled: boolean): Promise<void> {
    if (!this.isNative) return;
    this.calendarBusy = true;
    this.calendarStatusMessage = '';
    try {
      if (!enabled) {
        if (!this.updateCalendarPrefs({ ...this.calendarPrefs, pushEnabled: false, cleanupPending: true })) return;
        this.pushSeq++;
        this.lastPush = null;
        if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
        this.pushTimer = null;
        const res = await androidNative.clearPushedCalendarEvents();
        if (!this.updateCalendarPrefs({ ...this.calendarPrefs, cleanupPending: false })) return;
        this.calendarStatusMessage =
          res.deleted > 0 ? `已关闭写入，并清理 ${res.deleted} 条由本应用推送的日程。` : '已关闭系统日历单向推送。';
        await this.reloadExternalEvents();
        return;
      }

      if (!this.calendarPermissions.read || !this.calendarPermissions.write) {
        const granted = await this.requestCalendarPermissions();
        if (!granted) return;
        this.calendarBusy = true;
      }

      let targetId = this.calendarPrefs.targetCalendarId;
      const exists = targetId !== null && this.deviceCalendars.some((c) => c.id === targetId && c.writable);
      if (!exists) {
        targetId = await androidNative.ensureManagedCalendar();
        this.deviceCalendars = await androidNative.listCalendars();
      }
      if (!this.updateCalendarPrefs({ ...this.calendarPrefs, pushEnabled: true, cleanupPending: false, targetCalendarId: targetId })) return;
      await this.pushCalendarNow(true);
    } catch (err) {
      this.calendarStatusMessage = enabled
        ? (err instanceof Error ? err.message : '开启系统日历写入失败。')
        : '日历清理未完成，已保留绑定记录。请恢复权限后重试清理。';
    } finally {
      this.calendarBusy = false;
    }
  }

  async selectTargetCalendar(calendarId: string): Promise<void> {
    if (!this.isNative || !this.deviceCalendars.some((c) => c.id === calendarId && c.writable)) return;
    if (!this.updateCalendarPrefs({ ...this.calendarPrefs, targetCalendarId: calendarId })) return;
    if (this.calendarPrefs.pushEnabled) await this.pushCalendarNow(true);
  }

  scheduleCalendarPush(delayMs = 450): void {
    if (!this.isNative) return;
    if (!this.calendarPrefs.pushEnabled || !this.calendarPrefs.targetCalendarId || !this.calendarPermissions.read || !this.calendarPermissions.write) {
      return;
    }
    if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
    this.pushTimer = window.setTimeout(() => {
      this.pushTimer = null;
      void this.pushCalendarNow(false);
    }, delayMs);
  }

  async pushCalendarNow(manual = true): Promise<void> {
    if (!this.isNative) return;
    if (this.pushTimer !== null) window.clearTimeout(this.pushTimer);
    this.pushTimer = null;
    const targetId = this.calendarPrefs.targetCalendarId;
    if (!this.calendarPrefs.pushEnabled || !targetId || !this.calendarPermissions.read || !this.calendarPermissions.write) return;
    if (!this.selectedTargetCalendar?.writable) {
      this.calendarStatusMessage = '目标日历不可用，请重新选择可写日历。';
      return;
    }
    const items = projectCalendarPushItems(this.hosts.getState().tasks);
    const previous = this.lastPush;
    if (!manual && previous?.targetId === targetId && previous.fingerprints.size === items.length &&
      items.every((item) => previous.fingerprints.get(item.taskId) === item.fingerprint)) return;
    const seq = ++this.pushSeq;
    this.lastPush = null;
    if (manual) this.calendarBusy = true;
    try {
      const stats = await androidNative.pushCalendarTasks(targetId, items);
      if (seq !== this.pushSeq) return;
      this.lastPush = { targetId, fingerprints: new SvelteMap(items.map((item) => [item.taskId, item.fingerprint])) };
      this.calendarStatusMessage = `推送完成：新增 ${stats.created}、更新 ${stats.updated}、移除 ${stats.deleted}、未变 ${stats.skipped}。`;
      if (manual) await this.reloadExternalEvents();
    } catch {
      if (seq !== this.pushSeq) return;
      this.calendarStatusMessage = '日历写入未完成，请检查权限和目标日历后重新同步。';
      if (!manual) M3eSnackbar.open(this.calendarStatusMessage, { duration: 5000 });
    } finally {
      if (manual) this.calendarBusy = false;
    }
  }

  async loadExternalEventsForRange(startYmd: string, endYmd: string): Promise<void> {
    this.lastRange = { startYmd, endYmd };
    await this.reloadExternalEvents();
  }

  private async reloadExternalEvents(): Promise<void> {
    const seq = ++this.rangeSeq;
    // Avoid subscribing the calendar view's range effect to preference changes;
    // coalesce permission, selection and range changes in the same turn.
    await Promise.resolve();
    if (seq !== this.rangeSeq) return;
    this.calendarReadError = '';
    if (
      !this.isNative ||
      !this.lastRange ||
      !this.calendarPermissions.read ||
      this.calendarPrefs.readCalendarIds.length === 0
    ) {
      this.externalEvents = [];
      return;
    }
    try {
      const events = await androidNative.readCalendarEvents({
        calendarIds: this.calendarPrefs.readCalendarIds,
        startYmd: this.lastRange.startYmd,
        endYmd: this.lastRange.endYmd,
      });
      if (seq === this.rangeSeq) {
        this.externalEvents = events;
      }
    } catch {
      if (seq === this.rangeSeq) {
        this.externalEvents = [];
        this.calendarReadError = '系统日历读取失败，请检查权限后刷新。';
        M3eSnackbar.open(this.calendarReadError, { duration: 4000 });
      }
    }
  }

  /** Rebuild device projections after a local or external state change. */
  onTasksMutated(): void {
    if (!this.isNative) return;
    this.syncWidget();
    this.scheduleCalendarPush();
  }
}
