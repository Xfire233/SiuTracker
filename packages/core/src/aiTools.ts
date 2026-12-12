import { HEX_COLOR_PATTERN, normalizeIconColor } from './colors';
import type { IdGenerator } from './ports';
import { resolveEffectivePriority } from './priority';
import { formatRecurrenceLabel, normalizeRecurrenceExclusions } from './recurrence';
import { buildTreeIndex, type TreeIndex } from './project';
import { createTaskMatcher } from './search';
import { deepEqual } from './syncMerge';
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
  BoardDimension,
  CustomPageConfig,
  CustomPageLayout,
  DateFilterState,
  DueFilterState,
  EffectivePriority,
  ExplicitPriority,
  MonthDayNth,
  PageSectionConfig,
  RecurrenceBasis,
  RecurrenceFreq,
  RecurrenceHolidayMode,
  RecurrenceRule,
  SectionPresentation,
  SectionSource,
  SortField,
  Tag,
  Task,
  TaskFilterSpec,
  TaskPatch,
  TaskStatus,
  ViewConfig,
} from './types';
import { addMenuItem, addNavEntry } from './viewConfig';
export const MAX_PROPOSAL_OPS = 50;

const VALID_STATUSES = new Set<TaskStatus>(['inbox', 'active', 'done', 'abandoned']);
const VALID_EXPLICIT_PRIOS = new Set<ExplicitPriority>(['inherit', 'none', 'low', 'medium', 'high', 'urgent']);
const VALID_EFFECTIVE_PRIOS = new Set<EffectivePriority>(['none', 'low', 'medium', 'high', 'urgent']);
const VALID_REC_FREQS = new Set<RecurrenceFreq>(['daily', 'weekly', 'monthly', 'yearly', 'interval_days']);
const VALID_REC_BASES = new Set<RecurrenceBasis>(['scheduled', 'completion']);
const VALID_REC_HOLIDAYS = new Set<RecurrenceHolidayMode>(['none', 'cn-workday', 'cn-holiday']);
const VALID_SORT: Record<SortField, true> = { manual: true, priority: true, due: true };
const VALID_PRESENTATION: Record<SectionPresentation, true> = { list: true, board: true, agenda: true };
const VALID_BOARD_DIM: Record<BoardDimension, true> = {
  priority: true,
  tag: true,
  'due-bucket': true,
  parent: true,
};
const VALID_DUE_STATE: Record<DueFilterState, true> = {
  any: true,
  'has-due': true,
  'no-due': true,
  overdue: true,
  today: true,
  week: true,
  'due-soon': true,
  'later-or-none': true,
};
const VALID_DATE_STATE: Record<DateFilterState, true> = { any: true, 'has-date': true, 'no-date': true };
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DT_RE = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const PRIO_LABELS: Readonly<Record<ExplicitPriority, string>> = {
  inherit: '跟随上级',
  none: '无（不随上级）',
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
};

const STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  inbox: '收集箱',
  active: '活跃',
  done: '已完成',
  abandoned: '不再做',
};

const PRESENTATION_LABELS: Readonly<Record<SectionPresentation, string>> = {
  list: '列表',
  board: '看板',
  agenda: '日程',
};

const LAYOUT_LABELS: Readonly<Record<CustomPageLayout, string>> = {
  stack: '纵向堆叠',
  'grid-2': '双列宫格',
};

export interface CreateTaskProposalOp {
  op: 'create_task';
  tempId?: string;
  parentId?: string | null;
  parentTempId?: string;
  title: string;
  note?: string;
  iconColor?: string | null;
  status?: 'inbox' | 'active';
  priority?: ExplicitPriority;
  isPinned?: boolean;
  isFocused?: boolean;
  isList?: boolean;
  nonCompletable?: boolean;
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


export interface CreateCustomPageSectionInput {
  title: string;
  source:
    | { kind: 'all-active' }
    | { kind: 'focus' }
    | { kind: 'inbox' }
    | { kind: 'tag'; tagId?: string; tagName?: string }
    | { kind: 'parent'; parentId?: string; parentTempId?: string };
  filter?: Omit<TaskFilterSpec, 'tagIds'> & { tagIds?: string[]; tagNames?: string[] };
  presentation: SectionPresentation;
  boardDimension?: BoardDimension;
  boardParentId?: string | null;
  boardParentTempId?: string;
  sort?: SortField;
}

export interface CreateCustomPageProposalOp {
  op: 'create_custom_page';
  title: string;
  icon?: string;
  layout?: CustomPageLayout;
  sections: CreateCustomPageSectionInput[];
  pinToNav?: boolean;
  addToMenu?: boolean;
}

export type ProposalOp =
  | CreateTaskProposalOp
  | UpdateTaskProposalOp
  | MoveTaskProposalOp
  | TriageInboxProposalOp
  | ToggleDoneProposalOp
  | SoftDeleteTaskProposalOp
  | CreateTagProposalOp
  | CreateCustomPageProposalOp;

export interface ProposalBaseSnapshot {
  taskRevs: Record<string, number | null>;
  tagRevs: Record<string, number | null>;
  /** External snapshots may be reconstructed from scratch, resetting device-local rev. */
  targetVersion?: string;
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
  /** Reuse the exact preview IDs and local day when applying to the current state. */
  allocatedIds: string[];
  todayYmd: string;
  warnings: string[];
  createdPageIds?: string[];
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
  versionForBase?: (base: ProposalBaseSnapshot) => string;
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

const TASK_ICON_COLOR_SCHEMA = {
  type: ['string', 'null'],
  pattern: HEX_COLOR_PATTERN,
  minLength: 7,
  maxLength: 7,
  description: 'Task icon color in #RRGGBB, or null to use the neutral default.',
};

const PROPOSAL_OPERATIONS_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_PROPOSAL_OPS,
  items: {
    type: 'object',
    required: ['op'],
    properties: {
      op: { type: 'string', enum: ['create_task', 'update_task', 'move_task', 'triage_inbox', 'toggle_done', 'soft_delete_task', 'create_tag', 'create_custom_page'] },
      iconColor: { ...TASK_ICON_COLOR_SCHEMA, description: `For create_task. ${TASK_ICON_COLOR_SCHEMA.description}` },
      patch: {
        type: 'object',
        description: 'Fields to change for update_task.',
        properties: { iconColor: TASK_ICON_COLOR_SCHEMA },
      },
    },
  },
};

export const AI_TOOL_DEFINITIONS: readonly AiToolDefinition[] = [
  {
    name: 'list_tasks',
    mode: 'read',
    description: 'List tasks with optional orthogonal filters (status, parentId, tagId, priority, focusedOnly, hasDue, hasDate, limit).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['inbox', 'active', 'done', 'abandoned'] },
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
        statuses: { type: 'array', items: { type: 'string', enum: ['inbox', 'active', 'done', 'abandoned'] } },
        priorities: { type: 'array', items: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] } },
        tagIds: { type: 'array', items: { type: 'string' } },
        tagMatch: { type: 'string', enum: ['any', 'all'] },
        dueState: { type: 'string', enum: ['any', 'has-due', 'no-due', 'overdue', 'today', 'week', 'due-soon', 'later-or-none'] },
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
        operations: PROPOSAL_OPERATIONS_SCHEMA,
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
        operations: PROPOSAL_OPERATIONS_SCHEMA,
        dryRun: { type: 'boolean' },
        expectedBase: {
          type: 'object',
          properties: {
            taskRevs: { type: 'object', additionalProperties: { type: ['integer', 'null'] } },
            tagRevs: { type: 'object', additionalProperties: { type: ['integer', 'null'] } },
            targetVersion: { type: 'string' },
          },
          required: ['taskRevs', 'tagRevs'],
          additionalProperties: false,
        },
      },
      required: ['operations'],
      additionalProperties: false,
    },
  },
];

type ToolError = Extract<AiToolExecutionResult, { ok: false }>;

/** Validate the public input schema before reading a datasource. Nested writes are checked separately. */
export function validateAiToolCall(toolName: string, args: unknown, allowWrite: boolean): ToolError | null {
  const tool = AI_TOOL_DEFINITIONS.find((definition) => definition.name === toolName);
  if (!tool) return { ok: false, code: 'UNKNOWN_TOOL', message: `Unknown tool: ${toolName}` };
  if (!isRecord(args)) return { ok: false, code: 'INVALID_ARGS', message: 'Tool arguments must be a JSON object.' };
  const fields = tool.inputSchema.properties as Record<string, {
    type: string | string[]; enum?: string[]; minimum?: number; maximum?: number; items?: { type: string; enum?: string[] };
  }>;
  for (const [key, value] of Object.entries(args)) {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (!field) return { ok: false, code: 'INVALID_ARGS', message: `Unknown argument for ${toolName}: ${key}` };
    if (key === 'operations') continue; // validateRawProposalOperations returns indexed diagnostics.
    const valid = field.type === 'integer'
      ? typeof value === 'number' && Number.isInteger(value) && value >= field.minimum! && value <= field.maximum!
      : field.type === 'array'
        ? Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() && (!field.items?.enum || field.items.enum.includes(v)))
        : field.type === 'object'
          ? isRecord(value)
          : Array.isArray(field.type)
            ? field.type.includes(value === null ? 'null' : typeof value)
            : typeof value === field.type && (!field.enum || field.enum.includes(value as string));
    if (!valid) return { ok: false, code: 'INVALID_ARGS', message: `Invalid argument for ${toolName}: ${key}` };
  }
  if (tool.mode === 'write' && allowWrite !== true && args.dryRun !== true) {
    return {
      ok: false, code: 'WRITE_DISABLED',
      message: '当前处于默认只读模式，写入已被拒绝；请显式传入 --allow-write（或使用 dryRun: true / propose_changes 预览）。',
    };
  }
  return null;
}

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

function validateIconColor(raw: unknown, path: string, errors: string[]): string | null | undefined {
  const color = normalizeIconColor(raw);
  if (raw !== undefined && color === undefined) errors.push(`${path}.iconColor 须为 #RRGGBB 或 null。`);
  return color;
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
  if (raw.interval !== undefined && (typeof raw.interval !== 'number' || !Number.isInteger(raw.interval) || raw.interval < 1 || raw.interval > 365)) {
    errors.push(`${path}.recurrence.interval 须为 1–365 的整数。`);
  }
  if (raw.basis !== undefined && (typeof raw.basis !== 'string' || !VALID_REC_BASES.has(raw.basis as RecurrenceBasis))) {
    errors.push(`${path}.recurrence.basis 无效。`);
  }
  if (raw.resetChildrenOnRepeat !== undefined && typeof raw.resetChildrenOnRepeat !== 'boolean') {
    errors.push(`${path}.recurrence.resetChildrenOnRepeat 须为布尔值。`);
  }
  const interval = typeof raw.interval === 'number' ? raw.interval : 1;
  const basis = (raw.basis ?? 'scheduled') as RecurrenceBasis;
  let weekdays: number[] | undefined;
  if (raw.weekdays !== undefined) {
    if (!Array.isArray(raw.weekdays) || raw.weekdays.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)) {
      errors.push(`${path}.recurrence.weekdays 须为 0–6 整数数组。`);
      return undefined;
    }
    weekdays = [...new Set(raw.weekdays)];
  }
  let skipWeekdays: number[] | undefined;
  if (raw.skipWeekdays !== undefined) {
    if (
      !Array.isArray(raw.skipWeekdays) ||
      raw.skipWeekdays.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
    ) {
      errors.push(`${path}.recurrence.skipWeekdays 须为 0–6 整数数组。`);
      return undefined;
    }
    const uniqueSkip = [...new Set(raw.skipWeekdays)];
    if (uniqueSkip.length >= 7) {
      errors.push(`${path}.recurrence.skipWeekdays 不能跳过全部 7 天（请至少保留一天）。`);
      return undefined;
    }
    skipWeekdays = uniqueSkip;
  }
  let skipDates: string[] | undefined;
  if (raw.skipDates !== undefined) {
    if (
      !Array.isArray(raw.skipDates) ||
      raw.skipDates.some((s) => typeof s !== 'string' || !YMD_RE.test(s.trim()) || parseYmd(s.trim()) === null)
    ) {
      errors.push(`${path}.recurrence.skipDates 须为有效的 YYYY-MM-DD 日期数组。`);
      return undefined;
    }
    skipDates = [...new Set(raw.skipDates.map((s) => (s as string).trim()))].sort();
  }
  const anchorDay =
    typeof raw.anchorDay === 'number' && Number.isInteger(raw.anchorDay) && raw.anchorDay >= 1 && raw.anchorDay <= 31
      ? raw.anchorDay
      : undefined;
  if (raw.anchorDay !== undefined && anchorDay === undefined) errors.push(`${path}.recurrence.anchorDay 须为 1–31 的整数。`);
  let monthDayNth: MonthDayNth | undefined;
  if (raw.monthDayNth !== undefined) {
    if (
      !isRecord(raw.monthDayNth) ||
      (raw.monthDayNth.week !== 1 &&
        raw.monthDayNth.week !== 2 &&
        raw.monthDayNth.week !== 3 &&
        raw.monthDayNth.week !== 4 &&
        raw.monthDayNth.week !== -1) ||
      typeof raw.monthDayNth.weekday !== 'number' ||
      !Number.isInteger(raw.monthDayNth.weekday) ||
      raw.monthDayNth.weekday < 0 ||
      raw.monthDayNth.weekday > 6
    ) {
      errors.push(`${path}.recurrence.monthDayNth 无效。`);
      return undefined;
    }
    monthDayNth = { week: raw.monthDayNth.week, weekday: raw.monthDayNth.weekday };
  }
  let endDate: string | undefined;
  if (raw.endDate !== undefined && raw.endDate !== null && raw.endDate !== '') {
    if (typeof raw.endDate !== 'string' || !YMD_RE.test(raw.endDate.trim()) || parseYmd(raw.endDate.trim()) === null) {
      errors.push(`${path}.recurrence.endDate 须为有效的 YYYY-MM-DD 日期。`);
      return undefined;
    }
    endDate = raw.endDate.trim();
  }
  let maxCount: number | undefined;
  if (raw.maxCount !== undefined && raw.maxCount !== null) {
    if (
      typeof raw.maxCount !== 'number' ||
      !Number.isInteger(raw.maxCount) ||
      raw.maxCount < 1 ||
      raw.maxCount > 999
    ) {
      errors.push(`${path}.recurrence.maxCount 须为 1–999 的整数。`);
      return undefined;
    }
    maxCount = raw.maxCount;
  }
  let calendar: 'gregorian' | 'lunar' | undefined;
  if (raw.calendar !== undefined) {
    if (raw.calendar !== 'gregorian' && raw.calendar !== 'lunar') {
      errors.push(`${path}.recurrence.calendar 仅允许 gregorian 或 lunar。`);
      return undefined;
    }
    calendar = raw.calendar;
  }
  let lunarMonth: number | undefined;
  if (raw.lunarMonth !== undefined) {
    if (
      typeof raw.lunarMonth !== 'number' ||
      !Number.isInteger(raw.lunarMonth) ||
      raw.lunarMonth < 1 ||
      raw.lunarMonth > 12
    ) {
      errors.push(`${path}.recurrence.lunarMonth 须为 1–12 的整数。`);
      return undefined;
    }
    lunarMonth = raw.lunarMonth;
  }
  let lunarDay: number | undefined;
  if (raw.lunarDay !== undefined) {
    if (
      typeof raw.lunarDay !== 'number' ||
      !Number.isInteger(raw.lunarDay) ||
      raw.lunarDay < 1 ||
      raw.lunarDay > 30
    ) {
      errors.push(`${path}.recurrence.lunarDay 须为 1–30 的整数。`);
      return undefined;
    }
    lunarDay = raw.lunarDay;
  }
  let lunarLeap: boolean | undefined;
  if (raw.lunarLeap !== undefined) {
    if (typeof raw.lunarLeap !== 'boolean') {
      errors.push(`${path}.recurrence.lunarLeap 须为布尔值。`);
      return undefined;
    }
    lunarLeap = raw.lunarLeap;
  }
  let holidayMode: RecurrenceHolidayMode | undefined;
  if (raw.holidayMode !== undefined) {
    if (typeof raw.holidayMode !== 'string' || !VALID_REC_HOLIDAYS.has(raw.holidayMode as RecurrenceHolidayMode)) {
      errors.push(`${path}.recurrence.holidayMode 无效。`);
      return undefined;
    }
    holidayMode = raw.holidayMode as RecurrenceHolidayMode;
  }
  return normalizeRecurrenceExclusions({
    freq: freq as RecurrenceFreq,
    interval,
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(skipWeekdays && skipWeekdays.length > 0 ? { skipWeekdays } : {}),
    ...(skipDates && skipDates.length > 0 ? { skipDates } : {}),
    ...(anchorDay !== undefined ? { anchorDay } : {}),
    ...(monthDayNth !== undefined ? { monthDayNth } : {}),
    ...(endDate !== undefined ? { endDate } : {}),
    ...(maxCount !== undefined ? { maxCount } : {}),
    ...(calendar !== undefined ? { calendar } : {}),
    ...(lunarMonth !== undefined ? { lunarMonth } : {}),
    ...(lunarDay !== undefined ? { lunarDay } : {}),
    ...(lunarLeap !== undefined ? { lunarLeap } : {}),
    ...(holidayMode !== undefined ? { holidayMode } : {}),
    basis,
    resetChildrenOnRepeat: raw.resetChildrenOnRepeat === true,
  });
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
  if (!Array.isArray(val) || val.some((x) => typeof x !== 'string' || !x.trim())) {
    errors.push(`${path}.${key} 必须为非空字符串组成的数组。`);
    return undefined;
  }
  return [...new Set(val.map((x) => x.trim()))];
}

function validateSectionFilter(
  rawFilter: unknown,
  path: string,
  errors: string[],
): CreateCustomPageSectionInput['filter'] | undefined {
  if (rawFilter === undefined) return undefined;
  if (!isRecord(rawFilter)) {
    errors.push(`${path} 必须为对象。`);
    return undefined;
  }
  const out: NonNullable<CreateCustomPageSectionInput['filter']> = {};
  if (rawFilter.query !== undefined) {
    if (typeof rawFilter.query !== 'string') errors.push(`${path}.query 须为字符串。`);
    else if (rawFilter.query.trim()) out.query = rawFilter.query.trim();
  }
  if (rawFilter.statuses !== undefined) {
    if (
      !Array.isArray(rawFilter.statuses) ||
      rawFilter.statuses.some((s) => typeof s !== 'string' || !VALID_STATUSES.has(s as TaskStatus))
    ) {
      errors.push(`${path}.statuses 包含无效状态。`);
    } else {
      out.statuses = [...new Set(rawFilter.statuses as TaskStatus[])];
    }
  }
  if (rawFilter.priorities !== undefined) {
    if (
      !Array.isArray(rawFilter.priorities) ||
      rawFilter.priorities.some((p) => typeof p !== 'string' || !VALID_EFFECTIVE_PRIOS.has(p as EffectivePriority))
    ) {
      errors.push(`${path}.priorities 包含无效优先级。`);
    } else {
      out.priorities = [...new Set(rawFilter.priorities as EffectivePriority[])];
    }
  }
  if (rawFilter.dueState !== undefined) {
    if (typeof rawFilter.dueState !== 'string' || !Object.hasOwn(VALID_DUE_STATE, rawFilter.dueState)) {
      errors.push(`${path}.dueState 无效。`);
    } else {
      out.dueState = rawFilter.dueState as DueFilterState;
    }
  }
  if (rawFilter.dateState !== undefined) {
    if (typeof rawFilter.dateState !== 'string' || !Object.hasOwn(VALID_DATE_STATE, rawFilter.dateState)) {
      errors.push(`${path}.dateState 无效。`);
    } else {
      out.dateState = rawFilter.dateState as DateFilterState;
    }
  }
  if (rawFilter.focusedOnly !== undefined) {
    if (typeof rawFilter.focusedOnly !== 'boolean') errors.push(`${path}.focusedOnly 须为布尔值。`);
    else out.focusedOnly = rawFilter.focusedOnly;
  }
  if (rawFilter.pinnedOnly !== undefined) {
    if (typeof rawFilter.pinnedOnly !== 'boolean') errors.push(`${path}.pinnedOnly 须为布尔值。`);
    else out.pinnedOnly = rawFilter.pinnedOnly;
  }
  if (rawFilter.leavesOnly !== undefined) {
    if (typeof rawFilter.leavesOnly !== 'boolean') errors.push(`${path}.leavesOnly 须为布尔值。`);
    else out.leavesOnly = rawFilter.leavesOnly;
  }
  if (rawFilter.tagMatch !== undefined) {
    if (rawFilter.tagMatch !== 'any' && rawFilter.tagMatch !== 'all') {
      errors.push(`${path}.tagMatch 仅允许 any 或 all。`);
    } else {
      out.tagMatch = rawFilter.tagMatch;
    }
  }
  const tagIds = readStringArray(rawFilter, 'tagIds', path, errors);
  if (tagIds !== undefined) out.tagIds = tagIds;
  const tagNames = readStringArray(rawFilter, 'tagNames', path, errors);
  if (tagNames !== undefined) out.tagNames = tagNames;
  return out;
}

function validateTaskTimes(raw: Record<string, unknown>, path: string, errors: string[]): void {
  for (const key of ['scheduled', 'due']) {
    const hasTime = raw[`${key}HasTime`];
    if (hasTime === undefined) continue;
    const date = raw[`${key}At`];
    if (hasTime !== (typeof date === 'string' && hasTimePart(date))) {
      errors.push(`${path}.${key}HasTime 须为布尔值并与 ${key}At 一致。`);
    }
  }
}

function validateParentReference(raw: Record<string, unknown>, field: string, path: string, errors: string[]): void {
  const temp = raw[`${field}TempId`];
  const id = raw[`${field}Id`];
  if (temp !== undefined && (typeof temp !== 'string' || !temp.trim() || id != null)) {
    errors.push(`${path}.${field}TempId 须为非空字符串，且不能与 ${field}Id 同时指定。`);
  }
  if (typeof id === 'string' && !id.trim()) errors.push(`${path}.${field}Id 不能为空字符串。`);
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
        validateParentReference(raw, 'parent', path, errors);
        validateTaskTimes(raw, path, errors);
        if (raw.tempId !== undefined && (typeof raw.tempId !== 'string' || !raw.tempId.trim())) errors.push(`${path}.tempId 无效。`);
        if (raw.note !== undefined && typeof raw.note !== 'string') errors.push(`${path}.note 须为字符串。`);
        if (raw.isPinned !== undefined && typeof raw.isPinned !== 'boolean') errors.push(`${path}.isPinned 须为布尔值。`);
        if (raw.isFocused !== undefined && typeof raw.isFocused !== 'boolean') errors.push(`${path}.isFocused 须为布尔值。`);
        if (raw.isList !== undefined && typeof raw.isList !== 'boolean') {
          errors.push(`${path}.isList 须为布尔值。`);
        }
        if (raw.nonCompletable !== undefined && typeof raw.nonCompletable !== 'boolean') {
          errors.push(`${path}.nonCompletable 须为布尔值。`);
        }
        const iconColor = validateIconColor(raw.iconColor, path, errors);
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
          ...(raw.parentId !== undefined ? { parentId: raw.parentId?.trim() ?? null } : {}),
          ...(typeof raw.parentTempId === 'string' && raw.parentTempId.trim() ? { parentTempId: raw.parentTempId.trim() } : {}),
          title,
          ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
          ...(iconColor !== undefined ? { iconColor } : {}),
          ...(raw.status !== undefined ? { status: raw.status } : {}),
          ...(raw.priority !== undefined ? { priority: raw.priority as ExplicitPriority } : {}),
          ...(typeof raw.isPinned === 'boolean' ? { isPinned: raw.isPinned } : {}),
          ...(typeof raw.isFocused === 'boolean' ? { isFocused: raw.isFocused } : {}),
          ...(typeof raw.isList === 'boolean' ? { isList: raw.isList } : {}),
          ...(typeof raw.nonCompletable === 'boolean' ? { nonCompletable: raw.nonCompletable } : {}),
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
        const previousErrors = errors.length;
        validateTaskTimes(p, `${path}.patch`, errors);
        const patch: TaskPatch = {};
        if (p.title !== undefined) {
          if (typeof p.title !== 'string' || !p.title.trim()) errors.push(`${path}.patch.title 不能为空。`);
          else patch.title = p.title.trim();
        }
        if (p.note !== undefined) {
          if (typeof p.note !== 'string') errors.push(`${path}.patch.note 须为字符串。`);
          else patch.note = p.note;
        }
        const iconColor = validateIconColor(p.iconColor, `${path}.patch`, errors);
        if (iconColor !== undefined) patch.iconColor = iconColor;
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
        if (p.isList !== undefined) {
          if (typeof p.isList !== 'boolean') errors.push(`${path}.patch.isList 须为布尔值。`);
          else patch.isList = p.isList;
        }
        if (p.nonCompletable !== undefined) {
          if (typeof p.nonCompletable !== 'boolean') errors.push(`${path}.patch.nonCompletable 须为布尔值。`);
          else patch.nonCompletable = p.nonCompletable;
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
        if (errors.length === previousErrors) {
          for (const key of Object.keys(p)) {
            if (!Object.hasOwn(patch, key)) errors.push(`${path}.patch.${key} 无效或不支持。`);
          }
          if (!Object.keys(p).length && !tagNames?.length) errors.push(`${path}.patch 未指定可修改字段。`);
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
        validateParentReference(raw, 'newParent', path, errors);
        if (raw.newParentId === undefined && raw.newParentTempId === undefined) errors.push(`${path} 缺少移动目标，移至根层请指定 newParentId: null。`);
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
        validateParentReference(raw, 'targetParent', path, errors);
        validateTaskTimes(raw, path, errors);
        if (raw.isFocused !== undefined && typeof raw.isFocused !== 'boolean') errors.push(`${path}.isFocused 须为布尔值。`);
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
        if (raw.stopRecurrence !== undefined && typeof raw.stopRecurrence !== 'boolean') errors.push(`${path}.stopRecurrence 须为布尔值。`);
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
        if (raw.color != null && typeof raw.color !== 'string') errors.push(`${path}.color 须为字符串或 null。`);
        const color =
          raw.color === undefined || raw.color === null
            ? null
            : typeof raw.color === 'string'
              ? raw.color.trim() || null
              : null;
        operations.push({ op: 'create_tag', name, color });
        break;
      }

      case 'create_custom_page': {
        const title = typeof raw.title === 'string' ? raw.title.trim() : '';
        if (!title) {
          errors.push(`${path}.title 不能为空。`);
          continue;
        }
        if (title.length > 40) {
          errors.push(`${path}.title 长度不能超过 40 个字符。`);
          continue;
        }
        let icon = 'dashboard';
        if (raw.icon !== undefined) {
          if (typeof raw.icon !== 'string') {
            errors.push(`${path}.icon 须为字符串。`);
            continue;
          }
          icon = raw.icon.trim() || 'dashboard';
        }
        if (raw.layout !== undefined && raw.layout !== 'stack' && raw.layout !== 'grid-2') {
          errors.push(`${path}.layout 仅允许 stack 或 grid-2。`);
          continue;
        }
        if (raw.pinToNav !== undefined && typeof raw.pinToNav !== 'boolean') {
          errors.push(`${path}.pinToNav 须为布尔值。`);
        }
        if (raw.addToMenu !== undefined && typeof raw.addToMenu !== 'boolean') {
          errors.push(`${path}.addToMenu 须为布尔值。`);
        }
        if (!Array.isArray(raw.sections) || raw.sections.length < 1 || raw.sections.length > 8) {
          errors.push(`${path}.sections 须为 1–8 项数组。`);
          continue;
        }
        const sections: CreateCustomPageSectionInput[] = [];
        for (let sIdx = 0; sIdx < raw.sections.length; sIdx++) {
          const sec = raw.sections[sIdx];
          const secPath = `${path}.sections[${sIdx}]`;
          if (!isRecord(sec)) {
            errors.push(`${secPath} 必须为对象。`);
            continue;
          }
          const secTitle = typeof sec.title === 'string' ? sec.title.trim() : '';
          if (!secTitle) {
            errors.push(`${secPath}.title 不能为空。`);
            continue;
          }
          if (secTitle.length > 40) {
            errors.push(`${secPath}.title 长度不能超过 40 个字符。`);
            continue;
          }
          if (!isRecord(sec.source) || typeof sec.source.kind !== 'string') {
            errors.push(`${secPath}.source 缺少有效的 kind 字段。`);
            continue;
          }
          let source: CreateCustomPageSectionInput['source'] | null = null;
          switch (sec.source.kind) {
            case 'all-active':
            case 'focus':
            case 'inbox':
              source = { kind: sec.source.kind };
              break;
            case 'tag': {
              if (sec.source.tagId !== undefined && typeof sec.source.tagId !== 'string') {
                errors.push(`${secPath}.source.tagId 须为字符串。`);
                break;
              }
              if (sec.source.tagName !== undefined && typeof sec.source.tagName !== 'string') {
                errors.push(`${secPath}.source.tagName 须为字符串。`);
                break;
              }
              const tagId =
                typeof sec.source.tagId === 'string' && sec.source.tagId.trim() ? sec.source.tagId.trim() : undefined;
              const tagName =
                typeof sec.source.tagName === 'string' && normalizeTagName(sec.source.tagName)
                  ? normalizeTagName(sec.source.tagName)
                  : undefined;
              if (!tagId && !tagName) {
                errors.push(`${secPath}.source(tag) 须提供 tagId 或 tagName。`);
                break;
              }
              source = { kind: 'tag', ...(tagId ? { tagId } : {}), ...(tagName ? { tagName } : {}) };
              break;
            }
            case 'parent': {
              if (sec.source.parentId !== undefined && typeof sec.source.parentId !== 'string') {
                errors.push(`${secPath}.source.parentId 须为字符串。`);
                break;
              }
              if (sec.source.parentTempId !== undefined && typeof sec.source.parentTempId !== 'string') {
                errors.push(`${secPath}.source.parentTempId 须为字符串。`);
                break;
              }
              const parentId =
                typeof sec.source.parentId === 'string' && sec.source.parentId.trim()
                  ? sec.source.parentId.trim()
                  : undefined;
              const parentTempId =
                typeof sec.source.parentTempId === 'string' && sec.source.parentTempId.trim()
                  ? sec.source.parentTempId.trim()
                  : undefined;
              if (!parentId && !parentTempId) {
                errors.push(`${secPath}.source(parent) 须提供 parentId 或 parentTempId。`);
                break;
              }
              source = { kind: 'parent', ...(parentId ? { parentId } : {}), ...(parentTempId ? { parentTempId } : {}) };
              break;
            }
            default:
              errors.push(`${secPath}.source.kind 无效。`);
          }
          if (!source) continue;

          if (typeof sec.presentation !== 'string' || !Object.hasOwn(VALID_PRESENTATION, sec.presentation)) {
            errors.push(`${secPath}.presentation 仅允许 list、board 或 agenda。`);
            continue;
          }
          if (
            sec.boardDimension !== undefined &&
            (typeof sec.boardDimension !== 'string' || !Object.hasOwn(VALID_BOARD_DIM, sec.boardDimension))
          ) {
            errors.push(`${secPath}.boardDimension 无效。`);
            continue;
          }
          if (sec.boardParentId !== undefined && sec.boardParentId !== null && typeof sec.boardParentId !== 'string') {
            errors.push(`${secPath}.boardParentId 须为字符串或 null。`);
            continue;
          }
          if (sec.boardParentTempId !== undefined && typeof sec.boardParentTempId !== 'string') {
            errors.push(`${secPath}.boardParentTempId 须为字符串。`);
            continue;
          }
          const sort: SortField =
            sec.sort === undefined
              ? 'manual'
              : typeof sec.sort === 'string' && Object.hasOwn(VALID_SORT, sec.sort)
                ? (sec.sort as SortField)
                : ((): SortField => {
                    errors.push(`${secPath}.sort 无效。`);
                    return 'manual';
                  })();
          const filter = validateSectionFilter(sec.filter, `${secPath}.filter`, errors);
          const boardParentTempId =
            typeof sec.boardParentTempId === 'string' && sec.boardParentTempId.trim()
              ? sec.boardParentTempId.trim()
              : undefined;
          const boardParentId =
            sec.boardParentId === undefined
              ? undefined
              : sec.boardParentId === null
                ? null
                : sec.boardParentId.trim() || null;

          sections.push({
            title: secTitle,
            source,
            ...(filter ? { filter } : {}),
            presentation: sec.presentation as SectionPresentation,
            ...(sec.boardDimension !== undefined ? { boardDimension: sec.boardDimension as BoardDimension } : {}),
            ...(boardParentId !== undefined ? { boardParentId } : {}),
            ...(boardParentTempId ? { boardParentTempId } : {}),
            sort,
          });
        }

        operations.push({
          op: 'create_custom_page',
          title,
          icon,
          ...(raw.layout !== undefined ? { layout: raw.layout as CustomPageLayout } : {}),
          sections,
          ...(typeof raw.pinToNav === 'boolean' ? { pinToNav: raw.pinToNav } : {}),
          ...(typeof raw.addToMenu === 'boolean' ? { addToMenu: raw.addToMenu } : {}),
        });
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
  if (Object.hasOwn(base.taskRevs, taskId)) return;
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
  if (Object.hasOwn(base.tagRevs, tagId)) return;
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

function validScheduleRange(input: Pick<TaskPatch, 'scheduledAt' | 'scheduledEndAt'>, existing?: Task): boolean {
  const start = input.scheduledAt === undefined ? existing?.scheduledAt : input.scheduledAt;
  // Removing the start also clears an inherited end in the canonical reducer.
  const end = input.scheduledEndAt === undefined && start ? existing?.scheduledEndAt : input.scheduledEndAt;
  return !end || (!!start && hasTimePart(start) === hasTimePart(end) && start <= end);
}

function diffTaskFields(beforeState: AppState, afterState: AppState, before: Task, after: Task): ProposalFieldDelta[] {
  const changes: ProposalFieldDelta[] = [];
  if (before.title !== after.title) changes.push({ field: '标题', before: before.title, after: after.title });
  if ((before.iconColor ?? null) !== (after.iconColor ?? null)) {
    changes.push({ field: '图标颜色', before: before.iconColor ?? '默认', after: after.iconColor ?? '默认' });
  }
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
  if (Boolean(before.isList) !== Boolean(after.isList)) {
    changes.push({
      field: '清单模式',
      before: before.isList ? '清单' : '普通待办',
      after: after.isList ? '清单' : '普通待办',
    });
  }
  if (Boolean(before.nonCompletable) !== Boolean(after.nonCompletable)) {
    changes.push({
      field: '条目类型',
      before: before.nonCompletable ? '持久清单' : '普通待办',
      after: after.nonCompletable ? '持久清单' : '普通待办',
    });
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
  if (!deepEqual(before.tagIds, after.tagIds)) {
    changes.push({ field: '标签', before: formatTagList(beforeState, before.tagIds), after: formatTagList(afterState, after.tagIds) });
  }
  if (before.parentId === after.parentId && (before.order !== after.order ||
      (before.isPinned && after.isPinned && before.pinnedOrder !== after.pinnedOrder))) {
    changes.push({ field: '同层顺序', before: '原位置', after: '移至末尾' });
  }
  if (before.snoozedUntil && !after.snoozedUntil) {
    changes.push({ field: '稍后提醒', before: before.snoozedUntil, after: '取消' });
  }
  if (before.reminderOffsets?.length && !after.reminderOffsets?.length) {
    changes.push({ field: '提前提醒', before: before.reminderOffsets.join('、') + ' 分钟', after: '取消' });
  }
  if (before.note !== after.note) {
    changes.push({
      field: '备注',
      before: before.note || '空',
      after: after.note || '空',
    });
  }
  if (before.reminderTime !== after.reminderTime) {
    changes.push({ field: '提醒时间', before: before.reminderTime ?? '默认', after: after.reminderTime ?? '默认' });
  }
  if (Boolean(before.syncToDeviceCalendar) !== Boolean(after.syncToDeviceCalendar)) {
    changes.push({ field: '推送到系统日历', before: before.syncToDeviceCalendar ? '是' : '否', after: after.syncToDeviceCalendar ? '是' : '否' });
  }
  if (!deepEqual(before.recurrence, after.recurrence)) {
    changes.push({
      field: '重复规则',
      before: before.recurrence ? formatRecurrenceLabel(before.recurrence) : '无',
      after: after.recurrence ? formatRecurrenceLabel(after.recurrence) : '无',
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
  context: ProposalBuildContext,
): ProposalBuildResult {
  if (input.operations.length === 0) {
    return { ok: false, errors: ['Proposal 至少需要一条操作。'] };
  }
  if (input.operations.length > MAX_PROPOSAL_OPS) {
    return { ok: false, errors: [`单次 Proposal 最多包含 ${MAX_PROPOSAL_OPS} 条操作。`] };
  }

  const allocatedIds: string[] = [];
  const ctx: ProposalBuildContext = {
    ...context,
    nextId: () => {
      const id = context.nextId();
      allocatedIds.push(id);
      return id;
    },
  };
  let working = state;
  const base: ProposalBaseSnapshot = { taskRevs: Object.create(null), tagRevs: Object.create(null) };
  const tempIds = new Map<string, string>();
  const diffs: ProposalDiffItem[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const createdPageIds: string[] = [];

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
          changes: [
            { field: '名称', before: '—', after: `#${created.tag.name}` },
            ...(created.tag.color ? [{ field: '颜色', before: '—', after: created.tag.color }] : []),
          ],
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

        if (!validScheduleRange(op)) {
          errors.push(labelPrefix + '：计划结束时间需与开始时间格式一致且不能早于开始时间。');
          break;
        }
        const created = createTask(
          working,
          {
            parentId,
            title: op.title,
            note: op.note,
            iconColor: op.iconColor,
            status: op.status ?? (parentId && isInInboxScope(working.tasks, parentId) ? 'inbox' : 'active'),
            priority: op.priority,
            isPinned: op.isPinned,
            isFocused: op.isFocused,
            isList: op.isList,
            nonCompletable: op.nonCompletable,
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
        if (created.task.iconColor) {
          changes.push({ field: '图标颜色', before: '—', after: created.task.iconColor });
        }
        if (created.task.scheduledAt) {
          const end = created.task.scheduledEndAt ? ` ~ ${created.task.scheduledEndAt}` : '';
          changes.push({ field: '计划时间', before: '—', after: created.task.scheduledAt + end });
        }
        if (created.task.dueAt) {
          changes.push({ field: '截止时间', before: '—', after: created.task.dueAt });
        }
        if (created.task.note) changes.push({ field: '备注', before: '—', after: created.task.note });
        if (created.task.isPinned) changes.push({ field: '置顶', before: '—', after: '是' });
        if (created.task.reminderTime) changes.push({ field: '提醒时间', before: '—', after: created.task.reminderTime });
        if (created.task.recurrence) changes.push({ field: '重复规则', before: '—', after: formatRecurrenceLabel(created.task.recurrence) });
        if (created.task.isFocused) {
          changes.push({ field: '今日焦点', before: '—', after: '是' });
        }
        if (created.task.isList && !created.task.nonCompletable) {
          changes.push({ field: '清单模式', before: '—', after: '清单' });
        }
        if (created.task.nonCompletable) {
          changes.push({ field: '条目类型', before: '—', after: '持久清单' });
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
          for (const tid of before.tagIds) {
            if (state.tags[tid]) recordTagBaseRev(state, base, tid);
          }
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
        if (!validScheduleRange(patch, before)) {
          errors.push(labelPrefix + '：请同时调整或清除计划结束时间，确保计划时段有效。');
          break;
        }
        const next = updateTask(working, op.taskId, patch, ctx.nowIso, ctx.todayYmd);
        if (next === working) {
          errors.push(`${labelPrefix}：修改待办「${before.title}」失败。`);
          break;
        }
        const after = next.tasks[op.taskId]!;
        const changes = diffTaskFields(beforeState, next, before, after);
        if (!changes.length) {
          warnings.push('「' + before.title + '」没有可应用的字段变化，已跳过。');
          break;
        }
        working = next;
        diffs.push({
          index: i,
          op: op.op,
          targetId: after.id,
          targetTitle: after.title,
          label: '修改待办',
          changes,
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

        if (!validScheduleRange(op, before)) {
          errors.push(labelPrefix + '：请同时调整或清除计划结束时间，确保计划时段有效。');
          break;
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
        if (before.nonCompletable === true) {
          errors.push(`${labelPrefix}：持久清单「${before.title}」不可标记完成。`);
          break;
        }
        if (state.tasks[op.taskId]) recordTaskBaseRev(state, base, op.taskId);
        if (before.status === 'done' && op.stopRecurrence && !before.recurrence) {
          errors.push(`${labelPrefix}：「${before.title}」已完成且没有重复规则。`);
          break;
        }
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
          label: before.status === 'done' && !op.stopRecurrence ? '恢复未完成' : '标记完成',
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

      case 'create_custom_page': {
        const pageTitle = op.title.trim();
        if (!pageTitle || pageTitle.length > 40) {
          errors.push(`${labelPrefix}：页面标题须为 1–40 字。`);
          break;
        }
        if (!op.sections || op.sections.length < 1 || op.sections.length > 8) {
          errors.push(`${labelPrefix}：页面须包含 1–8 个分区。`);
          break;
        }
        const resolvedSections: PageSectionConfig[] = [];
        let failed = false;
        for (const sec of op.sections) {
          const secTitle = sec.title.trim();
          if (!secTitle || secTitle.length > 40) {
            errors.push(`${labelPrefix}：分区标题须为 1–40 字。`);
            failed = true;
            break;
          }

          let resolvedSource: SectionSource;
          if (sec.source.kind === 'all-active' || sec.source.kind === 'focus' || sec.source.kind === 'inbox') {
            resolvedSource = sec.source;
          } else if (sec.source.kind === 'tag') {
            if (sec.source.tagId) {
              const tag = working.tags[sec.source.tagId];
              if (!tag || tag.deletedAt !== null) {
                errors.push(`${labelPrefix}：分区「${secTitle}」引用的标签 ${sec.source.tagId} 不存在或已删除。`);
                failed = true;
                break;
              }
              if (state.tags[tag.id]) recordTagBaseRev(state, base, tag.id);
              resolvedSource = { kind: 'tag', tagId: tag.id };
            } else if (sec.source.tagName) {
              const tagRes = resolveOrCreateTagNames(state, working, base, [sec.source.tagName], ctx, warnings);
              working = tagRes.state;
              if (tagRes.ids.length === 0) {
                errors.push(`${labelPrefix}：分区「${secTitle}」标签名称无效。`);
                failed = true;
                break;
              }
              resolvedSource = { kind: 'tag', tagId: tagRes.ids[0]! };
            } else {
              errors.push(`${labelPrefix}：分区「${secTitle}」缺少标签引用。`);
              failed = true;
              break;
            }
          } else {
            let parentId: string;
            if (sec.source.parentTempId) {
              const resolved = tempIds.get(sec.source.parentTempId);
              if (!resolved) {
                errors.push(`${labelPrefix}：分区「${secTitle}」未找到前置 parentTempId「${sec.source.parentTempId}」。`);
                failed = true;
                break;
              }
              parentId = resolved;
            } else if (sec.source.parentId) {
              const parent = working.tasks[sec.source.parentId];
              if (!parent || parent.deletedAt !== null) {
                errors.push(`${labelPrefix}：分区「${secTitle}」引用的容器 ${sec.source.parentId} 不存在或已删除。`);
                failed = true;
                break;
              }
              if (state.tasks[parent.id]) recordAncestorChain(state, base, parent.id);
              parentId = parent.id;
            } else {
              errors.push(`${labelPrefix}：分区「${secTitle}」缺少容器引用。`);
              failed = true;
              break;
            }
            resolvedSource = { kind: 'parent', parentId };
          }

          let resolvedBoardParentId: string | null | undefined;
          if (sec.boardParentTempId) {
            const resolved = tempIds.get(sec.boardParentTempId);
            if (!resolved) {
              errors.push(`${labelPrefix}：分区「${secTitle}」未找到前置 boardParentTempId「${sec.boardParentTempId}」。`);
              failed = true;
              break;
            }
            resolvedBoardParentId = resolved;
          } else if (sec.boardParentId !== undefined) {
            if (sec.boardParentId === null) {
              resolvedBoardParentId = null;
            } else {
              const bp = working.tasks[sec.boardParentId];
              if (!bp || bp.deletedAt !== null) {
                errors.push(`${labelPrefix}：分区「${secTitle}」引用的看板父项 ${sec.boardParentId} 不存在或已删除。`);
                failed = true;
                break;
              }
              if (state.tasks[bp.id]) recordAncestorChain(state, base, bp.id);
              resolvedBoardParentId = bp.id;
            }
          }

          const resolvedFilter: TaskFilterSpec = {};
          if (sec.filter) {
            if (sec.filter.query !== undefined) resolvedFilter.query = sec.filter.query;
            if (sec.filter.statuses !== undefined) resolvedFilter.statuses = [...sec.filter.statuses];
            if (sec.filter.priorities !== undefined) resolvedFilter.priorities = [...sec.filter.priorities];
            if (sec.filter.dueState !== undefined) resolvedFilter.dueState = sec.filter.dueState;
            if (sec.filter.dateState !== undefined) resolvedFilter.dateState = sec.filter.dateState;
            if (sec.filter.focusedOnly !== undefined) resolvedFilter.focusedOnly = sec.filter.focusedOnly;
            if (sec.filter.pinnedOnly !== undefined) resolvedFilter.pinnedOnly = sec.filter.pinnedOnly;
            if (sec.filter.leavesOnly !== undefined) resolvedFilter.leavesOnly = sec.filter.leavesOnly;
            if (sec.filter.tagMatch !== undefined) resolvedFilter.tagMatch = sec.filter.tagMatch;

            const filterTagIds: string[] = [];
            if (sec.filter.tagIds) {
              for (const tid of sec.filter.tagIds) {
                const t = working.tags[tid];
                if (!t || t.deletedAt !== null) {
                  errors.push(`${labelPrefix}：分区「${secTitle}」筛选标签 ${tid} 不存在或已删除。`);
                  failed = true;
                  break;
                }
                if (state.tags[tid]) recordTagBaseRev(state, base, tid);
                filterTagIds.push(tid);
              }
              if (failed) break;
            }
            if (sec.filter.tagNames && sec.filter.tagNames.length > 0) {
              const tagRes = resolveOrCreateTagNames(state, working, base, sec.filter.tagNames, ctx, warnings);
              working = tagRes.state;
              filterTagIds.push(...tagRes.ids);
            }
            if (filterTagIds.length > 0) {
              resolvedFilter.tagIds = [...new Set(filterTagIds)];
            }
          }

          resolvedSections.push({
            id: ctx.nextId(),
            title: secTitle,
            source: resolvedSource,
            filter: resolvedFilter,
            presentation: sec.presentation,
            ...(sec.boardDimension ? { boardDimension: sec.boardDimension } : {}),
            ...(resolvedBoardParentId !== undefined ? { boardParentId: resolvedBoardParentId } : {}),
            sort: sec.sort ?? 'manual',
          });
        }
        if (failed) break;

        const pageId = ctx.nextId();
        const page: CustomPageConfig = {
          id: pageId,
          title: pageTitle,
          icon: op.icon?.trim() || 'dashboard',
          ...(op.layout ? { layout: op.layout } : {}),
          sections: resolvedSections,
        };
        if (working.viewConfig.customPages.some((existing) => existing.id === pageId)) {
          errors.push(`${labelPrefix}：页面 ID 已存在，请重新生成。`);
          break;
        }
        let nextViewConfig: ViewConfig = {
          ...working.viewConfig,
          customPages: [...working.viewConfig.customPages, page],
        };
        if (op.addToMenu !== false && working.viewConfig.menu[0]?.id) {
          nextViewConfig = addMenuItem(nextViewConfig, working.viewConfig.menu[0].id, {
            id: ctx.nextId(),
            kind: 'custom-page',
            pageId: page.id,
            label: page.title,
          });
        }
        if (op.pinToNav === true) {
          nextViewConfig = addNavEntry(nextViewConfig, 'desktop', {
            id: ctx.nextId(),
            kind: 'custom-page',
            pageId: page.id,
            label: page.title,
          });
          nextViewConfig = addNavEntry(nextViewConfig, 'mobile', {
            id: ctx.nextId(),
            kind: 'custom-page',
            pageId: page.id,
            label: page.title,
          });
        }
        working = { ...working, viewConfig: nextViewConfig };
        createdPageIds.push(page.id);
        const changes: ProposalFieldDelta[] = [
          { field: '布局', before: '—', after: LAYOUT_LABELS[page.layout ?? 'stack'] },
          ...page.sections.map((s, sIdx) => ({
            field: `分区 ${sIdx + 1}`,
            before: '—',
            after: `${s.title}（${PRESENTATION_LABELS[s.presentation]}）`,
          })),
        ];
        if (nextViewConfig.menu.some((group) => group.items.some((item) => item.kind === 'custom-page' && item.pageId === pageId))) {
          changes.push({ field: '常驻菜单', before: '—', after: '添加页面入口' });
        }
        if (op.pinToNav === true) {
          changes.push({ field: '导航栏', before: '—', after: '固定到桌面和移动端' });
        }
        diffs.push({
          index: i,
          op: op.op,
          targetId: page.id,
          targetTitle: page.title,
          label: '新建看板页',
          changes,
        });
        break;
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  if (working === state) return { ok: false, errors: [...warnings, '没有可应用的修改。'] };

  // Reducers can also change parents, siblings and descendants (e.g. repeat resets).
  // Collect the actual write set once, rather than guessing it per operation.
  if (working.tasks !== state.tasks) {
    const explicit = new Set(diffs.map((item) => item.targetId));
    const explicitDeletes = new Set(diffs.filter((item) => item.op === 'soft_delete_task').map((item) => item.targetId));
    const indirect: string[] = [];
    let count = 0;
    for (const id in state.tasks) {
      const before = state.tasks[id]!;
      const after = working.tasks[id]!;
      if (before === after) continue;
      recordTaskBaseRev(state, base, id);
      if (after.deletedAt !== null ? explicitDeletes.has(id) : explicit.has(id)) continue;
      count++;
      if (indirect.length >= 5) continue;
      const effect = after.deletedAt !== null ? '移入回收站'
        : before.status !== after.status ? STATUS_LABELS[after.status]
          : before.isList !== after.isList ? '转为清单' : '顺序调整';
      indirect.push(`「${before.title}」${effect}`);
    }
    if (count) warnings.push(`还将联动修改 ${count} 条待办：${indirect.join('、')}${count > indirect.length ? '等' : ''}。`);
  }

  const summary = input.summary?.trim() || `AI 修改建议（${diffs.length} 项）`;
  return {
    ok: true,
    proposal: {
      id: context.nextId(),
      allocatedIds,
      todayYmd: ctx.todayYmd,
      summary,
      createdAt: ctx.nowIso,
      operations: input.operations,
      diffs,
      base,
      previewState: working,
      warnings,
      ...(createdPageIds.length > 0 ? { createdPageIds } : {}),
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
  // Replay against live state, not the whole old preview. This retains unrelated edits,
  // recomputes ordering and merges pages/menu entries into the latest view config.
  let cursor = 0;
  const replay = recomputeProposal(currentState, proposal, {
    nowIso: proposal.createdAt,
    todayYmd: proposal.todayYmd,
    nextId: () => proposal.allocatedIds[cursor++] ?? proposal.id,
  });
  if (!replay.ok || !deepEqual(replay.proposal.base, proposal.base) ||
      !deepEqual(replay.proposal.diffs, proposal.diffs) || !deepEqual(replay.proposal.warnings, proposal.warnings) ||
      !deepEqual(replay.proposal.allocatedIds, proposal.allocatedIds)) {
    return {
      ok: false, reason: 'STALE',
      reasons: replay.ok ? ['关联待办、标签或页面的变更范围已改变。'] : replay.errors,
      message: '预览期间变更范围已改变，请重新计算差异后再确认。',
    };
  }
  return {
    ok: true,
    state: replay.proposal.previewState,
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
  index: TreeIndex,
) {
  const eff = resolveEffectivePriority(task.id, state.tasks, index.priorityMemo);
  const due = resolveDue(task);
  return {
    id: task.id,
    parentId: task.parentId,
    title: task.title,
    ...(task.iconColor ? { iconColor: task.iconColor } : {}),
    status: task.status,
    priority: task.priority,
    effectivePriority: eff.value,
    isPinned: task.isPinned,
    isFocused: task.isFocused,
    focusedDate: task.focusedDate,
    isCarriedFocus:
      task.isFocused &&
      task.status !== 'done' &&
      task.status !== 'abandoned' &&
      task.focusedDate !== null &&
      task.focusedDate < todayYmd,
    scheduledAt: task.scheduledAt,
    scheduledEndAt: task.scheduledEndAt,
    scheduledHasTime: task.scheduledHasTime,
    dueAt: task.dueAt,
    effectiveDue: due?.value ?? null,
    overdue: task.status !== 'done' && task.status !== 'abandoned' && isDueOverdue(due, todayYmd, nowLocalIso),
    tagIds: task.tagIds,
    childCount: index.childrenByParent.get(task.id)?.length ?? 0,
    noteSnippet: task.note ? `${task.note.slice(0, 120)}${task.note.length > 120 ? '…' : ''}` : '',
    ...(task.isList ? { isList: true } : {}),
    ...(task.nonCompletable ? { nonCompletable: true } : {}),
    deletedAt: task.deletedAt,
    rev: task.rev,
  };
}

function parseExpectedBase(raw: unknown): ProposalBaseSnapshot | null | 'invalid' {
  if (raw === undefined) return null;
  if (!isRecord(raw) || !isRecord(raw.taskRevs) || !isRecord(raw.tagRevs)) return 'invalid';
  if (Object.keys(raw).some((key) => !['taskRevs', 'tagRevs', 'targetVersion'].includes(key))) return 'invalid';
  if (raw.targetVersion !== undefined && (typeof raw.targetVersion !== 'string' || !raw.targetVersion)) return 'invalid';
  for (const map of [raw.taskRevs, raw.tagRevs]) {
    for (const [k, v] of Object.entries(map)) {
      if (!k.trim() || (v !== null && (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1))) return 'invalid';
    }
  }
  return { taskRevs: raw.taskRevs as ProposalBaseSnapshot['taskRevs'], tagRevs: raw.tagRevs as ProposalBaseSnapshot['tagRevs'], targetVersion: raw.targetVersion };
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
    ...(proposal.createdPageIds ? { createdPageIds: proposal.createdPageIds } : {}),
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
  const input = rawArgs === undefined ? {} : rawArgs;
  const invalid = validateAiToolCall(toolName, input, ctx.allowWrite);
  if (invalid) return invalid;
  const args = input as Record<string, unknown>;

  switch (toolName) {
    case 'list_tasks': {
      const includeDeleted = args.includeDeleted === true;
      const limit = (args.limit as number | undefined) ?? 50;
      const index = buildTreeIndex(state.tasks);
      const out = [];
      for (const task of Object.values(state.tasks)) {
        if (!includeDeleted && task.deletedAt !== null) continue;
        if (args.status !== undefined && task.status !== args.status) continue;
        if (args.parentId !== undefined && task.parentId !== args.parentId) continue;
        if (typeof args.tagId === 'string' && !task.tagIds.includes(args.tagId)) continue;
        if (args.focusedOnly === true && !task.isFocused) continue;
        if (args.priority !== undefined && resolveEffectivePriority(task.id, state.tasks, index.priorityMemo).value !== args.priority) continue;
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
          tasks: out.slice(0, limit).map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, index)),
        },
      };
    }

    case 'get_task': {
      if (typeof args.taskId !== 'string' || !args.taskId.trim()) {
        return { ok: false, code: 'INVALID_ARGS', message: 'taskId is required.' };
      }
      const id = args.taskId.trim();
      const task = Object.hasOwn(state.tasks, id) ? state.tasks[id] : undefined;
      if (!task) {
        return { ok: false, code: 'NOT_FOUND', message: `Task not found: ${args.taskId}` };
      }
      const index = buildTreeIndex(state.tasks);
      const children = (index.childrenByParent.get(task.id) ?? [])
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map((c) => summarizeTask(state, c, ctx.todayYmd, ctx.nowLocalIso, index));
      return {
        ok: true,
        mutated: false,
        data: {
          task,
          effectivePriority: resolveEffectivePriority(task.id, state.tasks, index.priorityMemo),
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
      const { limit = 50, ...filter } = args as TaskFilterSpec & { limit?: number };
      const index = buildTreeIndex(state.tasks);
      const matched = index.liveTasks
        .filter(createTaskMatcher(filter, state, ctx.todayYmd, ctx.nowLocalIso, index))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      return {
        ok: true,
        mutated: false,
        data: {
          total: matched.length,
          tasks: matched.slice(0, limit).map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, index)),
        },
      };
    }

    case 'get_focus_and_inbox': {
      const index = buildTreeIndex(state.tasks);
      const live = index.liveTasks;
      const focus = live
        .filter((t) => t.status !== 'done' && t.status !== 'abandoned' && t.isFocused)
        .sort((a, b) => (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) || a.order - b.order)
        .map((t) => ({
          ...summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, index),
          breadcrumb: getBreadcrumb(state.tasks, t.id),
        }));
      const inbox = live
        .filter((t) => t.status === 'inbox')
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map((t) => summarizeTask(state, t, ctx.todayYmd, ctx.nowLocalIso, index));
      const activeLists = live.filter((t) => t.status === 'active' && t.isList === true);
      const candidateParents = (activeLists.length > 0 ? activeLists : live.filter((t) => t.status === 'active' && t.parentId === null))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .slice(0, 40)
        .map((t) => ({
          id: t.id,
          title: t.title,
          ...(t.iconColor ? { iconColor: t.iconColor } : {}),
          childCount: index.childrenByParent.get(t.id)?.length ?? 0,
        }));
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
      const days = (args.days as number | undefined) ?? 7;
      const horizonYmd = addDaysYmd(ctx.todayYmd, days);
      const index = buildTreeIndex(state.tasks);
      const overdue = [];
      const upcoming = [];
      const highPriorityDateless = [];
      for (const task of Object.values(state.tasks)) {
        if (task.deletedAt !== null || task.status === 'done' || task.status === 'abandoned') continue;
        const due = resolveDue(task);
        if (due) {
          if (isDueOverdue(due, ctx.todayYmd, ctx.nowLocalIso)) {
            overdue.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, index));
          } else if (due.value.slice(0, 10) <= horizonYmd) {
            upcoming.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, index));
          }
          continue;
        }
        if (task.scheduledAt === null) {
          const eff = resolveEffectivePriority(task.id, state.tasks, index.priorityMemo).value;
          if (eff === 'urgent' || eff === 'high') {
            highPriorityDateless.push(summarizeTask(state, task, ctx.todayYmd, ctx.nowLocalIso, index));
          }
        }
      }
      return {
        ok: true,
        mutated: false,
        data: { todayYmd: ctx.todayYmd, days, overdue, upcoming, highPriorityDateless },
      };
    }

    case 'propose_changes':
    case 'apply_changes': {
      const dryRun = toolName === 'propose_changes' || args.dryRun === true;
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
        if (expectedBase.targetVersion !== ctx.versionForBase?.(expectedBase)) {
          return { ok: false, code: 'STALE', message: '数据源或目标内容已改变，请重新预览后重试。' };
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
      if (expectedBase && (
        Object.keys(built.proposal.base.taskRevs).some((id) => !Object.hasOwn(expectedBase.taskRevs, id)) ||
        Object.keys(built.proposal.base.tagRevs).some((id) => !Object.hasOwn(expectedBase.tagRevs, id))
      )) {
        return { ok: false, code: 'STALE', message: '本次操作涉及未预览的待办或标签，请重新预览后重试。' };
      }
      if (ctx.versionForBase) built.proposal.base.targetVersion = ctx.versionForBase(built.proposal.base);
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
