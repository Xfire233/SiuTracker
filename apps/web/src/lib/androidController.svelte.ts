import type { PluginListenerHandle } from '@capacitor/core';
import { M3eSnackbar } from '@m3e/web/snackbar';
import {
  listUpcomingReminders,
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
    typeof localStorage !== 'undefined'
      ? loadAndroidCalendarPrefs()
      : { readCalendarIds: [], pushEnabled: false, targetCalendarId: null },
  );
  externalEvents = $state<ExternalCalendarEvent[]>([]);
  calendarBusy = $state(false);
  calendarStatusMessage = $state('');

  private hosts: AndroidHostHooks;
  private listeners: PluginListenerHandle[] = [];
  private lastRange: { startYmd: string; endYmd: string } | null = null;
  private rangeSeq = 0;
  private pushTimer: number | null = null;
  private draining = false;
  private initialized = false;

  selectedTargetCalendar = $derived(
    this.deviceCalendars.find((c) => c.id === this.calendarPrefs.targetCalendarId) ?? null,
  );

  targetIsCloudCalendar = $derived(
    this.selectedTargetCalendar !== null && !this.selectedTargetCalendar.isLocal,
  );

  private drainingReminderActions = false;

  constructor(hosts: AndroidHostHooks) {
    this.hosts = hosts;
  }

  async init(): Promise<void> {
    if (!this.isNative || this.initialized) return;
    this.initialized = true;

    const [hResume, hPause, hOpen, hBack] = await Promise.all([
      androidNative.onAppResumed(() => {
        this.hosts.onResume();
        void this.refreshReminderStatus();
        void this.drainCaptureQueue();
        void this.drainReminderActions();
        void this.reloadExternalEvents();
      }),
      androidNative.onAppPaused(() => {
        this.hosts.onPause();
      }),
      androidNative.onOpenTask((taskId) => {
        this.hosts.openTask(taskId);
      }),
      androidNative.onHardwareBack(() => {
        if (!this.hosts.handleBack()) {
          void androidNative.exitApp();
        }
      }),
    ]);
    this.listeners.push(hResume, hPause, hOpen, hBack);

    await Promise.all([
      this.refreshReminderStatus(),
      this.refreshCalendarState(),
      this.drainCaptureQueue(),
      this.drainReminderActions(),
    ]);
    this.syncWidget();
    if (this.calendarPrefs.pushEnabled && this.calendarPrefs.targetCalendarId && this.calendarPermissions.write) {
      void this.pushCalendarNow(false);
    }

    const launchTaskId = await androidNative.consumeLaunchTaskId();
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
  }

  // --- Capture queue (ACTION_SEND share + widget quick-add) ---

  async drainCaptureQueue(): Promise<void> {
    if (!this.isNative || this.draining) return;
    this.draining = true;
    try {
      const items = await androidNative.peekCaptureQueue();
      if (items.length === 0) return;
      await this.hosts.importCapturedItems(items);
      await androidNative.ackCaptureQueue(items.map((i) => i.id));
    } catch {
      // Leave unacknowledged items intact for retry on next resume.
    } finally {
      this.draining = false;
    }
  }

  async drainReminderActions(): Promise<void> {
    if (!this.isNative || this.drainingReminderActions) return;
    this.drainingReminderActions = true;
    try {
      const items = await androidNative.peekReminderActions();
      if (items.length === 0) return;
      await this.hosts.applyReminderActions(items);
      await androidNative.ackReminderActions(items.map((i) => i.id));
    } catch {
      // Leave unacknowledged actions intact for retry on next resume.
    } finally {
      this.drainingReminderActions = false;
    }
  }

  // --- Widget snapshot ---

  syncWidget(): void {
    if (!this.isNative) return;
    const summary = projectWidgetSummary(this.hosts.getState(), this.hosts.getTodayYmd(), 5);
    void androidNative.updateWidgetSummary(summary).catch(() => {});
  }

  // --- Native AlarmManager reminders ---

  async refreshReminderStatus(): Promise<AndroidReminderStatus | null> {
    if (!this.isNative) return null;
    try {
      const status = await androidNative.getReminderStatus();
      this.reminderStatus = status;
      return status;
    } catch {
      return null;
    }
  }

  async requestReminderPermission(): Promise<AndroidReminderStatus | null> {
    if (!this.isNative) return null;
    const status = await androidNative.requestReminderPermission();
    this.reminderStatus = status;
    return status;
  }

  async openExactAlarmSettings(): Promise<void> {
    if (!this.isNative) return;
    await androidNative.openExactAlarmSettings();
  }

  syncReminders(
    tasks: Readonly<Record<string, Task>>,
    defaultDateReminderTime: string | null,
    enabled: boolean,
  ): void {
    if (!this.isNative) return;
    const upcoming = enabled ? listUpcomingReminders(tasks, defaultDateReminderTime, Date.now(), 64) : [];
    void androidNative
      .syncReminders(enabled, upcoming)
      .then((status) => {
        this.reminderStatus = status;
      })
      .catch(() => {});
  }

  // --- Device calendar (read-many / push-one, ADR-0005) ---

  async refreshCalendarState(): Promise<void> {
    if (!this.isNative) return;
    try {
      const perms = await androidNative.getCalendarPermissions();
      this.calendarPermissions = perms;
      if (perms.read) {
        this.deviceCalendars = await androidNative.listCalendars();
      } else {
        this.deviceCalendars = [];
        this.externalEvents = [];
      }
      await this.reloadExternalEvents();
    } catch {
      // Ignore transient ContentResolver errors on background transitions.
    }
  }

  async requestCalendarPermissions(): Promise<boolean> {
    if (!this.isNative) return false;
    this.calendarBusy = true;
    try {
      const perms = await androidNative.requestCalendarPermissions();
      this.calendarPermissions = perms;
      if (perms.read) {
        this.deviceCalendars = await androidNative.listCalendars();
      }
      if (!perms.read) {
        M3eSnackbar.open('未授予日历权限，请在系统应用设置中开启。', { duration: 4000 });
      }
      await this.reloadExternalEvents();
      return perms.read && perms.write;
    } finally {
      this.calendarBusy = false;
    }
  }

  toggleReadCalendar(calendarId: string, enabled: boolean): void {
    const nextIds = enabled
      ? this.calendarPrefs.readCalendarIds.includes(calendarId)
        ? this.calendarPrefs.readCalendarIds
        : [...this.calendarPrefs.readCalendarIds, calendarId]
      : this.calendarPrefs.readCalendarIds.filter((id) => id !== calendarId);
    this.calendarPrefs = { ...this.calendarPrefs, readCalendarIds: nextIds };
    saveAndroidCalendarPrefs(this.calendarPrefs);
    void this.reloadExternalEvents();
  }

  async setCalendarPushEnabled(enabled: boolean): Promise<void> {
    if (!this.isNative) return;
    this.calendarBusy = true;
    this.calendarStatusMessage = '';
    try {
      if (!enabled) {
        this.calendarPrefs = { ...this.calendarPrefs, pushEnabled: false };
        saveAndroidCalendarPrefs(this.calendarPrefs);
        const res = await androidNative.clearPushedCalendarEvents();
        this.calendarStatusMessage =
          res.deleted > 0 ? `已关闭写入，并清理 ${res.deleted} 条由本应用推送的日程。` : '已关闭系统日历单向推送。';
        await this.reloadExternalEvents();
        return;
      }

      if (!this.calendarPermissions.read || !this.calendarPermissions.write) {
        const granted = await this.requestCalendarPermissions();
        if (!granted) return;
      }

      let targetId = this.calendarPrefs.targetCalendarId;
      const exists = targetId !== null && this.deviceCalendars.some((c) => c.id === targetId && c.writable);
      if (!exists) {
        targetId = await androidNative.ensureManagedCalendar();
        this.deviceCalendars = await androidNative.listCalendars();
      }
      this.calendarPrefs = { ...this.calendarPrefs, pushEnabled: true, targetCalendarId: targetId };
      saveAndroidCalendarPrefs(this.calendarPrefs);
      await this.pushCalendarNow(true);
      await this.reloadExternalEvents();
    } catch (err) {
      this.calendarStatusMessage = err instanceof Error ? err.message : '开启系统日历写入失败。';
    } finally {
      this.calendarBusy = false;
    }
  }

  async selectTargetCalendar(calendarId: string): Promise<void> {
    if (!this.isNative) return;
    this.calendarPrefs = { ...this.calendarPrefs, targetCalendarId: calendarId || null };
    saveAndroidCalendarPrefs(this.calendarPrefs);
    if (this.calendarPrefs.pushEnabled && calendarId) {
      await this.pushCalendarNow(true);
    }
    await this.reloadExternalEvents();
  }

  scheduleCalendarPush(delayMs = 450): void {
    if (!this.isNative) return;
    if (!this.calendarPrefs.pushEnabled || !this.calendarPrefs.targetCalendarId || !this.calendarPermissions.write) {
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
    const targetId = this.calendarPrefs.targetCalendarId;
    if (!this.calendarPrefs.pushEnabled || !targetId || !this.calendarPermissions.write) return;
    if (manual) this.calendarBusy = true;
    try {
      const items = projectCalendarPushItems(this.hosts.getState().tasks);
      const stats = await androidNative.pushCalendarTasks(targetId, items);
      if (manual) {
        this.calendarStatusMessage = `推送完成：新增 ${stats.created}、更新 ${stats.updated}、移除 ${stats.deleted}、未变 ${stats.skipped}。`;
      }
    } catch (err) {
      if (manual) {
        this.calendarStatusMessage = err instanceof Error ? err.message : '推送系统日历失败。';
      }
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
        excludeCalendarId: this.calendarPrefs.pushEnabled ? this.calendarPrefs.targetCalendarId : null,
      });
      if (seq === this.rangeSeq) {
        this.externalEvents = events;
      }
    } catch {
      if (seq === this.rangeSeq) {
        this.externalEvents = [];
      }
    }
  }

  /** Resets native calendar push rows and reminders cleanly after a full state mutation/restore if needed. */
  onTasksMutated(): void {
    if (!this.isNative) return;
    this.syncWidget();
    this.scheduleCalendarPush();
  }
}
