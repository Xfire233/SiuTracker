import { normalizeIconColor } from './colors';
import {
  CYCLE_BREAK_AUTHOR,
  createBaselineHlc,
  deriveCycleBreakHlc,
  hlcAuthor,
  hlcWallMs,
  maxHlc,
  sanitizeDeviceId,
  tickHlc,
} from './hlc';
import type { IdGenerator } from './ports';
import { normalizeRecurrenceExclusions } from './recurrence';
import { normalizeTagName } from './tags';
import { CURRENT_SCHEMA_VERSION } from './types';
import type {
  AppState,
  ConflictRecord,
  CustomPageConfig,
  DevicePayload,
  HlcString,
  SyncMetadata,
  Tag,
  TagFieldGroup,
  Task,
  TaskFieldGroup,
  VectorClock,
  ViewConfig,
  ViewConfigSlot,
} from './types';
import { createDefaultViewConfig, DEFAULT_THEME_COLOR, normalizeViewConfig } from './viewConfig';

export const TASK_FIELD_GROUPS: readonly TaskFieldGroup[] = [
  'title',
  'note',
  'status',
  'parent',
  'priority',
  'pin',
  'focus',
  'schedule',
  'due',
  'recurrence',
  'reminder',
  'tags',
  'childSort',
  'deleted',
  'calendar',
];

export const TAG_FIELD_GROUPS: readonly TagFieldGroup[] = ['name', 'color', 'order', 'deleted'];

export const VIEW_CONFIG_SLOTS: readonly ViewConfigSlot[] = [
  'rowDisplay',
  'theme',
  'defaultSort',
  'defaultHomeTarget',
  'showCompleted',
  'createDefaults',
  'navDesktop',
  'navMobile',
  'menu',
  'recentTargets',
  'boardHideEmpty',
  'trashRetentionDays',
  'taskTemplates',
  'fuzzyTimes',
];

const MS_PER_DAY = 86_400_000;

function normalizeReminderOffsets(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const unique = [
    ...new Set(
      raw.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 43200),
    ),
  ]
    .sort((a, b) => a - b)
    .slice(0, 6);
  return unique.length > 0 ? unique : undefined;
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) out[k] = cloneValue(v);
  }
  return out as T;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, k) || !deepEqual(objA[k], objB[k])) {
      return false;
    }
  }
  return true;
}

interface TaskTitleContent {
  title: string;
  iconColor: string | null;
}

function readTaskTitle(task: Task): TaskTitleContent {
  return { title: task.title, iconColor: task.iconColor ?? null };
}

export function readTaskGroup(task: Task, group: TaskFieldGroup): unknown {
  switch (group) {
    case 'title':
      return task.iconColor ? readTaskTitle(task) : task.title;
    case 'note':
      return task.note;
    case 'status':
      return {
        status: task.status,
        completedAt: task.completedAt,
        abandonedAt: task.abandonedAt ?? null,
        isList: task.isList === true || task.nonCompletable === true,
        nonCompletable: task.nonCompletable === true,
      };
    case 'parent':
      return { parentId: task.parentId, order: task.order };
    case 'priority':
      return task.priority;
    case 'pin':
      return { isPinned: task.isPinned, pinnedOrder: task.pinnedOrder };
    case 'focus':
      return { isFocused: task.isFocused, focusedDate: task.focusedDate, focusOrder: task.focusOrder };
    case 'schedule':
      return {
        scheduledAt: task.scheduledAt,
        scheduledEndAt: task.scheduledEndAt,
        scheduledHasTime: task.scheduledHasTime,
      };
    case 'due':
      return { dueAt: task.dueAt, dueHasTime: task.dueHasTime, clearDue: task.clearDue === true };
    case 'recurrence':
      return task.recurrence ? cloneValue(task.recurrence) : null;
    case 'reminder': {
      const offsets = normalizeReminderOffsets(task.reminderOffsets);
      return {
        reminderTime: task.reminderTime ?? null,
        ...(offsets ? { reminderOffsets: offsets } : {}),
        snoozedUntil: task.snoozedUntil ?? null,
      };
    }
    case 'tags':
      return [...task.tagIds];
    case 'childSort':
      return task.childSortOverride;
    case 'deleted':
      return task.deletedAt;
    case 'calendar':
      return {
        syncToDeviceCalendar: task.syncToDeviceCalendar === true,
        externalIcsUid: task.externalIcsUid ?? null,
        externalIcsRecurrenceId: task.externalIcsRecurrenceId ?? null,
      };
  }
}

export function writeTaskGroup(task: Task, group: TaskFieldGroup, value: unknown): Task {
  const next: Task = { ...task };
  switch (group) {
    case 'title': {
      if (typeof value === 'string') {
        next.title = value;
        delete next.iconColor;
      } else {
        const content = value as TaskTitleContent;
        next.title = content.title;
        next.iconColor = normalizeIconColor(content.iconColor) ?? null;
      }
      break;
    }
    case 'note':
      next.note = value as string;
      break;
    case 'status': {
      const v = value as {
        status: Task['status'];
        completedAt: string | null;
        abandonedAt?: string | null;
        isList?: boolean;
        nonCompletable?: boolean;
      };
      next.status = v.status;
      next.completedAt = v.completedAt;
      next.abandonedAt = v.abandonedAt ?? null;
      if (v.nonCompletable) {
        next.nonCompletable = true;
        next.isList = true;
      } else {
        delete next.nonCompletable;
        if (v.isList) next.isList = true;
        else delete next.isList;
      }
      break;
    }
    case 'parent': {
      const v = value as { parentId: string | null; order: number };
      next.parentId = v.parentId;
      next.order = v.order;
      break;
    }
    case 'priority':
      next.priority = value as Task['priority'];
      break;
    case 'pin': {
      const v = value as { isPinned: boolean; pinnedOrder: number | null };
      next.isPinned = v.isPinned;
      next.pinnedOrder = v.pinnedOrder;
      break;
    }
    case 'focus': {
      const v = value as { isFocused: boolean; focusedDate: string | null; focusOrder: number | null };
      next.isFocused = v.isFocused;
      next.focusedDate = v.focusedDate;
      next.focusOrder = v.focusOrder;
      break;
    }
    case 'schedule': {
      const v = value as {
        scheduledAt: string | null;
        scheduledEndAt: string | null;
        scheduledHasTime: boolean;
      };
      next.scheduledAt = v.scheduledAt;
      next.scheduledEndAt = v.scheduledEndAt;
      next.scheduledHasTime = v.scheduledHasTime;
      break;
    }
    case 'due': {
      const v = value as { dueAt: string | null; dueHasTime: boolean; clearDue: boolean };
      next.dueAt = v.dueAt;
      next.dueHasTime = v.dueHasTime;
      if (v.clearDue) next.clearDue = true;
      else delete next.clearDue;
      break;
    }
    case 'recurrence':
      next.recurrence = value
        ? normalizeRecurrenceExclusions(cloneValue(value as NonNullable<Task['recurrence']>))
        : null;
      break;
    case 'reminder': {
      if (value === null || typeof value === 'string') {
        if (value) next.reminderTime = value;
        else delete next.reminderTime;
        break;
      }
      const v = value as {
        reminderTime?: string | null;
        reminderOffsets?: number[];
        snoozedUntil?: string | null;
      };
      if (v.reminderTime) next.reminderTime = v.reminderTime;
      else delete next.reminderTime;
      const offsets = normalizeReminderOffsets(v.reminderOffsets);
      if (offsets) next.reminderOffsets = offsets;
      else delete next.reminderOffsets;
      next.snoozedUntil = v.snoozedUntil ?? null;
      break;
    }
    case 'tags':
      next.tagIds = [...(value as string[])];
      break;
    case 'childSort':
      next.childSortOverride = value as Task['childSortOverride'];
      break;
    case 'deleted':
      next.deletedAt = value as string | null;
      break;
    case 'calendar': {
      const v = value as {
        syncToDeviceCalendar: boolean;
        externalIcsUid: string | null;
        externalIcsRecurrenceId: string | null;
      };
      if (v.syncToDeviceCalendar) next.syncToDeviceCalendar = true;
      else delete next.syncToDeviceCalendar;
      if (v.externalIcsUid !== null) next.externalIcsUid = v.externalIcsUid;
      else delete next.externalIcsUid;
      if (v.externalIcsRecurrenceId !== null) next.externalIcsRecurrenceId = v.externalIcsRecurrenceId;
      else delete next.externalIcsRecurrenceId;
      break;
    }
  }
  return next;
}

function readTagGroup(tag: Tag, group: TagFieldGroup): unknown {
  switch (group) {
    case 'name':
      return tag.name;
    case 'color':
      return tag.color;
    case 'order':
      return tag.order;
    case 'deleted':
      return tag.deletedAt;
  }
}

function writeTagGroup(tag: Tag, group: TagFieldGroup, value: unknown): Tag {
  const next: Tag = { ...tag };
  switch (group) {
    case 'name':
      next.name = value as string;
      break;
    case 'color':
      next.color = value as string | null;
      break;
    case 'order':
      next.order = value as number;
      break;
    case 'deleted':
      next.deletedAt = value as string | null;
      break;
  }
  return next;
}

function readViewSlot(vc: ViewConfig, slot: ViewConfigSlot): unknown {
  switch (slot) {
    case 'rowDisplay':
      return cloneValue(vc.rowDisplay);
    case 'theme':
      return { theme: vc.theme, themeColor: vc.themeColor ?? DEFAULT_THEME_COLOR };
    case 'defaultSort':
      return vc.defaultSort;
    case 'defaultHomeTarget':
      return cloneValue(vc.defaultHomeTarget);
    case 'showCompleted':
      return vc.showCompleted;
    case 'createDefaults':
      return cloneValue(vc.createDefaults);
    case 'navDesktop':
      return cloneValue(vc.nav.desktop);
    case 'navMobile':
      return cloneValue(vc.nav.mobile);
    case 'menu':
      return cloneValue(vc.menu);
    case 'recentTargets':
      return cloneValue(vc.recentTargets);
    case 'boardHideEmpty':
    case 'trashRetentionDays':
    case 'taskTemplates':
    case 'fuzzyTimes':
      return cloneValue(vc[slot]);
  }
}

function writeViewSlot(vc: ViewConfig, slot: ViewConfigSlot, value: unknown): ViewConfig {
  const next: ViewConfig = cloneValue(vc);
  switch (slot) {
    case 'rowDisplay':
      next.rowDisplay = cloneValue(value as ViewConfig['rowDisplay']);
      break;
    case 'theme': {
      if (typeof value === 'string') {
        next.theme = value as ViewConfig['theme'];
      } else {
        const theme = value as Pick<ViewConfig, 'theme' | 'themeColor'>;
        next.theme = theme.theme;
        next.themeColor = theme.themeColor;
      }
      break;
    }
    case 'defaultSort':
      next.defaultSort = value as ViewConfig['defaultSort'];
      break;
    case 'defaultHomeTarget':
      next.defaultHomeTarget = cloneValue(value as ViewConfig['defaultHomeTarget']);
      break;
    case 'showCompleted':
      next.showCompleted = value as boolean;
      break;
    case 'createDefaults':
      next.createDefaults = cloneValue(value as ViewConfig['createDefaults']);
      break;
    case 'navDesktop':
      next.nav.desktop = cloneValue(value as ViewConfig['nav']['desktop']);
      break;
    case 'navMobile':
      next.nav.mobile = cloneValue(value as ViewConfig['nav']['mobile']);
      break;
    case 'menu':
      next.menu = cloneValue(value as ViewConfig['menu']);
      break;
    case 'recentTargets':
    case 'boardHideEmpty':
    case 'trashRetentionDays':
    case 'taskTemplates':
    case 'fuzzyTimes':
      return { ...next, [slot]: cloneValue(value) };
  }
  return next;
}

export function createEmptySyncMeta(): SyncMetadata {
  return {
    hlc: '',
    vectorClock: {},
    taskClocks: {},
    tagClocks: {},
    viewClocks: {},
    customPageClocks: {},
    tombstones: { tasks: {}, tags: {}, customPages: {} },
  };
}

export function cloneSyncMeta(meta: SyncMetadata): SyncMetadata {
  return {
    hlc: meta.hlc,
    vectorClock: { ...meta.vectorClock },
    taskClocks: Object.fromEntries(Object.entries(meta.taskClocks).map(([k, v]) => [k, { ...v }])),
    tagClocks: Object.fromEntries(Object.entries(meta.tagClocks).map(([k, v]) => [k, { ...v }])),
    viewClocks: { ...meta.viewClocks },
    customPageClocks: { ...meta.customPageClocks },
    tombstones: {
      tasks: { ...meta.tombstones.tasks },
      tags: { ...meta.tombstones.tags },
      customPages: { ...meta.tombstones.customPages },
    },
  };
}

function isoToMs(iso: string, fallbackMs: number): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

function bumpMaxClock(meta: SyncMetadata, author: string, clock: HlcString): void {
  meta.hlc = maxHlc(meta.hlc, clock);
  meta.vectorClock[author] = maxHlc(meta.vectorClock[author] ?? '', clock);
}

/**
 * Ensures every entity and ViewConfig slot in `state` carries an HLC baseline derived
 * from its `updatedAt` (used once when migrating an existing local library or re-binding).
 */
export function ensureSyncMetadata(
  state: AppState,
  rawMeta: SyncMetadata | null,
  deviceId: string,
  nowMs: number,
): SyncMetadata {
  const self = sanitizeDeviceId(deviceId);
  const meta = rawMeta ? cloneSyncMeta(rawMeta) : createEmptySyncMeta();
  const defaultVc = createDefaultViewConfig();

  for (const task of Object.values(state.tasks)) {
    const base = createBaselineHlc(isoToMs(task.updatedAt, nowMs), self);
    const map = (meta.taskClocks[task.id] ??= {});
    for (const g of TASK_FIELD_GROUPS) {
      if (!map[g]) {
        map[g] = base;
        bumpMaxClock(meta, self, base);
      }
    }
  }

  for (const tag of Object.values(state.tags)) {
    const base = createBaselineHlc(isoToMs(tag.updatedAt, nowMs), self);
    const map = (meta.tagClocks[tag.id] ??= {});
    for (const g of TAG_FIELD_GROUPS) {
      if (!map[g]) {
        map[g] = base;
        bumpMaxClock(meta, self, base);
      }
    }
  }

  // Uncustomized default slots stay at epoch 0 so a fresh blank device yields to an existing vault on merge.
  const emptyBaseline = createBaselineHlc(0, self);
  const activeBaseline = createBaselineHlc(nowMs, self);
  for (const slot of VIEW_CONFIG_SLOTS) {
    if (!meta.viewClocks[slot]) {
      const differs = !deepEqual(readViewSlot(state.viewConfig, slot), readViewSlot(defaultVc, slot));
      const c = differs ? activeBaseline : emptyBaseline;
      meta.viewClocks[slot] = c;
      bumpMaxClock(meta, self, c);
    }
  }

  for (const page of state.viewConfig.customPages) {
    if (!meta.customPageClocks[page.id]) {
      meta.customPageClocks[page.id] = activeBaseline;
      bumpMaxClock(meta, self, activeBaseline);
    }
  }

  return meta;
}

/**
 * Diffs two consecutive local `AppState` snapshots and stamps fresh monotonic HLCs
 * solely on changed field groups, slots, and hard-delete tombstones.
 */
export function recordStateDelta(
  prev: AppState,
  next: AppState,
  currentMeta: SyncMetadata,
  deviceId: string,
  nowMs: number,
  initialized = false,
): { meta: SyncMetadata; dirty: boolean } {
  const self = sanitizeDeviceId(deviceId);
  // The host initializes once on load. Keep earlier queued snapshots immutable
  // without cloning every field clock of every task on every keystroke.
  const base = initialized ? currentMeta : ensureSyncMetadata(prev, currentMeta, self, nowMs);
  const meta: SyncMetadata = { ...base, vectorClock: { ...base.vectorClock }, tombstones: { ...base.tombstones } };
  let dirty = false;
  let tick: HlcString | null = null;

  const getTick = (): HlcString => {
    if (tick === null) {
      tick = tickHlc(meta.hlc, nowMs, self);
      bumpMaxClock(meta, self, tick);
      dirty = true;
    }
    return tick;
  };

  function stampEntities<T, G extends string>(
    from: Record<string, T>, to: Record<string, T>,
    clocks: Record<string, Partial<Record<G, HlcString>>>,
    kind: 'tasks' | 'tags', groups: readonly G[], read: (entity: T, group: G) => unknown,
  ): typeof clocks {
    if (from === to) return clocks;
    let result = clocks;
    for (const id in from) {
      if (to[id]) continue;
      if (meta.tombstones[kind] === base.tombstones[kind]) meta.tombstones[kind] = { ...base.tombstones[kind] };
      meta.tombstones[kind][id] = maxHlc(meta.tombstones[kind][id] ?? '', getTick());
      if (result === clocks) result = { ...clocks };
      delete result[id];
    }
    for (const id in to) {
      const entity = to[id]!;
      const prior = from[id];
      if (prior === entity) continue;
      let row: Partial<Record<G, HlcString>> | undefined;
      for (const group of groups) {
        if (prior && deepEqual(read(prior, group), read(entity, group))) continue;
        row ??= { ...clocks[id] };
        row[group] = getTick();
      }
      if (row) {
        if (result === clocks) result = { ...clocks };
        result[id] = row;
      }
    }
    return result;
  }

  meta.taskClocks = stampEntities(prev.tasks, next.tasks, base.taskClocks, 'tasks', TASK_FIELD_GROUPS, readTaskGroup);
  meta.tagClocks = stampEntities(prev.tags, next.tags, base.tagClocks, 'tags', TAG_FIELD_GROUPS, readTagGroup);

  if (prev.viewConfig !== next.viewConfig) {
    for (const slot of VIEW_CONFIG_SLOTS) {
      if (!deepEqual(readViewSlot(prev.viewConfig, slot), readViewSlot(next.viewConfig, slot))) {
        if (meta.viewClocks === base.viewClocks) meta.viewClocks = { ...base.viewClocks };
        meta.viewClocks[slot] = getTick();
      }
    }
    const prevPages = new Map(prev.viewConfig.customPages.map((p) => [p.id, p]));
    const nextPages = new Map(next.viewConfig.customPages.map((p) => [p.id, p]));
    for (const id of prevPages.keys()) {
      if (!nextPages.has(id)) {
        if (meta.tombstones.customPages === base.tombstones.customPages) {
          meta.tombstones.customPages = { ...base.tombstones.customPages };
        }
        if (meta.customPageClocks === base.customPageClocks) meta.customPageClocks = { ...base.customPageClocks };
        meta.tombstones.customPages[id] = maxHlc(meta.tombstones.customPages[id] ?? '', getTick());
        delete meta.customPageClocks[id];
      }
    }
    for (const [id, page] of nextPages.entries()) {
      const prevPage = prevPages.get(id);
      if (!prevPage || !deepEqual(prevPage, page)) {
        if (meta.customPageClocks === base.customPageClocks) meta.customPageClocks = { ...base.customPageClocks };
        meta.customPageClocks[id] = getTick();
      }
    }
  }

  return { meta: dirty ? meta : base, dirty };
}

export function buildDevicePayload(
  state: AppState,
  meta: SyncMetadata,
  deviceId: string,
  deviceLabel: string,
  syncedAt: string,
  schemaVersion: number,
): DevicePayload {
  const self = sanitizeDeviceId(deviceId);
  return {
    schemaVersion,
    deviceId: self,
    deviceLabel: deviceLabel.trim() || self,
    hlc: meta.hlc,
    vectorClock: { ...meta.vectorClock },
    syncedAt,
    tasks: Object.values(state.tasks).map((t) => cloneValue(t)),
    tags: Object.values(state.tags).map((t) => cloneValue(t)),
    // Subscription URLs can contain private tokens and are device-local.
    viewConfig: cloneValue({ ...state.viewConfig, icsSubscriptions: [] }),
    taskClocks: Object.fromEntries(Object.entries(meta.taskClocks).map(([k, v]) => [k, { ...v }])),
    tagClocks: Object.fromEntries(Object.entries(meta.tagClocks).map(([k, v]) => [k, { ...v }])),
    viewClocks: { ...meta.viewClocks },
    customPageClocks: { ...meta.customPageClocks },
    tombstones: {
      tasks: { ...meta.tombstones.tasks },
      tags: { ...meta.tombstones.tags },
      customPages: { ...meta.tombstones.customPages },
    },
  };
}

function isConcurrentWrite(
  cA: HlcString,
  cB: HlcString,
  vcA: VectorClock,
  vcB: VectorClock,
): boolean {
  if (!cA || !cB || cA === cB) return false;
  const authorA = hlcAuthor(cA);
  const authorB = hlcAuthor(cB);
  if (!authorA || !authorB || authorA === authorB) return false;
  if (authorA === CYCLE_BREAK_AUTHOR || authorB === CYCLE_BREAK_AUTHOR) return false;
  if (hlcWallMs(cA) === 0 || hlcWallMs(cB) === 0) return false;
  const bSawA = (vcB[authorA] ?? '') >= cA;
  const aSawB = (vcA[authorB] ?? '') >= cB;
  return !bSawA && !aSawB;
}

function tasksContentEqual(a: Task, b: Task): boolean {
  for (const g of TASK_FIELD_GROUPS) {
    if (!deepEqual(readTaskGroup(a, g), readTaskGroup(b, g))) return false;
  }
  return true;
}

function tagsContentEqual(a: Tag, b: Tag): boolean {
  for (const g of TAG_FIELD_GROUPS) {
    if (!deepEqual(readTagGroup(a, g), readTagGroup(b, g))) return false;
  }
  return true;
}

function mergeTombstoneMap(
  acc: Record<string, HlcString>,
  incoming: Record<string, HlcString>,
): void {
  for (const [id, clock] of Object.entries(incoming)) {
    acc[id] = maxHlc(acc[id] ?? '', clock);
  }
}

function resolveDuplicateTagNames(
  tags: Record<string, Tag>,
  tagClocks: SyncMetadata['tagClocks'],
  conflicts: ConflictRecord[],
  nowIso: string,
  nextId: IdGenerator,
): void {
  const byNorm = new Map<string, Tag[]>();
  for (const tag of Object.values(tags)) {
    if (tag.deletedAt !== null) continue;
    const key = normalizeTagName(tag.name).toLowerCase();
    const list = byNorm.get(key) ?? [];
    list.push(tag);
    byNorm.set(key, list);
  }
  const used = new Set(byNorm.keys());
  const collidingKeys = [...byNorm.keys()].sort();
  for (const key of collidingKeys) {
    const group = byNorm.get(key)!;
    if (group.length <= 1) continue;
    group.sort((a, b) => {
      const ca = tagClocks[a.id]?.name ?? '';
      const cb = tagClocks[b.id]?.name ?? '';
      if (ca !== cb) return ca < cb ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
    for (let i = 1; i < group.length; i += 1) {
      const dup = group[i]!;
      let candidate = `${dup.name} (冲突)`;
      let n = 2;
      while (used.has(candidate.toLowerCase())) {
        candidate = `${dup.name} (冲突 ${n})`;
        n += 1;
      }
      used.add(candidate.toLowerCase());
      const dupClock = tagClocks[dup.id]?.name ?? '';
      const originalName = dup.name;
      tags[dup.id] = { ...dup, name: candidate };
      const resolvedClock = deriveCycleBreakHlc(dupClock);
      tagClocks[dup.id]!.name = resolvedClock;
      conflicts.push({
        id: nextId(),
        createdAt: nowIso,
        entityKind: 'tag',
        entityId: dup.id,
        entityTitle: candidate,
        fieldGroup: 'name',
        reason: 'duplicate-tag-name',
        winnerClock: resolvedClock,
        loserClock: dupClock,
        loserDeviceId: hlcAuthor(dupClock),
        winnerValue: candidate,
        loserValue: originalName,
      });
    }
  }
}

function breakParentOrphansAndCycles(
  tasks: Record<string, Task>,
  taskClocks: SyncMetadata['taskClocks'],
  conflicts: ConflictRecord[],
  nowIso: string,
  nextId: IdGenerator,
): void {
  const sortedIds = Object.keys(tasks).sort();

  // Promote tasks whose parent was hard-deleted (tombstoned).
  for (const id of sortedIds) {
    const task = tasks[id]!;
    if (task.parentId !== null && !tasks[task.parentId]) {
      const oldClock = taskClocks[id]?.parent ?? '';
      tasks[id] = { ...task, parentId: null };
      const map = (taskClocks[id] ??= {});
      map.parent = deriveCycleBreakHlc(oldClock);
    }
  }

  // Deterministically break every remaining cycle by detaching its oldest parent clock edge.
  const state = new Map<string, 1 | 2>(); // 1 = visiting, 2 = done
  for (const startId of sortedIds) {
    if (state.get(startId) === 2) continue;
    const path: string[] = [];
    const indexInPath = new Map<string, number>();
    let cur: string | null = startId;

    while (cur !== null && tasks[cur] && state.get(cur) !== 2) {
      const seenIdx = indexInPath.get(cur);
      if (seenIdx !== undefined) {
        const cycleIds = path.slice(seenIdx);
        let maxClock: HlcString = '';
        for (const cid of cycleIds) {
          maxClock = maxHlc(maxClock, taskClocks[cid]?.parent ?? '');
        }
        cycleIds.sort((a, b) => {
          const ca = taskClocks[a]?.parent ?? '';
          const cb = taskClocks[b]?.parent ?? '';
          if (ca !== cb) return ca < cb ? -1 : 1; // oldest move breaks first
          return a > b ? -1 : 1; // tie-break: larger task.id lexicographically
        });
        const victimId = cycleIds[0]!;
        const victim = tasks[victimId]!;
        const victimClock = taskClocks[victimId]?.parent ?? '';
        const newClock = deriveCycleBreakHlc(maxClock);
        const previousParent = { parentId: victim.parentId, order: victim.order };
        tasks[victimId] = { ...victim, parentId: null };
        const map = (taskClocks[victimId] ??= {});
        map.parent = newClock;
        conflicts.push({
          id: nextId(),
          createdAt: nowIso,
          entityKind: 'task',
          entityId: victim.id,
          entityTitle: victim.title,
          fieldGroup: 'parent',
          reason: 'cycle-broken',
          winnerClock: newClock,
          loserClock: victimClock,
          loserDeviceId: hlcAuthor(victimClock),
          winnerValue: { parentId: null, order: victim.order },
          loserValue: previousParent,
        });
        break;
      }
      indexInPath.set(cur, path.length);
      path.push(cur);
      state.set(cur, 1);
      cur = tasks[cur]!.parentId;
    }
    for (const id of path) {
      state.set(id, 2);
    }
  }
}

export interface MergeDevicePayloadsInput {
  localState: AppState;
  localMeta: SyncMetadata;
  localDeviceId: string;
  peers: readonly DevicePayload[];
  nowIso: string;
  nowMs: number;
  nextId: IdGenerator;
}

export interface MergeDevicePayloadsResult {
  state: AppState;
  meta: SyncMetadata;
  conflicts: ConflictRecord[];
  changed: boolean;
}

/**
 * Pure CvRDT field-group LWW merge over HLC strings (commutative, associative, idempotent).
 * `vectorClock` filters out sequential overwrites so only genuine concurrent mutations emit ConflictRecords.
 */
export function mergeDevicePayloads(input: MergeDevicePayloadsInput): MergeDevicePayloadsResult {
  const self = sanitizeDeviceId(input.localDeviceId);
  const accMeta = ensureSyncMetadata(input.localState, input.localMeta, self, input.nowMs);
  const accTasks: Record<string, Task> = Object.fromEntries(
    Object.entries(input.localState.tasks).map(([k, v]) => [k, cloneValue(v)]),
  );
  const accTags: Record<string, Tag> = Object.fromEntries(
    Object.entries(input.localState.tags).map(([k, v]) => [k, cloneValue(v)]),
  );
  let accViewConfig: ViewConfig = cloneValue(input.localState.viewConfig);
  const accPages = new Map<string, CustomPageConfig>(
    accViewConfig.customPages.map((p) => [p.id, cloneValue(p)]),
  );
  const conflicts: ConflictRecord[] = [];

  const sortedPeers = [...input.peers].sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0));

  // Union *all* tombstones first, even without a remote peer. No losing
  // register or conflict action may reintroduce a permanently purged ID.
  for (const peer of sortedPeers) {
    mergeTombstoneMap(accMeta.tombstones.tasks, peer.tombstones.tasks);
    mergeTombstoneMap(accMeta.tombstones.tags, peer.tombstones.tags);
    mergeTombstoneMap(accMeta.tombstones.customPages, peer.tombstones.customPages);
  }
  for (const id of Object.keys(accMeta.tombstones.tasks)) {
    delete accTasks[id];
    delete accMeta.taskClocks[id];
  }
  for (const id of Object.keys(accMeta.tombstones.tags)) {
    delete accTags[id];
    delete accMeta.tagClocks[id];
  }
  for (const id of Object.keys(accMeta.tombstones.customPages)) {
    accPages.delete(id);
    delete accMeta.customPageClocks[id];
  }

  for (const peer of sortedPeers) {
    const prevVc = accMeta.vectorClock;

    // 2. Tasks (15 field groups).
    for (const remoteTask of peer.tasks) {
      if (accMeta.tombstones.tasks[remoteTask.id]) continue;
      const remoteClocks = peer.taskClocks[remoteTask.id] ?? {};
      const fallbackRemoteClock = createBaselineHlc(isoToMs(remoteTask.updatedAt, 0), peer.deviceId);
      const localTask = accTasks[remoteTask.id];
      if (!localTask) {
        const cloned = cloneValue(remoteTask);
        accTasks[remoteTask.id] = cloned;
        const clocks: Partial<Record<TaskFieldGroup, HlcString>> = {};
        for (const g of TASK_FIELD_GROUPS) {
          clocks[g] = remoteClocks[g] ?? fallbackRemoteClock;
        }
        accMeta.taskClocks[remoteTask.id] = clocks;
        continue;
      }

      let merged = localTask;
      const localClocks = (accMeta.taskClocks[remoteTask.id] ??= {});
      const fallbackLocalClock = createBaselineHlc(isoToMs(localTask.updatedAt, 0), self);
      for (const g of TASK_FIELD_GROUPS) {
        const cA = localClocks[g] ?? fallbackLocalClock;
        const cB = remoteClocks[g] ?? fallbackRemoteClock;
        if (cA === cB) continue;
        // If either side is colored, the neutral side must explicitly clear the color on win or restore.
        const coloredTitle = g === 'title' && (localTask.iconColor || remoteTask.iconColor);
        const vA = coloredTitle ? readTaskTitle(localTask) : readTaskGroup(localTask, g);
        const vB = coloredTitle ? readTaskTitle(remoteTask) : readTaskGroup(remoteTask, g);
        const bWins = cB > cA;
        if (!deepEqual(vA, vB) && isConcurrentWrite(cA, cB, prevVc, peer.vectorClock)) {
          conflicts.push({
            id: input.nextId(),
            createdAt: input.nowIso,
            entityKind: 'task',
            entityId: remoteTask.id,
            entityTitle: bWins ? remoteTask.title : localTask.title,
            fieldGroup: g,
            reason: 'concurrent-edit',
            winnerClock: bWins ? cB : cA,
            loserClock: bWins ? cA : cB,
            loserDeviceId: hlcAuthor(bWins ? cA : cB),
            winnerValue: cloneValue(bWins ? vB : vA),
            loserValue: cloneValue(bWins ? vA : vB),
          });
        }
        if (bWins) {
          merged = writeTaskGroup(merged, g, vB);
          localClocks[g] = cB;
        } else {
          localClocks[g] = cA;
        }
      }
      merged.createdAt = localTask.createdAt <= remoteTask.createdAt ? localTask.createdAt : remoteTask.createdAt;
      merged.updatedAt = localTask.updatedAt >= remoteTask.updatedAt ? localTask.updatedAt : remoteTask.updatedAt;
      accTasks[remoteTask.id] = merged;
    }

    // 3. Tags (4 field groups).
    for (const remoteTag of peer.tags) {
      if (accMeta.tombstones.tags[remoteTag.id]) continue;
      const remoteClocks = peer.tagClocks[remoteTag.id] ?? {};
      const fallbackRemoteClock = createBaselineHlc(isoToMs(remoteTag.updatedAt, 0), peer.deviceId);
      const localTag = accTags[remoteTag.id];
      if (!localTag) {
        accTags[remoteTag.id] = cloneValue(remoteTag);
        const clocks: Partial<Record<TagFieldGroup, HlcString>> = {};
        for (const g of TAG_FIELD_GROUPS) {
          clocks[g] = remoteClocks[g] ?? fallbackRemoteClock;
        }
        accMeta.tagClocks[remoteTag.id] = clocks;
        continue;
      }

      let merged = localTag;
      const localClocks = (accMeta.tagClocks[remoteTag.id] ??= {});
      const fallbackLocalClock = createBaselineHlc(isoToMs(localTag.updatedAt, 0), self);
      for (const g of TAG_FIELD_GROUPS) {
        const cA = localClocks[g] ?? fallbackLocalClock;
        const cB = remoteClocks[g] ?? fallbackRemoteClock;
        const vA = readTagGroup(localTag, g);
        const vB = readTagGroup(remoteTag, g);
        if (cA === cB) continue;
        const bWins = cB > cA;
        if (!deepEqual(vA, vB) && isConcurrentWrite(cA, cB, prevVc, peer.vectorClock)) {
          conflicts.push({
            id: input.nextId(),
            createdAt: input.nowIso,
            entityKind: 'tag',
            entityId: remoteTag.id,
            entityTitle: bWins ? remoteTag.name : localTag.name,
            fieldGroup: g,
            reason: 'concurrent-edit',
            winnerClock: bWins ? cB : cA,
            loserClock: bWins ? cA : cB,
            loserDeviceId: hlcAuthor(bWins ? cA : cB),
            winnerValue: cloneValue(bWins ? vB : vA),
            loserValue: cloneValue(bWins ? vA : vB),
          });
        }
        if (bWins) {
          merged = writeTagGroup(merged, g, vB);
          localClocks[g] = cB;
        } else {
          localClocks[g] = cA;
        }
      }
      merged.createdAt = localTag.createdAt <= remoteTag.createdAt ? localTag.createdAt : remoteTag.createdAt;
      merged.updatedAt = localTag.updatedAt >= remoteTag.updatedAt ? localTag.updatedAt : remoteTag.updatedAt;
      accTags[remoteTag.id] = merged;
    }

    // 4. ViewConfig top-level slots.
    const normalizedRemoteVc = normalizeViewConfig(peer.viewConfig);
    // Older v1 snapshots shipped some settings before they acquired their
    // own clocks. Preserve a customized value on a fresh device, never
    // promote an absent/default slot over an explicit setting.
    const legacyClock = createBaselineHlc(isoToMs(peer.syncedAt, 0), peer.deviceId);
    let defaults: ViewConfig | undefined;
    for (const slot of VIEW_CONFIG_SLOTS) {
      const cA = accMeta.viewClocks[slot] ?? '';
      const vA = readViewSlot(accViewConfig, slot);
      const vB = readViewSlot(normalizedRemoteVc, slot);
      let cB = peer.viewClocks[slot];
      if (!cB) {
        defaults ??= createDefaultViewConfig();
        if (deepEqual(vB, readViewSlot(defaults, slot)) || hlcWallMs(cA) > 0) continue;
        cB = legacyClock;
        accMeta.hlc = maxHlc(accMeta.hlc, cB);
      }
      if (cA === cB) continue;
      const bWins = cB > cA;
      if (
        slot !== 'recentTargets' &&
        !deepEqual(vA, vB) &&
        isConcurrentWrite(cA, cB, prevVc, peer.vectorClock)
      ) {
        conflicts.push({
          id: input.nextId(),
          createdAt: input.nowIso,
          entityKind: 'view-config',
          entityId: slot,
          entityTitle: `界面配置：${slot}`,
          fieldGroup: slot,
          reason: 'concurrent-edit',
          winnerClock: bWins ? cB : cA,
          loserClock: bWins ? cA : cB,
          loserDeviceId: hlcAuthor(bWins ? cA : cB),
          winnerValue: cloneValue(bWins ? vB : vA),
          loserValue: cloneValue(bWins ? vA : vB),
        });
      }
      if (bWins) {
        accViewConfig = writeViewSlot(accViewConfig, slot, vB);
        accMeta.viewClocks[slot] = cB;
      }
    }

    // 5. Custom pages keyed by id.
    for (const remotePage of normalizedRemoteVc.customPages) {
      if (accMeta.tombstones.customPages[remotePage.id]) continue;
      const cB = peer.customPageClocks[remotePage.id] ?? legacyClock;
      accMeta.hlc = maxHlc(accMeta.hlc, cB);
      const localPage = accPages.get(remotePage.id);
      if (!localPage) {
        accPages.set(remotePage.id, cloneValue(remotePage));
        accMeta.customPageClocks[remotePage.id] = cB;
        continue;
      }
      const cA = accMeta.customPageClocks[remotePage.id] ?? '';
      if (cA === cB) continue;
      const bWins = cB > cA;
      if (!deepEqual(localPage, remotePage) && isConcurrentWrite(cA, cB, prevVc, peer.vectorClock)) {
        conflicts.push({
          id: input.nextId(),
          createdAt: input.nowIso,
          entityKind: 'custom-page',
          entityId: remotePage.id,
          entityTitle: bWins ? remotePage.title : localPage.title,
          fieldGroup: 'customPage',
          reason: 'concurrent-edit',
          winnerClock: bWins ? cB : cA,
          loserClock: bWins ? cA : cB,
          loserDeviceId: hlcAuthor(bWins ? cA : cB),
          winnerValue: cloneValue(bWins ? remotePage : localPage),
          loserValue: cloneValue(bWins ? localPage : remotePage),
        });
      }
      if (bWins) {
        accPages.set(remotePage.id, cloneValue(remotePage));
        accMeta.customPageClocks[remotePage.id] = cB;
      }
    }

    // Observing a replicated snapshot is not itself a new write. Take the
    // maximum as our next tick's floor, never invent an event for a relay.
    accMeta.hlc = maxHlc(accMeta.hlc, peer.hlc);
    for (const [dev, clk] of Object.entries(peer.vectorClock)) bumpMaxClock(accMeta, dev, clk);
  }

  // Strip references only to permanently tombstoned tags (keep soft-deleted tags for auto-reconnect).
  for (const task of Object.values(accTasks)) {
    // Enforce cross-group constraints only on the final winners. Clearing
    // fields on an intermediate list would discard a third peer's edit.
    if (task.nonCompletable) {
      task.isList = true;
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
    } else if (task.recurrence) {
      task.recurrence = normalizeRecurrenceExclusions(task.recurrence);
    }
    if (task.status === 'done' || task.status === 'abandoned') task.snoozedUntil = null;
    if (task.tagIds.some((tid) => Boolean(accMeta.tombstones.tags[tid]))) {
      task.tagIds = task.tagIds.filter((tid) => !accMeta.tombstones.tags[tid]);
    }
  }

  resolveDuplicateTagNames(accTags, accMeta.tagClocks, conflicts, input.nowIso, input.nextId);
  breakParentOrphansAndCycles(accTasks, accMeta.taskClocks, conflicts, input.nowIso, input.nextId);
  // Derived clocks (cycle breaks / duplicate names) can exceed every input.
  for (const clocks of Object.values(accMeta.taskClocks)) {
    accMeta.hlc = maxHlc(accMeta.hlc, clocks.parent ?? '');
  }
  for (const clocks of Object.values(accMeta.tagClocks)) {
    accMeta.hlc = maxHlc(accMeta.hlc, clocks.name ?? '');
  }

  const orderedPages = [...accPages.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  accViewConfig = normalizeViewConfig({ ...accViewConfig, customPages: orderedPages });

  // Increment device-local `rev` on entities whose visible state changed so Undo catches external updates.
  let changed = false;
  const origTaskKeys = Object.keys(input.localState.tasks);
  if (origTaskKeys.length !== Object.keys(accTasks).length) changed = true;
  for (const [id, mergedTask] of Object.entries(accTasks)) {
    const orig = input.localState.tasks[id];
    if (!orig) {
      mergedTask.rev = 1;
      changed = true;
    } else if (!tasksContentEqual(orig, mergedTask)) {
      mergedTask.rev = orig.rev + 1;
      changed = true;
    } else {
      mergedTask.rev = orig.rev;
      if (orig.createdAt !== mergedTask.createdAt || orig.updatedAt !== mergedTask.updatedAt) changed = true;
    }
  }

  const origTagKeys = Object.keys(input.localState.tags);
  if (origTagKeys.length !== Object.keys(accTags).length) changed = true;
  for (const [id, mergedTag] of Object.entries(accTags)) {
    const orig = input.localState.tags[id];
    if (!orig) {
      mergedTag.rev = 1;
      changed = true;
    } else if (!tagsContentEqual(orig, mergedTag)) {
      mergedTag.rev = orig.rev + 1;
      changed = true;
    } else {
      mergedTag.rev = orig.rev;
      if (orig.createdAt !== mergedTag.createdAt || orig.updatedAt !== mergedTag.updatedAt) changed = true;
    }
  }

  if (!deepEqual(input.localState.viewConfig, accViewConfig)) {
    changed = true;
  }

  return {
    state: { tasks: accTasks, tags: accTags, viewConfig: accViewConfig },
    meta: accMeta,
    conflicts,
    changed,
  };
}

/** Reapply only the edits committed while an older snapshot was in flight.
 * Keep the new local revisions, merge remote disjoint groups and tombstones,
 * and retain true conflicts even when a peer's wall clock is ahead. */
export function rebaseSyncResult(
  before: AppState,
  latest: AppState,
  latestMeta: SyncMetadata,
  result: Pick<MergeDevicePayloadsResult, 'state' | 'meta' | 'conflicts'>,
  deviceId: string,
  nowIso: string,
  nextId: IdGenerator,
): MergeDevicePayloadsResult {
  const nowMs = Date.parse(nowIso);
  const floor = { ...latestMeta, hlc: maxHlc(latestMeta.hlc, result.meta.hlc) };
  const local = recordStateDelta(before, latest, floor, deviceId, nowMs, true);
  const rebased = mergeDevicePayloads({
    localState: latest,
    localMeta: local.meta,
    localDeviceId: deviceId,
    peers: [buildDevicePayload(result.state, result.meta, deviceId, deviceId, nowIso, CURRENT_SCHEMA_VERSION)],
    nowIso,
    nowMs,
    nextId,
  });
  for (const prior of result.conflicts) {
    const repeated = rebased.conflicts.some((c) =>
      c.entityKind === prior.entityKind && c.entityId === prior.entityId &&
      c.fieldGroup === prior.fieldGroup && c.loserClock === prior.loserClock,
    );
    if (!repeated) rebased.conflicts.push(prior);
  }
  return rebased;
}

/**
 * Drops tombstones older than `retentionDays` only once every active peer's `syncedAt`
 * has passed the tombstone's wall-clock timestamp, and trims unreferenced retired device keys from `vectorClock`.
 */
export function pruneExpiredTombstones(
  currentMeta: SyncMetadata,
  selfDeviceId: string,
  activePeers: ReadonlyArray<{ deviceId: string; syncedAt: string }>,
  nowMs: number,
  retentionDays = 90,
  verifiedSnapshots?: readonly DevicePayload[],
): { meta: SyncMetadata; prunedCount: number } {
  const cutoffMs = nowMs - retentionDays * MS_PER_DAY;
  let barrierMs = cutoffMs;
  for (const peer of activePeers) {
    const parsed = Date.parse(peer.syncedAt);
    if (!Number.isFinite(parsed)) {
      return { meta: currentMeta, prunedCount: 0 };
    }
    barrierMs = Math.min(barrierMs, parsed - 1);
  }
  // Clock skew can put syncedAt after a deletion that the peer has never
  // received. A full DAV pass supplies the snapshots as additional evidence.
  const liveTasks = new Set<string>();
  const liveTags = new Set<string>();
  const livePages = new Set<string>();
  if (verifiedSnapshots) {
    const verified = new Set(verifiedSnapshots.map((p) => p.deviceId));
    if (!activePeers.every((p) => verified.has(p.deviceId))) return { meta: currentMeta, prunedCount: 0 };
    for (const peer of verifiedSnapshots) {
      for (const task of peer.tasks) if (currentMeta.tombstones.tasks[task.id]) liveTasks.add(task.id);
      for (const tag of peer.tags) if (currentMeta.tombstones.tags[tag.id]) liveTags.add(tag.id);
      for (const page of peer.viewConfig.customPages) if (currentMeta.tombstones.customPages[page.id]) livePages.add(page.id);
    }
  }

  const meta = cloneSyncMeta(currentMeta);
  let prunedCount = 0;

  const pruneRecord = (record: Record<string, HlcString>, stillLive: Set<string>): void => {
    for (const [id, clock] of Object.entries(record)) {
      if (!stillLive.has(id) && hlcWallMs(clock) <= barrierMs) {
        delete record[id];
        prunedCount += 1;
      }
    }
  };

  pruneRecord(meta.tombstones.tasks, liveTasks);
  pruneRecord(meta.tombstones.tags, liveTags);
  pruneRecord(meta.tombstones.customPages, livePages);

  // Collect every author still referenced so vectorClock causal accuracy is preserved.
  const referenced = new Set<string>([sanitizeDeviceId(selfDeviceId)]);
  for (const peer of activePeers) referenced.add(peer.deviceId);
  for (const map of Object.values(meta.taskClocks)) {
    for (const c of Object.values(map)) if (c) referenced.add(hlcAuthor(c));
  }
  for (const map of Object.values(meta.tagClocks)) {
    for (const c of Object.values(map)) if (c) referenced.add(hlcAuthor(c));
  }
  for (const c of Object.values(meta.viewClocks)) {
    if (c) referenced.add(hlcAuthor(c));
  }
  for (const c of Object.values(meta.customPageClocks)) {
    referenced.add(hlcAuthor(c));
  }
  const tombGroups: Array<Record<string, HlcString>> = [
    meta.tombstones.tasks,
    meta.tombstones.tags,
    meta.tombstones.customPages,
  ];
  for (const group of tombGroups) {
    for (const c of Object.values(group)) referenced.add(hlcAuthor(c));
  }
  for (const dev of Object.keys(meta.vectorClock)) {
    if (!referenced.has(dev)) {
      delete meta.vectorClock[dev];
    }
  }

  return { meta, prunedCount };
}

function wouldCreateCycle(tasks: Readonly<Record<string, Task>>, id: string, nextParentId: string | null): boolean {
  let cur = nextParentId;
  const seen = new Set<string>([id]);
  while (cur !== null) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = tasks[cur]?.parentId ?? null;
  }
  return false;
}

/** Applies the losing side stored in a local `ConflictRecord` back onto `state`. */
export function restoreConflictLoser(
  state: AppState,
  record: ConflictRecord,
  nowIso: string,
): { ok: true; state: AppState } | { ok: false; message: string } {
  if (record.entityKind === 'task') {
    const task = state.tasks[record.entityId];
    if (!task) return { ok: false, message: '原待办已被彻底删除，无法恢复。' };
    const group = record.fieldGroup as TaskFieldGroup;
    if (!TASK_FIELD_GROUPS.includes(group)) return { ok: false, message: '未知字段组。' };
    if (group === 'parent') {
      const val = record.loserValue as { parentId: string | null; order: number };
      if (val.parentId !== null && !state.tasks[val.parentId]) {
        return { ok: false, message: '原父项已不存在，无法恢复父子位置。' };
      }
      if (wouldCreateCycle(state.tasks, task.id, val.parentId)) {
        return { ok: false, message: '恢复原父项会形成循环嵌套，已阻止。' };
      }
    }
    // A stored title-only conflict did not record an icon color to restore.
    const updated = group === 'title' && typeof record.loserValue === 'string'
      ? { ...task, title: record.loserValue }
      : writeTaskGroup(task, group, record.loserValue);
    updated.updatedAt = nowIso;
    updated.rev = task.rev + 1;
    return { ok: true, state: { ...state, tasks: { ...state.tasks, [task.id]: updated } } };
  }

  if (record.entityKind === 'tag') {
    const tag = state.tags[record.entityId];
    if (!tag) return { ok: false, message: '原标签已被彻底删除，无法恢复。' };
    const group = record.fieldGroup as TagFieldGroup;
    if (!TAG_FIELD_GROUPS.includes(group)) return { ok: false, message: '未知标签字段。' };
    const updated = writeTagGroup(tag, group, record.loserValue);
    updated.updatedAt = nowIso;
    updated.rev = tag.rev + 1;
    return { ok: true, state: { ...state, tags: { ...state.tags, [tag.id]: updated } } };
  }

  if (record.entityKind === 'view-config') {
    const slot = record.fieldGroup as ViewConfigSlot;
    if (!VIEW_CONFIG_SLOTS.includes(slot)) return { ok: false, message: '未知界面配置项。' };
    const updatedVc = normalizeViewConfig(writeViewSlot(state.viewConfig, slot, record.loserValue));
    return { ok: true, state: { ...state, viewConfig: updatedVc } };
  }

  const page = record.loserValue as CustomPageConfig;
  if (!state.viewConfig.customPages.some((p) => p.id === record.entityId)) {
    return { ok: false, message: '原自定义页面已删除，无法恢复旧冲突版本。' };
  }
  const others = state.viewConfig.customPages.filter((p) => p.id !== record.entityId);
  const updatedVc = normalizeViewConfig({ ...state.viewConfig, customPages: [...others, cloneValue(page)] });
  return { ok: true, state: { ...state, viewConfig: updatedVc } };
}
