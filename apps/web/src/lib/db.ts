import Dexie, { type EntityTable } from 'dexie';
import { createEmptyPrefs, type AppState, type M1ViewPrefs, type StoragePort, type Tag, type Task } from '@siutracker/core';

export type ThemeScheme = 'auto' | 'light' | 'dark';

export interface LocalUiPrefs {
  expandedIds: string[];
  expandedDoneGroupKeys: string[];
  themeScheme: ThemeScheme;
}

interface MetaRow {
  key: string;
  value: unknown;
}

class SiuTrackerDB extends Dexie {
  tasks!: EntityTable<Task, 'id'>;
  tags!: EntityTable<Tag, 'id'>;
  meta!: EntityTable<MetaRow, 'key'>;

  constructor() {
    super('SiuTrackerDB');
    this.version(1).stores({
      tasks: 'id, parentId, status, deletedAt, isFocused, isPinned',
      tags: 'id, name, deletedAt',
      meta: 'key',
    });
  }
}

export const db = new SiuTrackerDB();

export const dexieStorage: StoragePort = {
  async load(): Promise<AppState | null> {
    const [taskRows, tagRows, prefsRow] = await Promise.all([
      db.tasks.toArray(),
      db.tags.toArray(),
      db.meta.get('prefs'),
    ]);
    if (taskRows.length === 0 && tagRows.length === 0 && !prefsRow) {
      return null;
    }
    const tasks: Record<string, Task> = {};
    for (const row of taskRows) tasks[row.id] = row;
    const tags: Record<string, Tag> = {};
    for (const row of tagRows) tags[row.id] = row;
    const storedPrefs = prefsRow?.value as Partial<M1ViewPrefs> | undefined;
    const base = createEmptyPrefs();
    return {
      tasks,
      tags,
      prefs: {
        ...base,
        ...storedPrefs,
        createDefaults: {
          ...base.createDefaults,
          ...storedPrefs?.createDefaults,
        },
        recentTargets: Array.isArray(storedPrefs?.recentTargets) ? storedPrefs.recentTargets : [],
      },
    };
  },

  async save(state: AppState): Promise<void> {
    const plainTasks = Object.values(state.tasks).map((t) => ({ ...t, tagIds: [...t.tagIds] }));
    const plainTags = Object.values(state.tags).map((t) => ({ ...t }));
    const plainPrefs: M1ViewPrefs = {
      defaultSort: state.prefs.defaultSort,
      showCompleted: state.prefs.showCompleted,
      priorityTint: state.prefs.priorityTint,
      createDefaults: { ...state.prefs.createDefaults },
      recentTargets: state.prefs.recentTargets.map((r) => ({ ...r })),
    };

    await db.transaction('rw', db.tasks, db.tags, db.meta, async () => {
      const existingTaskIds = await db.tasks.toCollection().primaryKeys();
      const removedTaskIds = existingTaskIds.filter((id) => !(id in state.tasks));
      if (removedTaskIds.length > 0) await db.tasks.bulkDelete(removedTaskIds);
      if (plainTasks.length > 0) await db.tasks.bulkPut(plainTasks);

      const existingTagIds = await db.tags.toCollection().primaryKeys();
      const removedTagIds = existingTagIds.filter((id) => !(id in state.tags));
      if (removedTagIds.length > 0) await db.tags.bulkDelete(removedTagIds);
      if (plainTags.length > 0) await db.tags.bulkPut(plainTags);

      await db.meta.put({ key: 'prefs', value: plainPrefs });
    });
  },
};

const DEFAULT_UI_PREFS: LocalUiPrefs = {
  expandedIds: [],
  expandedDoneGroupKeys: [],
  themeScheme: 'auto',
};

export async function loadLocalUiPrefs(): Promise<LocalUiPrefs> {
  const row = await db.meta.get('ui');
  if (!row || typeof row.value !== 'object' || row.value === null) return DEFAULT_UI_PREFS;
  const val = row.value as Partial<LocalUiPrefs>;
  return {
    expandedIds: Array.isArray(val.expandedIds) ? val.expandedIds : [],
    expandedDoneGroupKeys: Array.isArray(val.expandedDoneGroupKeys) ? val.expandedDoneGroupKeys : [],
    themeScheme: val.themeScheme === 'light' || val.themeScheme === 'dark' ? val.themeScheme : 'auto',
  };
}

export async function saveLocalUiPrefs(prefs: LocalUiPrefs): Promise<void> {
  await db.meta.put({
    key: 'ui',
    value: {
      expandedIds: [...prefs.expandedIds],
      expandedDoneGroupKeys: [...prefs.expandedDoneGroupKeys],
      themeScheme: prefs.themeScheme,
    },
  });
}
