import type { IdGenerator } from './ports';
import type { AppState, Tag } from './types';

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/^(?:#\s*)+/, '');
}

export function findTagByName(tags: Readonly<Record<string, Tag>>, rawName: string): Tag | null {
  const needle = normalizeTagName(rawName).toLocaleLowerCase();
  if (!needle) return null;
  for (const tag of Object.values(tags)) {
    if (tag.deletedAt === null && normalizeTagName(tag.name).toLocaleLowerCase() === needle) {
      return tag;
    }
  }
  return null;
}

export function createTag(
  state: AppState,
  rawName: string,
  color: string | null,
  now: string,
  nextId: IdGenerator,
): { state: AppState; tag: Tag | null } {
  const name = normalizeTagName(rawName);
  if (!name) return { state, tag: null };

  const existing = findTagByName(state.tags, name);
  if (existing) return { state, tag: existing };

  const id = nextId();
  if (!id.trim() || id in state.tags) return { state, tag: null };
  let maxOrder = 0;
  for (const t of Object.values(state.tags)) {
    if (t.deletedAt === null && t.order > maxOrder) maxOrder = t.order;
  }

  const tag: Tag = {
    id,
    name,
    color,
    order: maxOrder + 1000,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    rev: 1,
  };

  return {
    state: {
      ...state,
      tags: { ...state.tags, [tag.id]: tag },
    },
    tag,
  };
}

export function renameTag(state: AppState, tagId: string, rawName: string, now: string): AppState {
  const tag = state.tags[tagId];
  const name = normalizeTagName(rawName);
  if (!tag || tag.deletedAt !== null || !name || name === tag.name) return state;

  const conflict = findTagByName(state.tags, name);
  if (conflict && conflict.id !== tagId) return state;

  return {
    ...state,
    tags: {
      ...state.tags,
      [tagId]: {
        ...tag,
        name,
        updatedAt: now,
        rev: tag.rev + 1,
      },
    },
  };
}

export function deleteTag(state: AppState, tagId: string, now: string): AppState {
  const tag = state.tags[tagId];
  if (!tag || tag.deletedAt !== null) return state;

  let nextTasks = state.tasks;
  for (const task of Object.values(state.tasks)) {
    if (task.tagIds.includes(tagId)) {
      if (nextTasks === state.tasks) nextTasks = { ...state.tasks };
      nextTasks[task.id] = {
        ...task,
        tagIds: task.tagIds.filter((id) => id !== tagId),
        updatedAt: now,
        rev: task.rev + 1,
      };
    }
  }

  const nextRecent = state.viewConfig.recentTargets.filter((r) => !(r.kind === 'tag' && r.id === tagId));

  return {
    tasks: nextTasks,
    tags: {
      ...state.tags,
      [tagId]: {
        ...tag,
        deletedAt: now,
        updatedAt: now,
        rev: tag.rev + 1,
      },
    },
    viewConfig: nextRecent.length === state.viewConfig.recentTargets.length
      ? state.viewConfig
      : { ...state.viewConfig, recentTargets: nextRecent },
  };
}

export function listActiveTags(tags: Readonly<Record<string, Tag>>): Tag[] {
  return Object.values(tags)
    .filter((t) => t.deletedAt === null)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
