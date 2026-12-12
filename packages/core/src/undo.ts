import type { IdGenerator } from './ports';
import { deepEqual } from './syncMerge';
import { normalizeTagName } from './tags';
import { isDescendant, isInInboxScope, isTaskClosed } from './tree';
import type { AppState, Tag, Task, UndoEntry, UndoResult } from './types';

function diffRecord<T>(
  prev: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>,
): { before: Record<string, T | null>; after: Record<string, T | null>; changed: boolean } | null {
  const before: Record<string, T | null> = {};
  const after: Record<string, T | null> = {};
  let changed = false;

  if (prev === next) return { before, after, changed };
  // Physical deletion is permanent (including sync tombstones). Never offer
  // an inverse that would re-create a purged ID.
  for (const key in prev) {
    if (!Object.hasOwn(next, key)) return null;
  }
  for (const key in next) {
    const a = Object.hasOwn(prev, key) ? prev[key]! : null;
    const b = next[key]!;
    if (a !== b) {
      changed = true;
      before[key] = a;
      after[key] = b;
    }
  }
  return { before, after, changed };
}

export function createUndoEntry(
  label: string,
  prev: AppState,
  next: AppState,
  nextId: IdGenerator,
): UndoEntry | null {
  const tasksDiff = diffRecord<Task>(prev.tasks, next.tasks);
  const tagsDiff = diffRecord<Tag>(prev.tags, next.tags);
  if (!tasksDiff || !tagsDiff) return null;
  const viewConfigChanged = !deepEqual(prev.viewConfig, next.viewConfig);
  if (!tasksDiff.changed && !tagsDiff.changed && !viewConfigChanged) return null;
  return {
    id: nextId(),
    label,
    tasksBefore: tasksDiff.before,
    tasksAfter: tasksDiff.after,
    tagsBefore: tagsDiff.before,
    tagsAfter: tagsDiff.after,
    ...(viewConfigChanged
      ? {
          beforeViewConfig: prev.viewConfig,
          afterViewConfig: next.viewConfig,
        }
      : {}),
  };
}

// Revisions remain monotonic even across consecutive local undos. The
// non-enumerable origin does not propagate through ordinary edits or storage.
const restoredRevision = Symbol('restoredRevision');
type Revisioned = { rev: number; updatedAt: string; [restoredRevision]?: number };

function matchesExpected<T extends Revisioned>(current: T | undefined, expected: T | null): boolean {
  if (!current || !expected) return false;
  if (current.rev === expected.rev) return deepEqual(current, expected);
  return current[restoredRevision] === expected.rev &&
    deepEqual({ ...current, rev: expected.rev, updatedAt: expected.updatedAt }, expected);
}

function restoreRecords<T extends Revisioned>(
  current: Record<string, T>, before: Record<string, T | null>, now: string,
): Record<string, T> {
  let result = current;
  for (const id in before) {
    if (result === current) result = { ...current };
    const original = before[id];
    if (!original) {
      delete result[id];
      continue;
    }
    const restored = { ...original, updatedAt: now, rev: Math.max(current[id]!.rev, original.rev) + 1 };
    Object.defineProperty(restored, restoredRevision, { value: original[restoredRevision] ?? original.rev });
    result[id] = restored;
  }
  return result;
}

// A later edit can invalidate a parent or tag edge without touching the
// record in the undo entry. Validate the proposed graph, not the old graph.
function hasDependencyConflict(entry: UndoEntry, tasks: AppState['tasks'], tags: AppState['tags']): boolean {
  const changedParents = new Set<string>();
  const removedTags = new Set<string>();
  const restoredNames = new Map<string, string>();
  for (const id in entry.tasksBefore) {
    const task = tasks[id];
    const after = entry.tasksAfter[id]!;
    if (!task) {
      changedParents.add(id);
      continue;
    }
    if (task.deletedAt !== after.deletedAt || task.isList !== after.isList ||
        (task.status === 'inbox') !== (after.status === 'inbox')) changedParents.add(id);
    if (task.parentId !== null && (task.parentId !== after.parentId || task.deletedAt !== after.deletedAt)) {
      const parent = tasks[task.parentId];
      if (!parent) return true;
      if (task.parentId !== after.parentId && isDescendant(tasks, id, task.parentId)) return true;
      if (task.deletedAt === null) {
        if (parent.deletedAt !== null || !parent.isList) return true;
        if (!isTaskClosed(task.status) && !Object.hasOwn(entry.tasksBefore, parent.id) &&
            (task.status === 'inbox') !== isInInboxScope(tasks, parent.id)) return true;
      }
    }
    for (const tagId of task.tagIds) {
      if (tags[tagId]?.deletedAt !== null && !after.tagIds.includes(tagId)) return true;
    }
  }
  for (const id in entry.tagsBefore) {
    const tag = tags[id];
    if (!tag || tag.deletedAt !== null) removedTags.add(id);
    else restoredNames.set(normalizeTagName(tag.name).toLocaleLowerCase(), id);
  }
  if (restoredNames.size) {
    for (const id in tags) {
      const tag = tags[id]!;
      if (tag.deletedAt !== null) continue;
      const owner = restoredNames.get(normalizeTagName(tag.name).toLocaleLowerCase());
      if (owner !== undefined && owner !== id) return true;
    }
  }
  if (!changedParents.size && !removedTags.size) return false;
  for (const id in tasks) {
    const task = tasks[id]!;
    if (task.parentId !== null && changedParents.has(task.parentId)) {
      const parent = tasks[task.parentId];
      if (!parent) return true;
      if (task.deletedAt === null && (parent.deletedAt !== null || !parent.isList)) return true;
      if (task.deletedAt === null && !isTaskClosed(task.status) && !isTaskClosed(parent.status) &&
          parent.status !== task.status) return true;
    }
    if (removedTags.size && task.tagIds.some((tagId) => removedTags.has(tagId))) return true;
  }
  return false;
}

export function applyUndo(current: AppState, entry: UndoEntry, now: string): UndoResult {
  for (const [id, expected] of Object.entries(entry.tasksAfter)) {
    if (!matchesExpected(current.tasks[id], expected)) {
      return { ok: false, reason: 'CONFLICT' };
    }
  }
  for (const [id, expected] of Object.entries(entry.tagsAfter)) {
    if (!matchesExpected(current.tags[id], expected)) {
      return { ok: false, reason: 'CONFLICT' };
    }
  }
  let viewConfig = current.viewConfig;
  if (entry.beforeViewConfig && entry.afterViewConfig) {
    // Triage and deletion update recent targets. Undo must not overwrite
    // independent settings changed afterwards (e.g. theme or navigation).
    viewConfig = { ...current.viewConfig };
    for (const key of Object.keys(entry.afterViewConfig) as Array<keyof AppState['viewConfig']>) {
      const expected = entry.afterViewConfig[key];
      const original = entry.beforeViewConfig[key];
      if (deepEqual(original, expected)) continue;
      if (!deepEqual(current.viewConfig[key], expected)) return { ok: false, reason: 'CONFLICT' };
      Object.assign(viewConfig, { [key]: original });
    }
  }

  const nextTasks = restoreRecords(current.tasks, entry.tasksBefore, now);
  const nextTags = restoreRecords(current.tags, entry.tagsBefore, now);
  if (hasDependencyConflict(entry, nextTasks, nextTags)) return { ok: false, reason: 'CONFLICT' };

  return {
    ok: true,
    state: {
      ...current,
      tasks: nextTasks,
      tags: nextTags,
      viewConfig,
    },
  };
}
