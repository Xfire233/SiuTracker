import { createEmptyPrefs } from './tree';
import {
  CURRENT_SCHEMA_VERSION,
  type AppSnapshot,
  type AppState,
  type BackupParseResult,
  type BackupPreviewResult,
  type ExplicitPriority,
  type M1ViewPrefs,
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeTask(raw: unknown): Task | null {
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
  return task;
}

function sanitizeTag(raw: unknown): Tag | null {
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

function sanitizePrefs(raw: unknown): M1ViewPrefs {
  const defaults = createEmptyPrefs();
  if (!isPlainObject(raw)) return defaults;
  const defaultSort = VALID_SORT[raw.defaultSort as SortField]
    ? (raw.defaultSort as SortField)
    : defaults.defaultSort;
  const dest =
    isPlainObject(raw.createDefaults) &&
    (raw.createDefaults.defaultDestination === 'inbox' ||
      raw.createDefaults.defaultDestination === 'active')
      ? raw.createDefaults.defaultDestination
      : defaults.createDefaults.defaultDestination;
  const recentTargets = Array.isArray(raw.recentTargets)
    ? raw.recentTargets
        .filter(
          (r): r is { kind: 'parent' | 'tag'; id: string } =>
            isPlainObject(r) && (r.kind === 'parent' || r.kind === 'tag') && typeof r.id === 'string',
        )
        .slice(0, 5)
    : [];
  return {
    defaultSort,
    showCompleted: typeof raw.showCompleted === 'boolean' ? raw.showCompleted : defaults.showCompleted,
    priorityTint: typeof raw.priorityTint === 'boolean' ? raw.priorityTint : defaults.priorityTint,
    createDefaults: { defaultDestination: dest },
    recentTargets,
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
      message: `不支持的备份版本 v${parsed.schemaVersion}（当前仅支持 v${CURRENT_SCHEMA_VERSION}）。`,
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

  return {
    ok: true,
    snapshot: {
      schemaVersion: parsed.schemaVersion,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      tasks,
      tags,
      prefs: sanitizePrefs(parsed.prefs),
    },
  };
}

export function exportSnapshot(state: AppState, exportedAt: string): string {
  const snapshot: AppSnapshot = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    tasks: Object.values(state.tasks).map((t) => ({ ...t, tagIds: [...t.tagIds] })),
    tags: Object.values(state.tags).map((t) => ({ ...t })),
    prefs: sanitizePrefs(state.prefs),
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
    counts: { active, inbox, done, trash, tags },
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
      prefs: decoded.snapshot.prefs,
    },
  };
}
