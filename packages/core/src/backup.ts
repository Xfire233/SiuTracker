import { isPlainObject, normalizeViewConfig } from './viewConfig';
import {
  CURRENT_SCHEMA_VERSION,
  type AppSnapshot,
  type AppState,
  type BackupParseResult,
  type BackupPreviewResult,
  type ExplicitPriority,
  type RecurrenceBasis,
  type RecurrenceFreq,
  type RecurrenceRule,
  type SortField,
  type Tag,
  type Task,
  type TaskStatus,
} from './types';

const VALID_STATUS: Record<TaskStatus, true> = { inbox: true, active: true, done: true };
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
  interval_days: true,
};
const VALID_BASIS: Record<RecurrenceBasis, true> = { scheduled: true, completion: true };
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function sanitizeRecurrence(raw: unknown): RecurrenceRule | null {
  if (!isPlainObject(raw)) return null;
  if (!VALID_FREQ[raw.freq as RecurrenceFreq]) return null;
  const interval =
    typeof raw.interval === 'number' && Number.isInteger(raw.interval) && raw.interval >= 1 && raw.interval <= 365
      ? raw.interval
      : 1;
  const basis: RecurrenceBasis = VALID_BASIS[raw.basis as RecurrenceBasis]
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
  return {
    freq: raw.freq as RecurrenceFreq,
    interval,
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(anchorDay !== undefined ? { anchorDay } : {}),
    basis,
    resetChildrenOnRepeat: Boolean(raw.resetChildrenOnRepeat),
  };
}

export function sanitizeTask(raw: unknown): Task | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.title !== 'string') return null;
  const status = raw.status as TaskStatus;
  if (!VALID_STATUS[status]) return null;
  const priority = (raw.priority ?? 'inherit') as ExplicitPriority;
  if (!VALID_PRIORITY[priority]) return null;
  const childSortOverride =
    raw.childSortOverride === null || raw.childSortOverride === undefined
      ? null
      : VALID_SORT[raw.childSortOverride as SortField]
        ? (raw.childSortOverride as SortField)
        : null;
  const nowFallback = typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString();
  const reminderTime =
    typeof raw.reminderTime === 'string' && HHMM_RE.test(raw.reminderTime) ? raw.reminderTime : null;
  const task: Task = {
    id: raw.id,
    parentId: typeof raw.parentId === 'string' ? raw.parentId : null,
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0,
    title: raw.title,
    note: typeof raw.note === 'string' ? raw.note : '',
    status,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    priority,
    isPinned: Boolean(raw.isPinned),
    pinnedOrder:
      typeof raw.pinnedOrder === 'number' && Number.isFinite(raw.pinnedOrder) ? raw.pinnedOrder : null,
    isFocused: Boolean(raw.isFocused),
    focusedDate: typeof raw.focusedDate === 'string' ? raw.focusedDate : null,
    focusOrder:
      typeof raw.focusOrder === 'number' && Number.isFinite(raw.focusOrder) ? raw.focusOrder : null,
    scheduledAt: typeof raw.scheduledAt === 'string' ? raw.scheduledAt : null,
    scheduledEndAt: typeof raw.scheduledEndAt === 'string' ? raw.scheduledEndAt : null,
    scheduledHasTime: Boolean(raw.scheduledHasTime),
    dueAt: typeof raw.dueAt === 'string' ? raw.dueAt : null,
    dueHasTime: Boolean(raw.dueHasTime),
    recurrence: sanitizeRecurrence(raw.recurrence),
    ...(reminderTime !== null ? { reminderTime } : {}),
    tagIds: Array.isArray(raw.tagIds) ? raw.tagIds.filter((x): x is string => typeof x === 'string') : [],
    childSortOverride,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowFallback,
    updatedAt: nowFallback,
    deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
    rev: typeof raw.rev === 'number' && Number.isInteger(raw.rev) && raw.rev >= 1 ? raw.rev : 1,
  };
  if (raw.clearDue === true) {
    task.clearDue = true;
  }
  if (raw.syncToDeviceCalendar === true) {
    task.syncToDeviceCalendar = true;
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
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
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
): { ok: true; snapshot: AppSnapshot } | Extract<BackupPreviewResult, { ok: false }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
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

  const tasks: Task[] = [];
  for (const item of parsed.tasks) {
    const clean = sanitizeTask(item);
    if (!clean) {
      return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中包含格式损坏的待办条目。' };
    }
    tasks.push(clean);
  }

  const tags: Tag[] = [];
  for (const item of parsed.tags) {
    const clean = sanitizeTag(item);
    if (!clean) {
      return { ok: false, reason: 'INVALID_SHAPE', message: '备份文件中包含格式损坏的标签条目。' };
    }
    tags.push(clean);
  }

  // Accept both v2 `viewConfig` and v1 `prefs`.
  const rawConfig = 'viewConfig' in parsed ? parsed.viewConfig : parsed.prefs;

  return {
    ok: true,
    snapshot: {
      schemaVersion: parsed.schemaVersion,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      tasks,
      tags,
      viewConfig: normalizeViewConfig(rawConfig),
    },
  };
}

export function exportSnapshot(state: AppState, exportedAt: string): string {
  const snapshot: AppSnapshot = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    tasks: Object.values(state.tasks).map((t) => ({
      ...t,
      recurrence: t.recurrence
        ? {
            ...t.recurrence,
            ...(t.recurrence.weekdays ? { weekdays: [...t.recurrence.weekdays] } : {}),
          }
        : null,
      tagIds: [...t.tagIds],
    })),
    tags: Object.values(state.tags).map((t) => ({ ...t })),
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
  let trash = 0;
  for (const t of decoded.snapshot.tasks) {
    if (t.deletedAt !== null) trash += 1;
    else if (t.status === 'active') active += 1;
    else if (t.status === 'inbox') inbox += 1;
    else done += 1;
  }
  const tags = decoded.snapshot.tags.filter((t) => t.deletedAt === null).length;
  return {
    ok: true,
    schemaVersion: decoded.snapshot.schemaVersion,
    exportedAt: decoded.snapshot.exportedAt,
    counts: {
      active,
      inbox,
      done,
      trash,
      tags,
      customPages: decoded.snapshot.viewConfig.customPages.length,
    },
  };
}

export function parseSnapshotToState(rawJson: string): BackupParseResult {
  const decoded = decodeSnapshot(rawJson);
  if (!decoded.ok) return decoded;
  const tags: Record<string, Tag> = {};
  for (const tag of decoded.snapshot.tags) {
    tags[tag.id] = tag;
  }
  const tasks: Record<string, Task> = {};
  for (const task of decoded.snapshot.tasks) {
    tasks[task.id] = {
      ...task,
      tagIds: task.tagIds.filter((id) => tags[id] !== undefined && tags[id].deletedAt === null),
    };
  }
  return {
    ok: true,
    state: {
      tasks,
      tags,
      viewConfig: decoded.snapshot.viewConfig,
    },
  };
}
