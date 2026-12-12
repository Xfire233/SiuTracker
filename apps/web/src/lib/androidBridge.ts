import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CalendarPushItem, ScheduledReminder, WidgetSummary } from '@siutracker/core';
import { setWifiCheckOverride } from './syncController.svelte';
import { setCredentialStoreOverride, type CredentialRememberMode, type StoredSyncSecrets } from './syncStorage';
import { setHttpPortOverride } from './webHttp';

export type NativeSecretSlot = 'sync' | 'ai';

export interface AndroidReminderStatus {
  notificationsGranted: boolean;
  canScheduleExactAlarms: boolean;
  sdkInt: number;
  scheduledCount?: number;
}

export interface AndroidCalendarPermissions {
  read: boolean;
  write: boolean;
}

export interface AndroidDeviceCalendar {
  id: string;
  displayName: string;
  accountName: string;
  accountType: string;
  colorHex: string;
  writable: boolean;
  isLocal: boolean;
  isManaged: boolean;
}

export interface ExternalCalendarEvent {
  instanceId: string;
  eventId: string;
  calendarId: string;
  calendarName: string;
  colorHex: string;
  title: string;
  description: string;
  allDay: boolean;
  startYmd: string;
  endYmd: string;
  startTimeHm: string | null;
  endTimeHm: string | null;
}

export interface CalendarPushStats {
  created: number;
  updated: number;
  deleted: number;
  skipped: number;
}

export interface PendingCaptureItem {
  id: string;
  title: string;
  note: string;
  source: 'share' | 'widget';
  createdAtIso: string;
}

export interface PendingReminderAction {
  id: string;
  taskId: string;
  action: 'snooze_15m' | 'snooze_tomorrow' | 'complete';
  snoozedUntilIso: string | null;
  createdAtIso: string;
}

export interface AndroidCalendarPrefs {
  readCalendarIds: string[];
  pushEnabled: boolean;
  targetCalendarId: string | null;
  cleanupPending?: boolean;
  readFailed?: boolean;
}

interface SiuTrackerNativePluginContract {
  saveExportFile(options: { filename: string; mime: string; content: string }): Promise<{ saved: boolean }>;
  httpRequest(options: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: string | null;
  }): Promise<{ status: number; headers: Record<string, string>; body: string }>;
  loadSecrets(options: { mode: CredentialRememberMode; slot?: NativeSecretSlot }): Promise<{
    found: boolean;
    password?: string;
    rawKeyB64?: string | null;
  }>;
  saveSecrets(options: {
    mode: CredentialRememberMode;
    slot?: NativeSecretSlot;
    password: string;
    rawKeyB64: string | null;
  }): Promise<void>;
  clearSecrets(options?: { slot?: NativeSecretSlot }): Promise<void>;
  isWifiConnected(): Promise<{ isWifi: boolean }>;
  getReminderStatus(): Promise<AndroidReminderStatus>;
  requestReminderPermission(): Promise<AndroidReminderStatus>;
  openExactAlarmSettings(): Promise<void>;
  syncReminders(options: { enabled: boolean; items: ScheduledReminder[] }): Promise<AndroidReminderStatus>;
  getCalendarPermissions(): Promise<AndroidCalendarPermissions>;
  requestCalendarPermissions(): Promise<AndroidCalendarPermissions>;
  listCalendars(): Promise<{ calendars: AndroidDeviceCalendar[] }>;
  ensureManagedCalendar(): Promise<{ calendarId: string }>;
  readCalendarEvents(options: {
    calendarIds: string[];
    startYmd: string;
    endYmd: string;
  }): Promise<{ events: ExternalCalendarEvent[] }>;
  pushCalendarTasks(options: {
    targetCalendarId: string;
    items: Omit<CalendarPushItem, 'fingerprint'>[];
  }): Promise<CalendarPushStats>;
  clearPushedCalendarEvents(): Promise<{ deleted: number }>;
  peekCaptureQueue(): Promise<{ items: PendingCaptureItem[] }>;
  ackCaptureQueue(options: { ids: string[] }): Promise<void>;
  peekReminderActions(): Promise<{ items: PendingReminderAction[] }>;
  ackReminderActions(options: { ids: string[] }): Promise<void>;
  updateWidgetSummary(summary: WidgetSummary): Promise<void>;
  consumeLaunchTaskId(): Promise<{ taskId: string | null }>;
  exitApp(): Promise<void>;
  addListener(eventName: 'appResumed' | 'appPaused' | 'hardwareBack' | 'queueChanged', listener: () => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'openTask', listener: (payload: { taskId?: string }) => void): Promise<PluginListenerHandle>;
}

const nativePlugin = registerPlugin<SiuTrackerNativePluginContract>('SiuTrackerNative');
const KEY_CALENDAR_PREFS = 'siutracker.local.androidCalendar.v1';

let overridesInstalled = false;

export function isAndroidNative(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/** Only cancelling the system document picker resolves to false. */
export async function saveExportFile(filename: string, mime: string, content: string): Promise<boolean> {
  if (!isAndroidNative()) throw new Error('仅 Android 应用支持系统文件保存。');
  const { saved } = await nativePlugin.saveExportFile({ filename, mime, content });
  return saved;
}

/** Wires native OkHttp (CORS-free WebDAV), Android Keystore credential storage, and Wi-Fi state before app mount. */
export function installAndroidOverrides(): void {
  if (!isAndroidNative() || overridesInstalled) return;
  overridesInstalled = true;

  setHttpPortOverride({
    async request(req) {
      return nativePlugin.httpRequest({
        method: req.method,
        url: req.url,
        headers: req.headers ?? {},
        body: req.body ?? null,
      });
    },
  });

  setCredentialStoreOverride({
    async read(mode: CredentialRememberMode): Promise<StoredSyncSecrets | null> {
      const res = await nativePlugin.loadSecrets({ mode, slot: 'sync' });
      if (!res.found) return null;
      return { password: res.password ?? '', rawKeyB64: res.rawKeyB64 ?? null };
    },
    async write(mode: CredentialRememberMode, secrets: StoredSyncSecrets): Promise<void> {
      await nativePlugin.saveSecrets({
        mode,
        slot: 'sync',
        password: secrets.password,
        rawKeyB64: secrets.rawKeyB64,
      });
    },
    async clear(): Promise<void> {
      await nativePlugin.clearSecrets({ slot: 'sync' });
    },
  });

  setWifiCheckOverride(async () => {
    const res = await nativePlugin.isWifiConnected();
    return Boolean(res.isWifi);
  });
}

export function loadAndroidCalendarPrefs(): AndroidCalendarPrefs {
  try {
    const raw = localStorage.getItem(KEY_CALENDAR_PREFS);
    if (raw === null) return { readCalendarIds: [], pushEnabled: false, targetCalendarId: null };
    const parsed = JSON.parse(raw) as Partial<AndroidCalendarPrefs>;
    if (!Array.isArray(parsed.readCalendarIds) || typeof parsed.pushEnabled !== 'boolean' ||
        !parsed.readCalendarIds.every((id) => typeof id === 'string' && /^\d+$/.test(id)) ||
        (parsed.targetCalendarId !== null && (typeof parsed.targetCalendarId !== 'string' || !/^\d+$/.test(parsed.targetCalendarId))) ||
        (parsed.pushEnabled && !parsed.targetCalendarId)) {
      throw new Error('日历绑定数据无法识别');
    }
    return {
      readCalendarIds: parsed.readCalendarIds,
      pushEnabled: parsed.pushEnabled,
      cleanupPending: !parsed.pushEnabled && parsed.cleanupPending === true,
      targetCalendarId: parsed.targetCalendarId,
    };
  } catch {
    return { readCalendarIds: [], pushEnabled: false, targetCalendarId: null, readFailed: true };
  }
}

export function saveAndroidCalendarPrefs(prefs: AndroidCalendarPrefs): boolean {
  try {
    localStorage.setItem(KEY_CALENDAR_PREFS, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export const androidNative = {
  loadSecrets: (mode: CredentialRememberMode, slot: NativeSecretSlot = 'sync') =>
    nativePlugin.loadSecrets({ mode, slot }),
  saveSecrets: (
    mode: CredentialRememberMode,
    password: string,
    rawKeyB64: string | null = null,
    slot: NativeSecretSlot = 'sync',
  ) => nativePlugin.saveSecrets({ mode, slot, password, rawKeyB64 }),
  clearSecrets: (slot: NativeSecretSlot = 'sync') => nativePlugin.clearSecrets({ slot }),
  getReminderStatus: () => nativePlugin.getReminderStatus(),
  requestReminderPermission: () => nativePlugin.requestReminderPermission(),
  openExactAlarmSettings: () => nativePlugin.openExactAlarmSettings(),
  syncReminders: (enabled: boolean, items: ScheduledReminder[]) =>
    nativePlugin.syncReminders({ enabled, items }),
  getCalendarPermissions: () => nativePlugin.getCalendarPermissions(),
  requestCalendarPermissions: () => nativePlugin.requestCalendarPermissions(),
  listCalendars: async () => (await nativePlugin.listCalendars()).calendars,
  ensureManagedCalendar: async () => (await nativePlugin.ensureManagedCalendar()).calendarId,
  readCalendarEvents: async (options: {
    calendarIds: string[];
    startYmd: string;
    endYmd: string;
  }) => (await nativePlugin.readCalendarEvents(options)).events,
  pushCalendarTasks: (targetCalendarId: string, items: CalendarPushItem[]) =>
    nativePlugin.pushCalendarTasks({ targetCalendarId, items: items.map(({ fingerprint: _fingerprint, ...row }) => row) }),
  clearPushedCalendarEvents: () => nativePlugin.clearPushedCalendarEvents(),
  peekCaptureQueue: async () => (await nativePlugin.peekCaptureQueue()).items,
  ackCaptureQueue: (ids: string[]) => nativePlugin.ackCaptureQueue({ ids }),
  peekReminderActions: async () => (await nativePlugin.peekReminderActions()).items,
  ackReminderActions: (ids: string[]) => nativePlugin.ackReminderActions({ ids }),
  updateWidgetSummary: (summary: WidgetSummary) => nativePlugin.updateWidgetSummary(summary),
  consumeLaunchTaskId: async () => (await nativePlugin.consumeLaunchTaskId()).taskId,
  exitApp: () => nativePlugin.exitApp(),
  onAppResumed: (cb: () => void) => nativePlugin.addListener('appResumed', cb),
  onAppPaused: (cb: () => void) => nativePlugin.addListener('appPaused', cb),
  onQueueChanged: (cb: () => void) => nativePlugin.addListener('queueChanged', cb),
  onHardwareBack: (cb: () => void) => nativePlugin.addListener('hardwareBack', cb),
  onOpenTask: (cb: (taskId: string) => void) =>
    nativePlugin.addListener('openTask', (payload) => {
      if (payload?.taskId) cb(payload.taskId);
    }),
};
