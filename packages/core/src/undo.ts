import type { IdGenerator } from './ports';
import type { AppState, Tag, Task, UndoEntry, UndoResult } from './types';

function diffRecord<T>(
  prev: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>,
): { before: Record<string, T | null>; after: Record<string, T | null>; changed: boolean } {
  const before: Record<string, T | null> = {};
  const after: Record<string, T | null> = {};
  let changed = false;

  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    const a = prev[key] ?? null;
    const b = next[key] ?? null;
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
  const viewConfigChanged = prev.viewConfig !== next.viewConfig;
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

function matchesExpected<T extends { rev: number }>(current: T | undefined, expected: T | null): boolean {
  if (expected === null) return current === undefined;
  return current !== undefined && current.rev === expected.rev;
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
  if (entry.afterViewConfig !== undefined && current.viewConfig !== entry.afterViewConfig) {
    return { ok: false, reason: 'CONFLICT' };
  }

  const nextTasks = { ...current.tasks };
  for (const [id, before] of Object.entries(entry.tasksBefore)) {
    const curRev = current.tasks[id]?.rev ?? 0;
    if (before === null) {
      delete nextTasks[id];
    } else {
      nextTasks[id] = {
        ...before,
        updatedAt: now,
        rev: Math.max(curRev, before.rev) + 1,
      };
    }
  }

  const nextTags = { ...current.tags };
  for (const [id, before] of Object.entries(entry.tagsBefore)) {
    const curRev = current.tags[id]?.rev ?? 0;
    if (before === null) {
      delete nextTags[id];
    } else {
      nextTags[id] = {
        ...before,
        updatedAt: now,
        rev: Math.max(curRev, before.rev) + 1,
      };
    }
  }

  return {
    ok: true,
    state: {
      ...current,
      tasks: nextTasks,
      tags: nextTags,
      ...(entry.beforeViewConfig !== undefined ? { viewConfig: entry.beforeViewConfig } : {}),
    },
  };
}
