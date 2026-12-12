import { normalizeIconColor } from './colors';
import { normalizeRecurrenceExclusions } from './recurrence';
import { normalizeReminderOffsets } from './reminders';
import { parseYmd } from './time';
import { isPlainObject, normalizeViewConfig } from './viewConfig';
import {
  CURRENT_SCHEMA_VERSION,
  type AppSnapshot,
  type AppState,
  type BackupParseResult,
  type BackupPreviewResult,
  type ExplicitPriority,
  type MonthDayNth,
  type RecurrenceBasis,
  type RecurrenceFreq,
  type RecurrenceHolidayMode,
  type RecurrenceRule,
  type SortField,
  type Tag,
  type Task,
  type TaskStatus,
} from './types';

const VALID_STATUS: Record<TaskStatus, true> = { inbox: true, active: true, done: true, abandoned: true };
const VALID_PRIORITY: Record<ExplicitPriority, true> = {
  inherit: true,
  none: true,
  low: true,
  medium: true,
  high: true,
  urgent: true,
};
const VALID_SORT: Record<SortField, true> = { manual: true, priority: true, due: true };
const VALID_FREQ: Record<RecurrenceFreq, true> = {
  daily: true,
  weekly: true,
  monthly: true,
  yearly: true,
  interval_days: true,
};
const VALID_BASIS: Record<RecurrenceBasis, true> = { scheduled: true, completion: true };
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DT_HM_RE = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/;

function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !Object.hasOwn(Object.prototype, value);
}

function isLocalValue(value: unknown): value is string | null | undefined {
  return value == null || (typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.test(value) && parseYmd(value) !== null);
}

function sanitizeRecurrence(raw: unknown): RecurrenceRule | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.freq !== 'string' || !Object.hasOwn(VALID_FREQ, raw.freq)) return null;
  const interval =
    typeof raw.interval === 'number' && Number.isInteger(raw.interval) && raw.interval >= 1 && raw.interval <= 365
      ? raw.interval
      : 1;
  const basis: RecurrenceBasis = typeof raw.basis === 'string' && Object.hasOwn(VALID_BASIS, raw.basis)
    ? (raw.basis as RecurrenceBasis)
    : 'scheduled';
  const weekdays = Array.isArray(raw.weekdays)
    ? [
        ...new Set(
          raw.weekdays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6),
        ),
      ]
    : undefined;
  const anchorDay =
    typeof raw.anchorDay === 'number' && Number.isInteger(raw.anchorDay) && raw.anchorDay >= 1 && raw.anchorDay <= 31
      ? raw.anchorDay
      : undefined;
  // Whitelist fields here; the recurrence normalizer validates optional limits,
  // calendar fields, nth weekdays and exclusions for all creation paths.
  return normalizeRecurrenceExclusions({
    freq: raw.freq as RecurrenceFreq,
    interval,
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(Array.isArray(raw.skipWeekdays) ? { skipWeekdays: raw.skipWeekdays as number[] } : {}),
    ...(Array.isArray(raw.skipDates) ? { skipDates: raw.skipDates as string[] } : {}),
    ...(anchorDay !== undefined ? { anchorDay } : {}),
    monthDayNth: raw.monthDayNth as MonthDayNth | undefined,
    endDate: raw.endDate as string | undefined,
    maxCount: raw.maxCount as number | undefined,
    completedCount: raw.completedCount as number | undefined,
    calendar: raw.calendar as RecurrenceRule['calendar'],
    lunarMonth: raw.lunarMonth as number | undefined,
    lunarDay: raw.lunarDay as number | undefined,
    lunarLeap: raw.lunarLeap as boolean | undefined,
    holidayMode: raw.holidayMode as RecurrenceHolidayMode | undefined,
    basis,
    resetChildrenOnRepeat: raw.resetChildrenOnRepeat === true,
  });
}

function validDeletion(value: unknown): boolean {
  return value == null || (typeof value === 'string' && parseYmd(value) !== null && Number.isFinite(Date.parse(value)));
}

export function sanitizeTask(raw: unknown): Task | null {
  if (!isPlainObject(raw)) return null;
  if (!isRecordId(raw.id) || (raw.parentId != null && !isRecordId(raw.parentId))) return null;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return null;
  if (!validDeletion(raw.deletedAt)) return null;
  const status = raw.status as TaskStatus;
  if (typeof status !== 'string' || !Object.hasOwn(VALID_STATUS, status)) return null;
  const priority = (raw.priority ?? 'inherit') as ExplicitPriority;
  if (typeof priority !== 'string' || !Object.hasOwn(VALID_PRIORITY, priority)) return null;
  const childSortOverride = typeof raw.childSortOverride === 'string' && Object.hasOwn(VALID_SORT, raw.childSortOverride)
    ? raw.childSortOverride as SortField : null;
  const { scheduledAt, scheduledEndAt, dueAt } = raw;
  if (!isLocalValue(scheduledAt) || !isLocalValue(scheduledEndAt) || !isLocalValue(dueAt)) return null;
  const scheduledHasTime = !!scheduledAt && scheduledAt.length > 10;
  if (scheduledEndAt && (!scheduledAt || (scheduledEndAt.length > 10) !== scheduledHasTime || scheduledEndAt < scheduledAt)) {
    return null;
  }
  const nowFallback = typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString();
  const reminderTime =
    typeof raw.reminderTime === 'string' && HHMM_RE.test(raw.reminderTime) ? raw.reminderTime : null;
  const reminderOffsets = Array.isArray(raw.reminderOffsets) ? normalizeReminderOffsets(raw.reminderOffsets) : [];
  const iconColor = normalizeIconColor(raw.iconColor);
  const abandonedAt =
    status === 'abandoned' &&
    typeof raw.abandonedAt === 'string' &&
    raw.abandonedAt.trim().length > 0 &&
    Number.isFinite(Date.parse(raw.abandonedAt))
      ? raw.abandonedAt
      : null;
  const snoozedUntil =
    status !== 'done' &&
    status !== 'abandoned' &&
    typeof raw.snoozedUntil === 'string' &&
    LOCAL_DT_HM_RE.test(raw.snoozedUntil) &&
    parseYmd(raw.snoozedUntil.slice(0, 10)) !== null
      ? raw.snoozedUntil
      : null;
  const task: Task = {
    id: raw.id,
    parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0,
    title: raw.title,
    note: typeof raw.note === 'string' ? raw.note : '',
    ...(iconColor !== undefined ? { iconColor } : {}),
    status,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    abandonedAt,
    priority,
    isPinned: raw.isPinned === true,
    pinnedOrder:
      typeof raw.pinnedOrder === 'number' && Number.isFinite(raw.pinnedOrder) ? raw.pinnedOrder : null,
    isFocused: raw.isFocused === true,
    focusedDate: typeof raw.focusedDate === 'string' ? raw.focusedDate : null,
    focusOrder:
      typeof raw.focusOrder === 'number' && Number.isFinite(raw.focusOrder) ? raw.focusOrder : null,
    scheduledAt: scheduledAt ?? null,
    scheduledEndAt: scheduledEndAt ?? null,
    scheduledHasTime,
    dueAt: dueAt ?? null,
    dueHasTime: !!dueAt && dueAt.length > 10,
    recurrence: sanitizeRecurrence(raw.recurrence),
    ...(reminderTime !== null ? { reminderTime } : {}),
    ...(reminderOffsets.length > 0 ? { reminderOffsets } : {}),
    snoozedUntil,
    tagIds: Array.isArray(raw.tagIds) ? [...new Set(raw.tagIds.filter(isRecordId))] : [],
    childSortOverride,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowFallback,
    updatedAt: nowFallback,
    deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
    rev: typeof raw.rev === 'number' && Number.isInteger(raw.rev) && raw.rev >= 1 ? raw.rev : 1,
  };
  if (raw.clearDue === true && !dueAt) {
    task.clearDue = true;
  }
  if (raw.syncToDeviceCalendar === true) {
    task.syncToDeviceCalendar = true;
  }
  if (raw.isList === true) {
    task.isList = true;
  }
  if (raw.nonCompletable === true) {
    task.isList = true;
    task.nonCompletable = true;
    if (task.status === 'done' || task.status === 'abandoned') {
      task.status = 'active';
      task.completedAt = null;
      task.abandonedAt = null;
    }
    task.recurrence = null;
    task.isFocused = false;
    task.focusedDate = null;
    task.focusOrder = null;
    delete task.reminderOffsets;
    task.snoozedUntil = null;
  }
  if (typeof raw.externalIcsUid === 'string') {
    task.externalIcsUid = raw.externalIcsUid;
  }
  if (typeof raw.externalIcsRecurrenceId === 'string') {
    task.externalIcsRecurrenceId = raw.externalIcsRecurrenceId;
  }
  return task;
}

export function sanitizeTag(raw: unknown): Tag | null {
  if (!isPlainObject(raw)) return null;
  if (!isRecordId(raw.id)) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (!validDeletion(raw.deletedAt)) return null;
  const nowFallback = typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString();
  return {
    id: raw.id,
    name: raw.name.trim(),
    color: typeof raw.color === 'string' ? raw.color : null,
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowFallback,
    updatedAt: nowFallback,
    deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
    rev: typeof raw.rev === 'number' && Number.isInteger(raw.rev) && raw.rev >= 1 ? raw.rev : 1,
  };
}

function decodeSnapshot(
  rawJson: string,
): { ok: true; state: AppState; schemaVersion: number; exportedAt: string } | Extract<BackupPreviewResult, { ok: false }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, reason: 'INVALID_JSON', message: '文件不是有效的 JSON 格式。' };
  }
  if (!isPlainObject(parsed) || typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion)) {
    return { ok: false, reason: 'INVALID_SHAPE', message: '缺少有效的 schemaVersion 字段。' };
  }
  if (parsed.schemaVersion > CURRENT_SCHEMA_VERSION || parsed.schemaVersion < 1) {
    return {
      ok: false,
      reason: 'UNSUPPORTED_VERSION',
      message: `不支持的备份版本 v${parsed.schemaVersion}（当前仅支持 v1–v${CURRENT_SCHEMA_VERSION}）。`,
    };
  }
  if (!Array.isArray(parsed.tasks) || !Array.isArray(parsed.tags)) {
    return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件缺少 tasks 或 tags 列表。' };
  }

  const tags: Record<string, Tag> = {};
  for (const item of parsed.tags) {
    const tag = sanitizeTag(item);
    if (!tag || Object.hasOwn(tags, tag.id)) {
      return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中包含损坏或重复的标签条目。' };
    }
    tags[tag.id] = tag;
  }
  const tasks: Record<string, Task> = {};
  for (const item of parsed.tasks) {
    const task = sanitizeTask(item);
    if (!task || Object.hasOwn(tasks, task.id)) {
      return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中包含损坏或重复的待办条目。' };
    }
    if (task.tagIds.length) task.tagIds = task.tagIds.filter((id) => tags[id]?.deletedAt === null);
    tasks[task.id] = task;
  }

  // Follow each parent edge once. A trashed child may outlive its purged parent.
  const checked = new Set<string>();
  const path = new Set<string>();
  for (const task of Object.values(tasks)) {
    let current: Task | undefined = task;
    while (current && !checked.has(current.id)) {
      if (path.has(current.id)) {
        return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中的待办层级存在循环。' };
      }
      path.add(current.id);
      if (current.parentId === null) break;
      const parent: Task | undefined = tasks[current.parentId];
      if (current.deletedAt === null) {
        if (!parent || parent.deletedAt !== null) {
          return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中的待办缺少有效父项。' };
        }
        parent.isList = true;
      }
      current = parent;
    }
    for (const id of path) checked.add(id);
    path.clear();
  }

  // Accept both v2 `viewConfig` and v1 `prefs`.
  const rawConfig = 'viewConfig' in parsed ? parsed.viewConfig : parsed.prefs;
  if (rawConfig !== undefined && !isPlainObject(rawConfig)) {
    return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中的界面配置格式损坏。' };
  }

  return {
    ok: true,
    schemaVersion: parsed.schemaVersion,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    state: { tasks, tags, viewConfig: normalizeViewConfig(rawConfig) },
  };
}

export function exportSnapshot(state: AppState, exportedAt: string): string {
  const snapshot: AppSnapshot = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    tasks: Object.values(state.tasks).map((t) => {
      const copy = { ...t, recurrence: t.recurrence ? normalizeRecurrenceExclusions(t.recurrence) : null };
      if (!copy.isList) delete copy.isList;
      if (!copy.nonCompletable) delete copy.nonCompletable;
      return copy;
    }),
    tags: Object.values(state.tags),
    viewConfig: normalizeViewConfig(state.viewConfig),
  };
  return JSON.stringify(snapshot, null, 2);
}

export function previewSnapshot(rawJson: string): BackupPreviewResult {
  const decoded = decodeSnapshot(rawJson);
  if (!decoded.ok) return decoded;
  let active = 0;
  let inbox = 0;
  let done = 0;
  let abandoned = 0;
  let trash = 0;
  for (const t of Object.values(decoded.state.tasks)) {
    if (t.deletedAt !== null) trash += 1;
    else if (t.status === 'active') active += 1;
    else if (t.status === 'inbox') inbox += 1;
    else if (t.status === 'abandoned') abandoned += 1;
    else done += 1;
  }
  const tags = Object.values(decoded.state.tags).filter((t) => t.deletedAt === null).length;
  return {
    ok: true,
    schemaVersion: decoded.schemaVersion,
    exportedAt: decoded.exportedAt,
    counts: {
      active,
      inbox,
      done,
      abandoned,
      trash,
      tags,
      customPages: decoded.state.viewConfig.customPages.length,
    },
  };
}

export function parseSnapshotToState(rawJson: string): BackupParseResult {
  const decoded = decodeSnapshot(rawJson);
  return decoded.ok ? { ok: true, state: decoded.state } : decoded;
}
