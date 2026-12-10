import type { IdGenerator } from './ports';
import { resolveEffectivePriority } from './priority';
import { matchesTaskFilter } from './search';
import { createTag, findTagByName, listActiveTags, normalizeTagName } from './tags';
import { addDaysYmd, isDueOverdue, parseYmd, resolveDue } from './time';
import {
  createTask,
  getBreadcrumb,
  isInInboxScope,
  moveTask,
  softDeleteTask,
  toggleTaskDone,
  triageInboxTask,
  updateTask,
} from './tree';
import type {
  AppState,
  EffectivePriority,
  ExplicitPriority,
  RecurrenceBasis,
  RecurrenceFreq,
  RecurrenceRule,
  Tag,
  Task,
  TaskFilterSpec,
  TaskPatch,
  TaskStatus,
} from './types';

export const MAX_PROPOSAL_OPS = 50;

const VALID_STATUSES = new Set<TaskStatus>(['inbox', 'active', 'done']);
const VALID_EXPLICIT_PRIOS = new Set<ExplicitPriority>(['inherit', 'none', 'low', 'medium', 'high', 'urgent']);
const VALID_EFFECTIVE_PRIOS = new Set<EffectivePriority>(['none', 'low', 'medium', 'high', 'urgent']);
const VALID_REC_FREQS = new Set<RecurrenceFreq>(['daily', 'weekly', 'monthly', 'interval_days']);
const VALID_REC_BASES = new Set<RecurrenceBasis>(['scheduled', 'completion']);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DT_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const PRIO_LABELS: Readonly<Record<ExplicitPriority, string>> = {
  inherit: '继承祖先',
  none: '显式无',
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
};

const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  inbox: '收集箱',
  active: '活跃',
  done: '已完成',
};

export interface CreateTaskProposalOp {
  op: 'create_task';
  tempId?: string;
  parentId?: string | null;
  parentTempId?: string;
  title: string;
  note?: string;
  status?: 'inbox' | 'active';
  priority?: ExplicitPriority;
  isPinned?: boolean;
  isFocused?: boolean;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  scheduledHasTime?: boolean;
  dueAt?: string | null;
  dueHasTime?: boolean;
  recurrence?: RecurrenceRule | null;
  reminderTime?: string | null;
  tagIds?: string[];
  tagNames?: string[];
}

export interface UpdateTaskProposalOp {
  op: 'update_task';
  taskId: string;
  patch: TaskPatch;
  tagNames?: string[];
}

export interface MoveTaskProposalOp {
  op: 'move_task';
  taskId: string;
  newParentId: string | null;
  newParentTempId?: string;
  targetScope?: 'active' | 'inbox';
}

export interface TriageInboxProposalOp {
  op: 'triage_inbox';
  taskId: string;
  targetParentId: string | null;
  targetParentTempId?: string;
  addTagIds?: string[];
  addTagNames?: string[];
  priority?: ExplicitPriority;
  isFocused?: boolean;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  scheduledHasTime?: boolean;
  dueAt?: string | null;
  dueHasTime?: boolean;
}

export interface ToggleDoneProposalOp {
  op: 'toggle_done';
  taskId: string;
  stopRecurrence?: boolean;
}

export interface SoftDeleteTaskProposalOp {
  op: 'soft_delete_task';
  taskId: string;
}

export interface CreateTagProposalOp {
  op: 'create_tag';
  name: string;
  color?: string | null;
}

export type ProposalOp =
  | CreateTaskProposalOp
  | UpdateTaskProposalOp
  | MoveTaskProposalOp
  | TriageInboxProposalOp
  | ToggleDoneProposalOp
  | SoftDeleteTaskProposalOp
  | CreateTagProposalOp;

export interface ProposalBaseSnapshot {
  taskRevs: Record<string, number | null>;
  tagRevs: Record<string, number | null>;
}

export interface ProposalFieldDelta {
  field: string;
  before: string;
  after: string;
}

export interface ProposalDiffItem {
  index: number;
  op: ProposalOp['op'];
  targetId: string | null;
  targetTitle: string;
  label: string;
  changes: ProposalFieldDelta[];
}

export interface Proposal {
  id: string;
  summary: string;
  createdAt: string;
  operations: ProposalOp[];
  diffs: ProposalDiffItem[];
  base: ProposalBaseSnapshot;
  /** Preview state computed at proposal creation; verified fresh before commit. */
  previewState: AppState;
  warnings: string[];
}

export interface ProposalBuildContext {
  nowIso: string;
  todayYmd: string;
  nextId: IdGenerator;
}

export type ProposalBuildResult =
  | { ok: true; proposal: Proposal }
  | { ok: false; errors: string[] };

export type ProposalStaleness =
  | { stale: false }
  | { stale: true; reasons: string[] };

export type ProposalCommitResult =
  | { ok: true; state: AppState; undoLabel: string }
  | { ok: false; reason: 'STALE'; reasons: string[]; message: string };

export interface AiToolContext {
  nowIso: string;
  todayYmd: string;
  nowLocalIso: string;
  nextId: IdGenerator;
  allowWrite: boolean;
}

export interface AiToolDefinition {
  name: string;
  mode: 'read' | 'write';
  description: string;
  inputSchema: Record<string, unknown>;
}

export type AiToolExecutionResult =
  | {
      ok: true;
      data: unknown;
      mutated: boolean;
      nextState?: AppState;
    }
  | {
      ok: false;
      code: 'UNKNOWN_TOOL' | 'WRITE_DISABLED' | 'INVALID_ARGS' | 'NOT_FOUND' | 'VALIDATION_FAILED' | 'STALE';
      message: string;
      details?: string[];
    };

export const AI_TOOL_DEFINITIONS: readonly AiToolDefinition[] = [
  {
    name: 'list_tasks',
    mode: 'read',
    description: 'List tasks with optional orthogonal filters (status, parentId, tagId, priority, focusedOnly, hasDue, hasDate, limit).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['inbox', 'active', 'done'] },
        parentId: { type: ['string', 'null'] },
        tagId: { type: 'string' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] },
        focusedOnly: { type: 'boolean' },
        hasDue: { type: 'boolean' },
        hasDate: { type: 'boolean' },
        includeDeleted: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_task',
    mode: 'read',
    description: 'Fetch a single task by id including note, effectivePriority, effectiveDue, breadcrumb, direct children, and rev.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tags',
    mode: 'read',
    description: 'List all active flat tags.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'search_tasks',
    mode: 'read',
    description: 'Search live tasks by text query (title/note/tag) and orthogonal filters.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        statuses: { type: 'array', items: { type: 'string', enum: ['inbox', 'active', 'done'] } },
        priorities: { type: 'array', items: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] } },
        tagIds: { type: 'array', items: { type: 'string' } },
        tagMatch: { type: 'string', enum: ['any', 'all'] },
        dueState: { type: 'string', enum: ['any', 'has-due', 'no-due', 'overdue', 'today', 'week'] },
        dateState: { type: 'string', enum: ['any', 'has-date', 'no-date'] },
        focusedOnly: { type: 'boolean' },
        pinnedOnly: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_focus_and_inbox',
    mode: 'read',
    description: 'Return current Daily Focus tasks (with carried-over flag), Inbox tasks, active tags, and top-level candidate parent tasks.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_overdue_and_upcoming',
    mode: 'read',
    description: 'Return overdue tasks, upcoming tasks within `days` (default 7), and dateless urgent/high-priority tasks separately.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 0, maximum: 90 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'propose_changes',
    mode: 'read',
    description: 'Validate a batch of task/tag operations through core invariants and return a structured Proposal diff and base rev snapshot without mutating data.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        operations: { type: 'array', minItems: 1, maxItems: MAX_PROPOSAL_OPS, items: { type: 'object' } },
      },
      required: ['operations'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_changes',
    mode: 'write',
    description: 'Apply a validated batch of task/tag operations atomically. Refused unless write mode is explicitly enabled (--allow-write), unless dryRun is true. Optional expectedBase blocks blind writes on stale rev.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        operations: { type: 'array', minItems: 1, maxItems: MAX_PROPOSAL_OPS, items: { type: 'object' } },
        dryRun: { type: 'boolean' },
        expectedBase: {
          type: 'object',
          properties: {
            taskRevs: { type: 'object', additionalProperties: { type: ['integer', 'null'] } },
            tagRevs: { type: 'object', additionalProperties: { type: ['integer', 'null'] } },
          },
          required: ['taskRevs', 'tagRevs'],
        },
      },
      required: ['operations'],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidDateOrLocalIso(value: string): boolean {
  if (YMD_RE.test(value)) return parseYmd(value) !== null;
  if (LOCAL_DT_RE.test(value)) return parseYmd(value.slice(0, 10)) !== null;
  return false;
}

function hasTimePart(value: string): boolean {
  return value.includes('T');
}

function validateRecurrence(raw: unknown, path: string, errors: string[]): RecurrenceRule | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!isRecord(raw)) {
    errors.push(`${path}.recurrence 必须为对象或 null。`);
    return undefined;
  }
  const freq = raw.freq;
  if (typeof freq !== 'string' || !VALID_REC_FREQS.has(freq as RecurrenceFreq)) {
    errors.push(`${path}.recurrence.freq 无效。`);
    return undefined;
  }
  const interval = typeof raw.interval === 'number' && Number.isInteger(raw.interval) && raw.interval >= 1 && raw.interval <= 365
    ? raw.interval
    : 1;
  const basis: RecurrenceBasis =
    typeof raw.basis === 'string' && VALID_REC_BASES.has(raw.basis as RecurrenceBasis)
      ? (raw.basis as RecurrenceBasis)
      : 'scheduled';
  let weekdays: number[] | undefined;
  if (raw.weekdays !== undefined) {
    if (!Array.isArray(raw.weekdays) || raw.weekdays.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)) {
      errors.push(`${path}.recurrence.weekdays 须为 0–6 整数数组。`);
      return undefined;
    }
    weekdays = [...new Set(raw.weekdays)];
  }
  const anchorDay =
    typeof raw.anchorDay === 'number' && Number.isInteger(raw.anchorDay) && raw.anchorDay >= 1 && raw.anchorDay <= 31
      ? raw.anchorDay
      : undefined;
  return {
    freq: freq as RecurrenceFreq,
    interval,
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(anchorDay !== undefined ? { anchorDay } : {}),
    basis,
    resetChildrenOnRepeat: raw.resetChildrenOnRepeat === true,
  };
}

function readOptionalDate(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): string | null | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  if (typeof val !== 'string' || !isValidDateOrLocalIso(val.trim())) {
    errors.push(`${path}.${key} 日期格式无效（需 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm）。`);
    return undefined;
  }
  return val.trim();
}

function readStringArray(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): string[] | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.some((x) => typeof x !== 'string')) {
    errors.push(`${path}.${key} 必须为字符串数组。`);
    return undefined;
  }
  return val.map((x) => x.trim()).filter(Boolean);
}

/** Validates and normalizes untrusted operation records (from LLM JSON, MCP, CLI, or local HTTP API). */
export function validateRawProposalOperations(
  rawOps: unknown,
): { ok: true; operations: ProposalOp[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(rawOps) || rawOps.length === 0) {
    return { ok: false, errors: ['operations 必须为非空数组。'] };
  }
  if (rawOps.length > MAX_PROPOSAL_OPS) {
    return { ok: false, errors: [`单次 Proposal 最多包含 ${MAX_PROPOSAL_OPS} 条操作（当前 ${rawOps.length} 条）。`] };
  }
  const errors: string[] = [];
  const operations: ProposalOp[] = [];

  for (let i = 0; i < rawOps.length; i++) {
    const raw = rawOps[i];
    const path = `operations[${i}]`;
    if (!isRecord(raw) || typeof raw.op !== 'string') {
      errors.push(`${path} 缺少有效的 op 字段。`);
      continue;
    }

    switch (raw.op) {
      case 'create_task': {
        const title = typeof raw.title === 'string' ? raw.title.trim() : '';
        if (!title) {
          errors.push(`${path}.title 不能为空。`);
          continue;
        }
        if (raw.status !== undefined && raw.status !== 'inbox' && raw.status !== 'active') {
          errors.push(`${path}.status 仅允许 inbox 或 active。`);
          continue;
        }
        if (raw.priority !== undefined && (typeof raw.priority !== 'string' || !VALID_EXPLICIT_PRIOS.has(raw.priority as ExplicitPriority))) {
          errors.push(`${path}.priority 无效。`);
          continue;
        }
        if (raw.parentId !== undefined && raw.parentId !== null && typeof raw.parentId !== 'string') {
          errors.push(`${path}.parentId 须为字符串或 null。`);
          continue;
        }
        if (raw.parentTempId !== undefined && typeof raw.parentTempId !== 'string') {
          errors.push(`${path}.parentTempId 须为字符串。`);
          continue;
        }
        const scheduledAt = readOptionalDate(raw, 'scheduledAt', path, errors);
        const scheduledEndAt = readOptionalDate(raw, 'scheduledEndAt', path, errors);
        const dueAt = readOptionalDate(raw, 'dueAt', path, errors);
        const recurrence = validateRecurrence(raw.recurrence, path, errors);
        const tagIds = readStringArray(raw, 'tagIds', path, errors);
        const tagNames = readStringArray(raw, 'tagNames', path, errors);
        let reminderTime: string | null | undefined;
        if (raw.reminderTime !== undefined) {
          if (raw.reminderTime === null || raw.reminderTime === '') reminderTime = null;
          else if (typeof raw.reminderTime === 'string' && HM_RE.test(raw.reminderTime.trim())) reminderTime = raw.reminderTime.trim();
          else errors.push(`${path}.reminderTime 需为 HH:mm。`);
        }
        operations.push({
          op: 'create_task',
          ...(typeof raw.tempId === 'string' && raw.tempId.trim() ? { tempId: raw.tempId.trim() } : {}),
          ...(raw.parentId !== undefined ? { parentId: raw.parentId } : {}),
          ...(typeof raw.parentTempId === 'string' && raw.parentTempId.trim() ? { parentTempId: raw.parentTempId.trim() } : {}),
          title,
          ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
          ...(raw.status !== undefined ? { status: raw.status } : {}),
          ...(raw.priority !== undefined ? { priority: raw.priority as ExplicitPriority } : {}),
          ...(typeof raw.isPinned === 'boolean' ? { isPinned: raw.isPinned } : {}),
          ...(typeof raw.isFocused === 'boolean' ? { isFocused: raw.isFocused } : {}),
          ...(scheduledAt !== undefined ? { scheduledAt } : {}),
          ...(scheduledEndAt !== undefined ? { scheduledEndAt } : {}),
          ...(typeof raw.scheduledHasTime === 'boolean'
            ? { scheduledHasTime: raw.scheduledHasTime }
            : scheduledAt
              ? { scheduledHasTime: hasTimePart(scheduledAt) }
              : {}),
          ...(dueAt !== undefined ? { dueAt } : {}),
          ...(typeof raw.dueHasTime === 'boolean'
            ? { dueHasTime: raw.dueHasTime }
            : dueAt
              ? { dueHasTime: hasTimePart(dueAt) }
              : {}),
          ...(recurrence !== undefined ? { recurrence } : {}),
          ...(reminderTime !== undefined ? { reminderTime } : {}),
          ...(tagIds ? { tagIds } : {}),
          ...(tagNames ? { tagNames } : {}),
        });
        break;
      }

      case 'update_task': {
        if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
          errors.push(`${path}.taskId 不能为空。`);
          continue;
        }
        if (!isRecord(raw.patch)) {
          errors.push(`${path}.patch 必须为对象。`);
          continue;
        }
        const p = raw.patch;
        const patch: TaskPatch = {};
        if (p.title !== undefined) {
          if (typeof p.title !== 'string' || !p.title.trim()) errors.push(`${path}.patch.title 不能为空。`);
          else patch.title = p.title.trim();
        }
        if (p.note !== undefined) {
          if (typeof p.note !== 'string') errors.push(`${path}.patch.note 须为字符串。`);
          else patch.note = p.note;
        }
        if (p.priority !== undefined) {
          if (typeof p.priority !== 'string' || !VALID_EXPLICIT_PRIOS.has(p.priority as ExplicitPriority)) {
            errors.push(`${path}.patch.priority 无效。`);
          } else {
            patch.priority = p.priority as ExplicitPriority;
          }
        }
        if (p.isPinned !== undefined) {
          if (typeof p.isPinned !== 'boolean') errors.push(`${path}.patch.isPinned 须为布尔值。`);
          else patch.isPinned = p.isPinned;
        }
        if (p.isFocused !== undefined) {
          if (typeof p.isFocused !== 'boolean') errors.push(`${path}.patch.isFocused 须为布尔值。`);
          else patch.isFocused = p.isFocused;
        }
        const scheduledAt = readOptionalDate(p, 'scheduledAt', `${path}.patch`, errors);
        const scheduledEndAt = readOptionalDate(p, 'scheduledEndAt', `${path}.patch`, errors);
        const dueAt = readOptionalDate(p, 'dueAt', `${path}.patch`, errors);
        if (scheduledAt !== undefined) {
          patch.scheduledAt = scheduledAt;
          patch.scheduledHasTime =
            typeof p.scheduledHasTime === 'boolean' ? p.scheduledHasTime : scheduledAt !== null && hasTimePart(scheduledAt);
        }
        if (scheduledEndAt !== undefined) patch.scheduledEndAt = scheduledEndAt;
        if (dueAt !== undefined) {
          patch.dueAt = dueAt;
          patch.dueHasTime = typeof p.dueHasTime === 'boolean' ? p.dueHasTime : dueAt !== null && hasTimePart(dueAt);
        }
        if (p.clearDue !== undefined) {
          if (typeof p.clearDue !== 'boolean') errors.push(`${path}.patch.clearDue 须为布尔值。`);
          else patch.clearDue = p.clearDue;
        }
        const recurrence = validateRecurrence(p.recurrence, `${path}.patch`, errors);
        if (recurrence !== undefined) patch.recurrence = recurrence;
        if (p.reminderTime !== undefined) {
          if (p.reminderTime === null || p.reminderTime === '') patch.reminderTime = null;
          else if (typeof p.reminderTime === 'string' && HM_RE.test(p.reminderTime.trim())) patch.reminderTime = p.reminderTime.trim();
          else errors.push(`${path}.patch.reminderTime 需为 HH:mm。`);
        }
        const tagIds = readStringArray(p, 'tagIds', `${path}.patch`, errors);
        if (tagIds !== undefined) patch.tagIds = tagIds;
        const tagNames = readStringArray(raw, 'tagNames', path, errors);
        if (p.syncToDeviceCalendar !== undefined) {
          if (typeof p.syncToDeviceCalendar !== 'boolean') errors.push(`${path}.patch.syncToDeviceCalendar 须为布尔值。`);
          else patch.syncToDeviceCalendar = p.syncToDeviceCalendar;
        }
        operations.push({
          op: 'update_task',
          taskId: raw.taskId.trim(),
          patch,
          ...(tagNames ? { tagNames } : {}),
        });
        break;
      }

      case 'move_task': {
        if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
          errors.push(`${path}.taskId 不能为空。`);
          continue;
        }
        const newParentTempId =
          typeof raw.newParentTempId === 'string' && raw.newParentTempId.trim()
            ? raw.newParentTempId.trim()
            : undefined;
        const newParentId =
          raw.newParentId === undefined || raw.newParentId === null
            ? null
            : typeof raw.newParentId === 'string'
              ? raw.newParentId.trim() || null
              : (() => {
                  errors.push(`${path}.newParentId 须为字符串或 null。`);
                  return null;
                })();
        if (raw.targetScope !== undefined && raw.targetScope !== 'active' && raw.targetScope !== 'inbox') {
          errors.push(`${path}.targetScope 仅允许 active 或 inbox。`);
          continue;
        }
        operations.push({
          op: 'move_task',
          taskId: raw.taskId.trim(),
          newParentId,
          ...(newParentTempId ? { newParentTempId } : {}),
          ...(raw.targetScope ? { targetScope: raw.targetScope } : {}),
        });
        break;
      }

      case 'triage_inbox': {
        if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
          errors.push(`${path}.taskId 不能为空。`);
          continue;
        }
        const targetParentTempId =
          typeof raw.targetParentTempId === 'string' && raw.targetParentTempId.trim()
            ? raw.targetParentTempId.trim()
            : undefined;
        const targetParentId =
          raw.targetParentId === undefined || raw.targetParentId === null
            ? null
            : typeof raw.targetParentId === 'string'
              ? raw.targetParentId.trim() || null
              : (() => {
                  errors.push(`${path}.targetParentId 须为字符串或 null。`);
                  return null;
                })();
        if (raw.priority !== undefined && (typeof raw.priority !== 'string' || !VALID_EXPLICIT_PRIOS.has(raw.priority as ExplicitPriority))) {
          errors.push(`${path}.priority 无效。`);
          continue;
        }
        const addTagIds = readStringArray(raw, 'addTagIds', path, errors);
        const addTagNames = readStringArray(raw, 'addTagNames', path, errors);
        const scheduledAt = readOptionalDate(raw, 'scheduledAt', path, errors);
        const scheduledEndAt = readOptionalDate(raw, 'scheduledEndAt', path, errors);
        const dueAt = readOptionalDate(raw, 'dueAt', path, errors);
        operations.push({
          op: 'triage_inbox',
          taskId: raw.taskId.trim(),
          targetParentId,
          ...(targetParentTempId ? { targetParentTempId } : {}),
          ...(addTagIds ? { addTagIds } : {}),
          ...(addTagNames ? { addTagNames } : {}),
          ...(raw.priority !== undefined ? { priority: raw.priority as ExplicitPriority } : {}),
          ...(typeof raw.isFocused === 'boolean' ? { isFocused: raw.isFocused } : {}),
          ...(scheduledAt !== undefined ? { scheduledAt } : {}),
          ...(scheduledEndAt !== undefined ? { scheduledEndAt } : {}),
          ...(typeof raw.scheduledHasTime === 'boolean'
            ? { scheduledHasTime: raw.scheduledHasTime }
            : scheduledAt
              ? { scheduledHasTime: hasTimePart(scheduledAt) }
              : {}),
          ...(dueAt !== undefined ? { dueAt } : {}),
          ...(typeof raw.dueHasTime === 'boolean'
            ? { dueHasTime: raw.dueHasTime }
            : dueAt
              ? { dueHasTime: hasTimePart(dueAt) }
              : {}),
        });
        break;
      }

      case 'toggle_done': {
        if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
          errors.push(`${path}.taskId 不能为空。`);
          continue;
        }
        operations.push({
          op: 'toggle_done',
          taskId: raw.taskId.trim(),
          ...(raw.stopRecurrence === true ? { stopRecurrence: true } : {}),
        });
        break;
      }

      case 'soft_delete_task': {
        if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
          errors.push(`${path}.taskId 不能为空。`);
          continue;
        }
        operations.push({ op: 'soft_delete_task', taskId: raw.taskId.trim() });
        break;
      }

      case 'create_tag': {
        const name = typeof raw.name === 'string' ? normalizeTagName(raw.name) : '';
        if (!name) {
          errors.push(`${path}.name 不能为空。`);
          continue;
        }
        const color =
          raw.color === undefined || raw.color === null
            ? null
            : typeof raw.color === 'string'
              ? raw.color.trim() || null
              : null;
        operations.push({ op: 'create_tag', name, color });
        break;
      }

      default:
        errors.push(`${path}.op 不支持的操作类型「${raw.op}」（不允许不可逆彻底删除）。`);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, operations };
}

function recordTaskBaseRev(original: AppState, base: ProposalBaseSnapshot, taskId: string): void {
  if (taskId in base.taskRevs) return;
  const existing = original.tasks[taskId];
  base.taskRevs[taskId] = existing && existing.deletedAt === null ? existing.rev : null;
}

function recordAncestorChain(original: AppState, base: ProposalBaseSnapshot, startId: string | null): void {
  let cursor = startId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    recordTaskBaseRev(original, base, cursor);
    cursor = original.tasks[cursor]?.parentId ?? null;
  }
}

function recordTagBaseRev(original: AppState, base: ProposalBaseSnapshot, tagId: string): void {
  if (tagId in base.tagRevs) return;
  const existing = original.tags[tagId];
  base.tagRevs[tagId] = existing && existing.deletedAt === null ? existing.rev : null;
}

function parentLabel(state: AppState, parentId: string | null): string {
  if (parentId === null) return '根层';
  return state.tasks[parentId]?.title ?? parentId;
}

function formatTagList(state: AppState, ids: readonly string[]): string {
  if (ids.length === 0) return '无';
  return ids.map((id) => `#${state.tags[id]?.name ?? id}`).join(' ');
}

function resolveOrCreateTagNames(
  original: AppState,
  current: AppState,
  base: ProposalBaseSnapshot,
  names: readonly string[],
  ctx: ProposalBuildContext,
  warnings: string[],
): { state: AppState; ids: string[] } {
  let state = current;
  const ids: string[] = [];
  for (const rawName of names) {
    const clean = normalizeTagName(rawName);
    if (!clean) continue;
    const found = findTagByName(state.tags, clean);
    if (found) {
      if (original.tags[found.id]) recordTagBaseRev(original, base, found.id);
      ids.push(found.id);
      continue;
    }
    const created = createTag(state, clean, null, ctx.nowIso, ctx.nextId);
    if (created.tag) {
      state = created.state;
      ids.push(created.tag.id);
      warnings.push(`将自动新建标签 #${created.tag.name}`);
    }
  }
  return { state, ids };
}

function diffTaskFields(beforeState: AppState, afterState: AppState, before: Task, after: Task): ProposalFieldDelta[] {
  const changes: ProposalFieldDelta[] = [];
  if (before.title !== after.title) changes.push({ field: '标题', before: before.title, after: after.title });
  if (before.status !== after.status) {
    changes.push({ field: '状态', before: STATUS_LABELS[before.status], after: STATUS_LABELS[after.status] });
  }
  if (before.parentId !== after.parentId) {
    changes.push({
      field: '父待办',
      before: parentLabel(beforeState, before.parentId),
      after: parentLabel(afterState, after.parentId),
    });
  }
  if (before.priority !== after.priority) {
    changes.push({ field: '优先级', before: PRIO_LABELS[before.priority], after: PRIO_LABELS[after.priority] });
  }
  if (before.isFocused !== after.isFocused) {
    changes.push({ field: '今日焦点', before: before.isFocused ? '是' : '否', after: after.isFocused ? '是' : '否' });
  }
  if (before.isPinned !== after.isPinned) {
    changes.push({ field: '置顶', before: before.isPinned ? '是' : '否', after: after.isPinned ? '是' : '否' });
  }
  const bSched = before.scheduledAt ? `${before.scheduledAt}${before.scheduledEndAt ? ` ~ ${before.scheduledEndAt}` : ''}` : '无';
  const aSched = after.scheduledAt ? `${after.scheduledAt}${after.scheduledEndAt ? ` ~ ${after.scheduledEndAt}` : ''}` : '无';
  if (bSched !== aSched) changes.push({ field: '计划时间', before: bSched, after: aSched });
  const bDue = before.dueAt ?? (before.clearDue ? '无（已清除）' : '沿用计划/无');
  const aDue = after.dueAt ?? (after.clearDue ? '无（已清除）' : '沿用计划/无');
  if (bDue !== aDue) changes.push({ field: '截止时间', before: bDue, after: aDue });
  if (before.tagIds.join(',') !== after.tagIds.join(',')) {
    changes.push({ field: '标签', before: formatTagList(beforeState, before.tagIds), after: formatTagList(afterState, after.tagIds) });
  }
  if (before.note !== after.note) {
    changes.push({
      field: '备注',
      before: before.note ? `${before.note.slice(0, 40)}${before.note.length > 40 ? '…' : ''}` : '空',
      after: after.note ? `${after.note.slice(0, 40)}${after.note.length > 40 ? '…' : ''}` : '空',
    });
  }
  if ((before.recurrence ? JSON.stringify(before.recurrence) : '') !== (after.recurrence ? JSON.stringify(after.recurrence) : '')) {
    changes.push({
      field: '重复规则',
      before: before.recurrence ? `${before.recurrence.freq}/${before.recurrence.interval}` : '无',
      after: after.recurrence ? `${after.recurrence.freq}/${after.recurrence.interval}` : '无',
    });
  }
  return changes;
}

/**
 * Validates operations sequentially through canonical `@siutracker/core` domain reducers,
 * recording exact base revisions for optimistic staleness detection before commit.
 */
export function buildProposal(
  state: AppState,
  input: { summary?: string; operations: ProposalOp[] },
  ctx: ProposalBuildContext,
): ProposalBuildResult {
  if (input.operations.length === 0) {
    return { ok: false, errors: ['Proposal 至少需要一条操作。'] };
  }
  if (input.operations.length > MAX_PROPOSAL_OPS) {
    return { ok: false, errors: [`单次 Proposal 最多包含 ${MAX_PROPOSAL_OPS} 条操作。`] };
  }

  let working = state;
  const base: ProposalBaseSnapshot = { taskRevs: {}, tagRevs: {} };
  const tempIds = new Map<string, string>();
  const diffs: ProposalDiffItem[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  for (let i = 0; i < input.operations.length; i++) {
    const op = input.operations[i]!;
    const labelPrefix = `第 ${i + 1} 步`;

    switch (op.op) {
      case 'create_tag': {
        const existing = findTagByName(working.tags, op.name);
        if (existing) {
          if (state.tags[existing.id]) recordTagBaseRev(state, base, existing.id);
          warnings.push(`标签 #${existing.name} 已存在，将直接复用。`);
          diffs.push({
            index: i,
            op: op.op,
            targetId: existing.id,
            targetTitle: `#${existing.name}`,
            label: '复用标签',
            changes: [],
          });
          break;
        }
        const created = createTag(working, op.name, op.color ?? null, ctx.nowIso, ctx.nextId);
        if (!created.tag) {
          errors.push(`${labelPrefix}：标签名称无效。`);
          break;
        }
        working = created.state;
        diffs.push({
          index: i,
          op: op.op,
          targetId: created.tag.id,
          targetTitle: `#${created.tag.name}`,
          label: '新建标签',
          changes: [{ field: '名称', before: '—', after: `#${created.tag.name}` }],
        });
        break;
      }

      case 'create_task': {
        if (op.tempId && tempIds.has(op.tempId)) {
          errors.push(`${labelPrefix}：tempId「${op.tempId}」重复。`);
          break;
        }
        let parentId: string | null = op.parentId ?? null;
        if (op.parentTempId) {
          const resolved = tempIds.get(op.parentTempId);
          if (!resolved) {
            errors.push(`${labelPrefix}：未找到前置 parentTempId「${op.parentTempId}」。`);
            break;
          }
          parentId = resolved;
        } else if (parentId !== null) {
          const parent = working.tasks[parentId];
          if (!parent || parent.deletedAt !== null) {
            errors.push(`${labelPrefix}：父待办 ${parentId} 不存在或已删除。`);
            break;
          }
          if (state.tasks[parentId]) recordAncestorChain(state, base, parentId);
        }

        const resolvedTagIds: string[] = [];
        if (op.tagIds) {
          let badTag = false;
          for (const tid of op.tagIds) {
            const t = working.tags[tid];
            if (!t || t.deletedAt !== null) {
              errors.push(`${labelPrefix}：标签 ${tid} 不存在或已删除。`);
              badTag = true;
              break;
            }
            if (state.tags[tid]) recordTagBaseRev(state, base, tid);
            resolvedTagIds.push(tid);
          }
          if (badTag) break;
        }
        if (op.tagNames && op.tagNames.length > 0) {
          const tagRes = resolveOrCreateTagNames(state, working, base, op.tagNames, ctx, warnings);
          working = tagRes.state;
          resolvedTagIds.push(...tagRes.ids);
        }

        const created = createTask(
          working,
          {
            parentId,
            title: op.title,
            note: op.note,
            status: op.status ?? (parentId && isInInboxScope(working.tasks, parentId) ? 'inbox' : 'active'),
            priority: op.priority,
            isPinned: op.isPinned,
            isFocused: op.isFocused,
            scheduledAt: op.scheduledAt,
            scheduledEndAt: op.scheduledEndAt,
            scheduledHasTime: op.scheduledHasTime,
            dueAt: op.dueAt,
            dueHasTime: op.dueHasTime,
            recurrence: op.recurrence,
            reminderTime: op.reminderTime,
            tagIds: [...new Set(resolvedTagIds)],
          },
          ctx.nowIso,
          ctx.todayYmd,
          ctx.nextId,
        );
        if (!created.task) {
          errors.push(`${labelPrefix}：创建待办「${op.title}」失败。`);
          break;
        }
        if (op.tempId) tempIds.set(op.tempId, created.task.id);
        working = created.state;
        const changes: ProposalFieldDelta[] = [
          { field: '位置', before: '—', after: `${STATUS_LABELS[created.task.status]} · ${parentLabel(working, created.task.parentId)}` },
        ];
        if (created.task.priority !== 'inherit') {
          changes.push({ field: '优先级', before: '—', after: PRIO_LABELS[created.task.priority] });
        }
        if (created.task.scheduledAt) {
          changes.push({ field: '计划时间', before: '—', after: created.task.scheduledAt });
        }
        if (created.task.dueAt) {
          changes.push({ field: '截止时间', before: '—', after: created.task.dueAt });
        }
        if (created.task.isFocused) {
          changes.push({ field: '今日焦点', before: '—', after: '是' });
        }
        if (created.task.tagIds.length > 0) {
          changes.push({ field: '标签', before: '—', after: formatTagList(working, created.task.tagIds) });
        }
        diffs.push({
          index: i,
          op: op.op,
          targetId: created.task.id,
          targetTitle: created.task.title,
          label: parentId ? '新增子待办' : '新增待办',
          changes,
        });
        break;
      }

      case 'update_task': {
        const before = working.tasks[op.taskId];
        if (!before || before.deletedAt !== null) {
          errors.push(`${labelPrefix}：待办 ${op.taskId} 不存在或已删除。`);
          break;
        }
        if (state.tasks[op.taskId]) recordTaskBaseRev(state, base, op.taskId);
        const beforeState = working;
        const patch: TaskPatch = { ...op.patch };
        if (patch.tagIds) {
          let badTag = false;
          for (const tid of patch.tagIds) {
            const t = working.tags[tid];
            if (!t || t.deletedAt !== null) {
              errors.push(`${labelPrefix}：标签 ${tid} 不存在或已删除。`);
              badTag = true;
              break;
            }
            if (state.tags[tid]) recordTagBaseRev(state, base, tid);
          }
          if (badTag) break;
        }
        if (op.tagNames && op.tagNames.length > 0) {
          const tagRes = resolveOrCreateTagNames(state, working, base, op.tagNames, ctx, warnings);
          working = tagRes.state;
          patch.tagIds = [...new Set([...(patch.tagIds ?? before.tagIds), ...tagRes.ids])];
        }
        const next = updateTask(working, op.taskId, patch, ctx.nowIso, ctx.todayYmd);
        const after = next.tasks[op.taskId]!;
        working = next;
        diffs.push({
          index: i,
          op: op.op,
          targetId: after.id,
          targetTitle: after.title,
          label: '修改待办',
          changes: diffTaskFields(beforeState, working, before, after),
        });
        break;
      }

      case 'move_task': {
        const before = working.tasks[op.taskId];
        if (!before || before.deletedAt !== null) {
          errors.push(`${labelPrefix}：待办 ${op.taskId} 不存在或已删除。`);
          break;
        }
        if (state.tasks[op.taskId]) recordAncestorChain(state, base, op.taskId);
        let newParentId: string | null = op.newParentId;
        if (op.newParentTempId) {
          const resolved = tempIds.get(op.newParentTempId);
          if (!resolved) {
            errors.push(`${labelPrefix}：未找到前置 newParentTempId「${op.newParentTempId}」。`);
            break;
          }
          newParentId = resolved;
        } else if (newParentId !== null) {
          if (state.tasks[newParentId]) recordAncestorChain(state, base, newParentId);
        }
        const beforeState = working;
        const moved = moveTask(working, op.taskId, newParentId, { targetScope: op.targetScope }, ctx.nowIso);
        if (!moved.ok) {
          errors.push(
            moved.reason === 'CYCLE'
              ? `${labelPrefix}：移动「${before.title}」会形成父子环，已拦截。`
              : `${labelPrefix}：移动「${before.title}」失败（${moved.reason}）。`,
          );
          break;
        }
        working = moved.state;
        const after = working.tasks[op.taskId]!;
        diffs.push({
          index: i,
          op: op.op,
          targetId: after.id,
          targetTitle: after.title,
          label: '移动待办',
          changes: diffTaskFields(beforeState, working, before, after),
        });
        break;
      }

      case 'triage_inbox': {
        const before = working.tasks[op.taskId];
        if (!before || before.deletedAt !== null) {
          errors.push(`${labelPrefix}：收集箱待办 ${op.taskId} 不存在或已删除。`);
          break;
        }
        if (state.tasks[op.taskId]) recordAncestorChain(state, base, op.taskId);
        let targetParentId: string | null = op.targetParentId;
        if (op.targetParentTempId) {
          const resolved = tempIds.get(op.targetParentTempId);
          if (!resolved) {
            errors.push(`${labelPrefix}：未找到前置 targetParentTempId「${op.targetParentTempId}」。`);
            break;
          }
          targetParentId = resolved;
        } else if (targetParentId !== null) {
          const parent = working.tasks[targetParentId];
          if (!parent || parent.deletedAt !== null) {
            errors.push(`${labelPrefix}：目标父待办 ${targetParentId} 不存在或已删除。`);
            break;
          }
          if (isInInboxScope(working.tasks, targetParentId)) {
            errors.push(`${labelPrefix}：归类目标父待办「${parent.title}」仍在收集箱内。`);
            break;
          }
          if (state.tasks[targetParentId]) recordAncestorChain(state, base, targetParentId);
        }

        const beforeState = working;
        const extraTagIds: string[] = [];
        if (op.addTagIds) {
          let badTag = false;
          for (const tid of op.addTagIds) {
            const t = working.tags[tid];
            if (!t || t.deletedAt !== null) {
              errors.push(`${labelPrefix}：标签 ${tid} 不存在或已删除。`);
              badTag = true;
              break;
            }
            if (state.tags[tid]) recordTagBaseRev(state, base, tid);
            extraTagIds.push(tid);
          }
          if (badTag) break;
        }
        if (op.addTagNames && op.addTagNames.length > 0) {
          const tagRes = resolveOrCreateTagNames(state, working, base, op.addTagNames, ctx, warnings);
          working = tagRes.state;
          extraTagIds.push(...tagRes.ids);
        }

        const triaged = triageInboxTask(
          working,
          op.taskId,
          { parentId: targetParentId, addTagId: extraTagIds[0] },
          ctx.nowIso,
          ctx.todayYmd,
        );
        if (!triaged.ok) {
          errors.push(
            triaged.reason === 'CYCLE'
              ? `${labelPrefix}：归类「${before.title}」会形成父子环，已拦截。`
              : `${labelPrefix}：归类「${before.title}」失败（${triaged.reason}）。`,
          );
          break;
        }
        working = triaged.state;
        const currentAfterMove = working.tasks[op.taskId]!;
        const mergedTags = [...new Set([...currentAfterMove.tagIds, ...extraTagIds])];
        const hasExtraPatch =
          mergedTags.length !== currentAfterMove.tagIds.length ||
          op.priority !== undefined ||
          op.isFocused !== undefined ||
          op.scheduledAt !== undefined ||
          op.scheduledEndAt !== undefined ||
          op.dueAt !== undefined;
        if (hasExtraPatch) {
          working = updateTask(
            working,
            op.taskId,
            {
              ...(mergedTags.length !== currentAfterMove.tagIds.length ? { tagIds: mergedTags } : {}),
              ...(op.priority !== undefined ? { priority: op.priority } : {}),
              ...(op.isFocused !== undefined ? { isFocused: op.isFocused } : {}),
              ...(op.scheduledAt !== undefined
                ? { scheduledAt: op.scheduledAt, scheduledHasTime: op.scheduledHasTime ?? (op.scheduledAt !== null && hasTimePart(op.scheduledAt)) }
                : {}),
              ...(op.scheduledEndAt !== undefined ? { scheduledEndAt: op.scheduledEndAt } : {}),
              ...(op.dueAt !== undefined
                ? { dueAt: op.dueAt, dueHasTime: op.dueHasTime ?? (op.dueAt !== null && hasTimePart(op.dueAt)) }
                : {}),
            },
            ctx.nowIso,
            ctx.todayYmd,
          );
        }
        const after = working.tasks[op.taskId]!;
        diffs.push({
          index: i,
          op: op.op,
          targetId: after.id,
          targetTitle: after.title,
          label: '整理归类',
          changes: diffTaskFields(beforeState, working, before, after),
        });
        break;
      }

      case 'toggle_done': {
        const before = working.tasks[op.taskId];
        if (!before || before.deletedAt !== null) {
          errors.push(`${labelPrefix}：待办 ${op.taskId} 不存在或已删除。`);
          break;
        }
        if (state.tasks[op.taskId]) recordTaskBaseRev(state, base, op.taskId);
        const beforeState = working;
        const toggled = toggleTaskDone(working, op.taskId, ctx.nowIso, ctx.todayYmd, {
          stopRecurrence: op.stopRecurrence,
        });
        working = toggled.state;
        const after = working.tasks[op.taskId]!;
        const changes = diffTaskFields(beforeState, working, before, after);
        if (toggled.repeatedNextDate) {
          changes.push({ field: '下一期推进', before: '—', after: toggled.repeatedNextDate });
        }
        diffs.push({
          index: i,
          op: op.op,
          targetId: after.id,
          targetTitle: after.title,
          label: before.status === 'done' ? '恢复未完成' : '标记完成',
          changes,
        });
        break;
      }

      case 'soft_delete_task': {
        const before = working.tasks[op.taskId];
        if (!before || before.deletedAt !== null) {
          errors.push(`${labelPrefix}：待办 ${op.taskId} 不存在或已删除。`);
          break;
        }
        if (state.tasks[op.taskId]) recordTaskBaseRev(state, base, op.taskId);
        working = softDeleteTask(working, op.taskId, ctx.nowIso);
        diffs.push({
          index: i,
          op: op.op,
          targetId: before.id,
          targetTitle: before.title,
          label: '移入回收站',
          changes: [{ field: '状态', before: STATUS_LABELS[before.status], after: '回收站（可恢复）' }],
        });
        break;
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const summary = input.summary?.trim() || `AI 变更提案（${diffs.length} 项）`;
  return {
    ok: true,
    proposal: {
      id: ctx.nextId(),
      summary,
      createdAt: ctx.nowIso,
      operations: input.operations,
      diffs,
      base,
      previewState: working,
      warnings,
    },
  };
}

/** Checks whether any task/tag revision observed while building `proposal` has changed or been deleted. */
export function checkProposalStaleness(
  currentState: AppState,
  base: ProposalBaseSnapshot,
): ProposalStaleness {
  const reasons: string[] = [];
  for (const [taskId, expectedRev] of Object.entries(base.taskRevs)) {
    const live = currentState.tasks[taskId];
    const currentRev = live && live.deletedAt === null ? live.rev : null;
    if (currentRev !== expectedRev) {
      const name = live?.title ?? taskId;
      reasons.push(
        currentRev === null
          ? `待办「${name}」在预览后已被删除。`
          : `待办「${name}」在预览后已被修改（rev ${expectedRev} → ${currentRev}）。`,
      );
    }
  }
  for (const [tagId, expectedRev] of Object.entries(base.tagRevs)) {
    const live = currentState.tags[tagId];
    const currentRev = live && live.deletedAt === null ? live.rev : null;
    if (currentRev !== expectedRev) {
      const name = live?.name ?? tagId;
      reasons.push(
        currentRev === null
          ? `标签 #${name} 在预览后已被删除。`
          : `标签 #${name} 在预览后已被修改（rev ${expectedRev} → ${currentRev}）。`,
      );
    }
  }
  return reasons.length > 0 ? { stale: true, reasons } : { stale: false };
}

/** Atomically accepts a previously previewed Proposal unless any referenced target went stale. */
export function commitProposal(currentState: AppState, proposal: Proposal): ProposalCommitResult {
  const staleness = checkProposalStaleness(currentState, proposal.base);
  if (staleness.stale) {
    return {
      ok: false,
      reason: 'STALE',
      reasons: staleness.reasons,
      message: '预览期间目标待办或标签已变更，已阻止盲写；请先重新计算差异后再确认。',
    };
  }
  return {
    ok: true,
    state: proposal.previewState,
    undoLabel: `AI：${proposal.summary}`,
  };
}

/** Rebuilds an existing Proposal against the latest state so the user can re-verify updated diffs. */
export function recomputeProposal(
  currentState: AppState,
  proposal: Proposal,
  ctx: ProposalBuildContext,
): ProposalBuildResult {
  return buildProposal(
    currentState,
    { summary: proposal.summary, operations: proposal.operations },
    ctx,
  );
}

function summarizeTask(
  state: AppState,
  task: Task,
  todayYmd: string,
  nowLocalIso: string,
  childCounts: Map<string, number>,
) {
  const eff = resolveEffectivePriority(task.id, state.tasks);
  const due = resolveDue(task);
  return {
    id: task.id,
    parentId: task.parentId,
    title: task.title,
    status: task.status,
    priority: task.priority,
    effectivePriority: eff.value,
    isPinned: task.isPinned,
    isFocused: task.isFocused,
    focusedDate: task.focusedDate,
    isCarriedFocus: task.isFocused && task.status !== 'done' && task.focusedDate !== null && task.focusedDate < todayYmd,
    scheduledAt: task.scheduledAt,
    scheduledEndAt: task.scheduledEndAt,
    scheduledHasTime: task.scheduledHasTime,
    dueAt: task.dueAt,
    effectiveDue: due?.value ?? null,
    overdue: task.status !== 'done' && isDueOverdue(due, todayYmd, nowLocalIso),
    tagIds: task.tagIds,
    childCount: childCounts.get(task.id) ?? 0,
    noteSnippet: task.note ? `${task.note.slice(0, 120)}${task.note.length > 120 ? '…' : ''}` : '',
    deletedAt: task.deletedAt,
    rev: task.rev,
  };
}

function buildChildCountMap(tasks: Readonly<Record<string, Task>>): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of Object.values(tasks)) {
    if (t.deletedAt !== null || t.parentId === null) continue;
    map.set(t.parentId, (map.get(t.parentId) ?? 0) + 1);
  }
  return map;
}

function clampLimit(raw: unknown, fallback = 50): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(200, Math.floor(raw)));
}

function parseExpectedBase(raw: unknown): ProposalBaseSnapshot | null | 'invalid' {
  if (raw === undefined) return null;
  if (!isRecord(raw) || !isRecord(raw.taskRevs) || !isRecord(raw.tagRevs)) return 'invalid';
  const taskRevs: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw.taskRevs)) {
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v))) return 'invalid';
    taskRevs[k] = v;
  }
  const tagRevs: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(raw.tagRevs)) {
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v))) return 'invalid';
    tagRevs[k] = v;
  }
  return { taskRevs, tagRevs };
}

function serializeProposalSummary(proposal: Proposal, extra?: Record<string, unknown>) {
  return {
    proposalId: proposal.id,
    summary: proposal.summary,
    createdAt: proposal.createdAt,
    operationCount: proposal.operations.length,
    diffs: proposal.diffs,
    warnings: proposal.warnings,
    base: proposal.base,
    ...extra,
  };
}

/** Single tool dispatcher shared across MCP Server, CLI, and optional local HTTP API. */
export function executeAiTool(
  state: AppState,
  toolName: string,
  rawArgs: unknown,
  ctx: AiToolContext,
): AiToolExecutionResult {
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (!isRecord(args)) {
    return { ok: false, code: 'INVALID_ARGS', message: 'Tool arguments must be a JSON object.' };
  }

  switch (toolName) {
    case 'list_tasks': {
      const includeDeleted = args.includeDeleted === true;
      const limit = clampLimit(args.limit, 50);
      const childCounts = buildChildCountMap(state.tasks);
      const out = [];
      for (const task of Object.values(state.tasks)) {
        if (!includeDeleted && task.deletedAt !== null) continue;
        if (typeof args.status === 'string' && VALID_STATUSES.has(args.status as TaskStatus) && task.status !== args.status) {
          continue;
        }
        if (args.parentId !== undefined && task.parentId !== args.parentId) continue;
        if (typeof args.tagId === 'string' && !task.tagIds.includes(args.tagId)) continue;
        if (args.focusedOnly === true && !task.isFocused) continue;
        if (typeof args.priority === 'string' && VALID_EFFECTIVE_PRIOS.has(args.priority as EffectivePriority)) {
          if (resolveEffectivePriority(task.id, state.tasks).value !== args.priority) continue;
        }
        const due = resolveDue(task);
        if (args.hasDue === true && due === null) continue;
        if (args.hasDue === false && due !== null) continue;
        const hasDate = task.scheduledAt !== null || due !== null;
        if (args.hasDate === true && !hasDate) continue;
        if (args.hasDate === false && hasDate) continue;
        out.push(task);
      }
      out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      return {
        ok: true,
        mutated: false,
        data: {
          total: out.length,
          tasks: out.slice(0, limit).map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, childCounts)),
        },
      };
    }

    case 'get_task': {
      if (typeof args.taskId !== 'string' || !args.taskId.trim()) {
        return { ok: false, code: 'INVALID_ARGS', message: 'taskId is required.' };
      }
      const task = state.tasks[args.taskId.trim()];
      if (!task) {
        return { ok: false, code: 'NOT_FOUND', message: `Task not found: ${args.taskId}` };
      }
      const childCounts = buildChildCountMap(state.tasks);
      const children = Object.values(state.tasks)
        .filter((t) => t.deletedAt === null && t.parentId === task.id)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map((c) => summarizeTask(state, c, ctx.todayYmd, ctx.nowLocalIso, childCounts));
      return {
        ok: true,
        mutated: false,
        data: {
          task,
          effectivePriority: resolveEffectivePriority(task.id, state.tasks),
          effectiveDue: resolveDue(task),
          breadcrumb: getBreadcrumb(state.tasks, task.id),
          children,
        },
      };
    }

    case 'list_tags': {
      const tags: Tag[] = listActiveTags(state.tags);
      return {
        ok: true,
        mutated: false,
        data: {
          tags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color, rev: t.rev })),
        },
      };
    }

    case 'search_tasks': {
      const limit = clampLimit(args.limit, 50);
      const filter: TaskFilterSpec = {
        ...(typeof args.query === 'string' ? { query: args.query } : {}),
        ...(Array.isArray(args.statuses)
          ? { statuses: args.statuses.filter((s): s is TaskStatus => typeof s === 'string' && VALID_STATUSES.has(s as TaskStatus)) }
          : {}),
        ...(Array.isArray(args.priorities)
          ? { priorities: args.priorities.filter((p): p is EffectivePriority => typeof p === 'string' && VALID_EFFECTIVE_PRIOS.has(p as EffectivePriority)) }
          : {}),
        ...(Array.isArray(args.tagIds) ? { tagIds: args.tagIds.filter((s): s is string => typeof s === 'string') } : {}),
        ...(args.tagMatch === 'all' || args.tagMatch === 'any' ? { tagMatch: args.tagMatch } : {}),
        ...(typeof args.dueState === 'string' ? { dueState: args.dueState as TaskFilterSpec['dueState'] } : {}),
        ...(typeof args.dateState === 'string' ? { dateState: args.dateState as TaskFilterSpec['dateState'] } : {}),
        ...(args.focusedOnly === true ? { focusedOnly: true } : {}),
        ...(args.pinnedOnly === true ? { pinnedOnly: true } : {}),
      };
      const childCounts = buildChildCountMap(state.tasks);
      const matched = Object.values(state.tasks)
        .filter((t) => matchesTaskFilter(t, filter, state, ctx.todayYmd, ctx.nowLocalIso))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      return {
        ok: true,
        mutated: false,
        data: {
          total: matched.length,
          tasks: matched.slice(0, limit).map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, childCounts)),
        },
      };
    }

    case 'get_focus_and_inbox': {
      const childCounts = buildChildCountMap(state.tasks);
      const live = Object.values(state.tasks).filter((t) => t.deletedAt === null);
      const focus = live
        .filter((t) => t.status !== 'done' && t.isFocused)
        .sort((a, b) => (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) || a.order - b.order)
        .map((t) => ({
          ...summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, childCounts),
          breadcrumb: getBreadcrumb(state.tasks, t.id),
        }));
      const inbox = live
        .filter((t) => t.status === 'inbox')
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, childCounts));
      const candidateParents = live
        .filter((t) => t.status === 'active' && t.parentId === null)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .slice(0, 40)
        .map((t) => ({ id: t.id, title: t.title, childCount: childCounts.get(t.id) ?? 0 }));
      return {
        ok: true,
        mutated: false,
        data: {
          todayYmd: ctx.todayYmd,
          focus,
          inbox,
          candidateParents,
          tags: listActiveTags(state.tags).map((t) => ({ id: t.id, name: t.name })),
        },
      };
    }

    case 'get_overdue_and_upcoming': {
      const days = typeof args.days === 'number' && Number.isFinite(args.days)
        ? Math.max(0, Math.min(90, Math.floor(args.days)))
        : 7;
      const horizonYmd = addDaysYmd(ctx.todayYmd, days);
      const childCounts = buildChildCountMap(state.tasks);
      const overdue = [];
      const upcoming = [];
      const highPriorityDateless = [];
      for (const task of Object.values(state.tasks)) {
        if (task.deletedAt !== null || task.status === 'done') continue;
        const due = resolveDue(task);
        if (due) {
          if (isDueOverdue(due, ctx.todayYmd, ctx.nowLocalIso)) {
            overdue.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, childCounts));
          } else if (due.value.slice(0, 10) <= horizonYmd) {
            upcoming.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, childCounts));
          }
          continue;
        }
        if (task.scheduledAt === null) {
          const eff = resolveEffectivePriority(task.id, state.tasks).value;
          if (eff === 'urgent' || eff === 'high') {
            highPriorityDateless.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, childCounts));
          }
        }
      }
      return {
        ok: true,
        mutated: false,
        data: { todayYmd: ctx.todayYmd, days, overdue, upcoming, highPriorityDateless },
      };
    }

    case 'propose_changes': {
      const validated = validateRawProposalOperations(args.operations);
      if (!validated.ok) {
        return { ok: false, code: 'VALIDATION_FAILED', message: validated.errors.join(' '), details: validated.errors };
      }
      const built = buildProposal(
        state,
        { summary: typeof args.summary === 'string' ? args.summary : undefined, operations: validated.operations },
        ctx,
      );
      if (!built.ok) {
        return { ok: false, code: 'VALIDATION_FAILED', message: built.errors.join(' '), details: built.errors };
      }
      return {
        ok: true,
        mutated: false,
        data: serializeProposalSummary(built.proposal, { dryRun: true, applied: false }),
      };
    }

    case 'apply_changes': {
      const dryRun = args.dryRun === true;
      if (!dryRun && !ctx.allowWrite) {
        return {
          ok: false,
          code: 'WRITE_DISABLED',
          message: '当前处于默认只读模式，写入已被拒绝；请显式传入 --allow-write（或使用 dryRun: true / propose_changes 预览）。',
        };
      }
      const expectedBase = parseExpectedBase(args.expectedBase);
      if (expectedBase === 'invalid') {
        return { ok: false, code: 'INVALID_ARGS', message: 'expectedBase 须包含 taskRevs 与 tagRevs 映射。' };
      }
      if (expectedBase) {
        const staleness = checkProposalStaleness(state, expectedBase);
        if (staleness.stale) {
          return {
            ok: false,
            code: 'STALE',
            message: '目标待办或标签已发生变化，已阻止盲写，请重新预览后重试。',
            details: staleness.reasons,
          };
        }
      }
      const validated = validateRawProposalOperations(args.operations);
      if (!validated.ok) {
        return { ok: false, code: 'VALIDATION_FAILED', message: validated.errors.join(' '), details: validated.errors };
      }
      const built = buildProposal(
        state,
        { summary: typeof args.summary === 'string' ? args.summary : undefined, operations: validated.operations },
        ctx,
      );
      if (!built.ok) {
        return { ok: false, code: 'VALIDATION_FAILED', message: built.errors.join(' '), details: built.errors };
      }
      if (dryRun) {
        return {
          ok: true,
          mutated: false,
          data: serializeProposalSummary(built.proposal, { dryRun: true, applied: false }),
        };
      }
      return {
        ok: true,
        mutated: true,
        nextState: built.proposal.previewState,
        data: serializeProposalSummary(built.proposal, { dryRun: false, applied: true }),
      };
    }

    default:
      return { ok: false, code: 'UNKNOWN_TOOL', message: `Unknown tool: ${toolName}` };
  }
}
