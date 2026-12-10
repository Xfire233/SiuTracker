import Dexie, { type EntityTable } from 'dexie';
import {
  normalizeViewConfig,
  type AppState,
  type StoragePort,
  type Tag,
  type Task,
  type ThemePreference,
  type ViewConfig,
} from '@siutracker/core';

export interface LocalUiPrefs {
  expandedIds: string[];
  expandedDoneGroupKeys: string[];
  /** Device-local theme override; null follows synced viewConfig.theme. */
  localThemeOverride: ThemePreference | null;
  notificationsEnabled: boolean;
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

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const dexieStorage: StoragePort = {
  async load(): Promise<AppState | null> {
    const [taskRows, tagRows, configRow, legacyPrefsRow] = await Promise.all([
      db.tasks.toArray(),
      db.tags.toArray(),
      db.meta.get('viewConfig'),
      db.meta.get('prefs'),
    ]);
    if (taskRows.length === 0 && tagRows.length === 0 && !configRow && !legacyPrefsRow) {
      return null;
    }
    const tasks: Record<string, Task> = {};
    for (const row of taskRows) {
      tasks[row.id] = {
        ...row,
        recurrence: row.recurrence ?? null,
      };
    }
    const tags: Record<string, Tag> = {};
    for (const row of tagRows) tags[row.id] = row;
    const rawConfig = configRow?.value ?? legacyPrefsRow?.value;
    return {
      tasks,
      tags,
      viewConfig: normalizeViewConfig(rawConfig),
    };
  },

  async save(state: AppState): Promise<void> {
    const plainTasks = Object.values(state.tasks).map((t) => clonePlain(t));
    const plainTags = Object.values(state.tags).map((t) => clonePlain(t));
    const plainConfig: ViewConfig = clonePlain(state.viewConfig);

    await db.transaction('rw', db.tasks, db.tags, db.meta, async () => {
      const existingTaskIds = await db.tasks.toCollection().primaryKeys();
      const removedTaskIds = existingTaskIds.filter((id) => !(id in state.tasks));
      if (removedTaskIds.length > 0) await db.tasks.bulkDelete(removedTaskIds);
      if (plainTasks.length > 0) await db.tasks.bulkPut(plainTasks);

      const existingTagIds = await db.tags.toCollection().primaryKeys();
      const removedTagIds = existingTagIds.filter((id) => !(id in state.tags));
      if (removedTagIds.length > 0) await db.tags.bulkDelete(removedTagIds);
      if (plainTags.length > 0) await db.tags.bulkPut(plainTags);

      await db.meta.put({ key: 'viewConfig', value: plainConfig });
    });
  },
};

const DEFAULT_UI_PREFS: LocalUiPrefs = {
  expandedIds: [],
  expandedDoneGroupKeys: [],
  localThemeOverride: null,
  notificationsEnabled: false,
};

export async function loadLocalUiPrefs(): Promise<LocalUiPrefs> {
  const row = await db.meta.get('ui');
  if (!row || typeof row.value !== 'object' || row.value === null) return DEFAULT_UI_PREFS;
  const val = row.value as Partial<LocalUiPrefs & { themeScheme?: string }>;
  const legacyTheme: ThemePreference | null =
    val.themeScheme === 'light' || val.themeScheme === 'dark'
      ? val.themeScheme
      : val.themeScheme === 'auto'
        ? 'system'
        : null;
  const localThemeOverride: ThemePreference | null =
    val.localThemeOverride === 'light' ||
    val.localThemeOverride === 'dark' ||
    val.localThemeOverride === 'system'
      ? val.localThemeOverride
      : legacyTheme;
  return {
    expandedIds: Array.isArray(val.expandedIds) ? val.expandedIds : [],
    expandedDoneGroupKeys: Array.isArray(val.expandedDoneGroupKeys) ? val.expandedDoneGroupKeys : [],
    localThemeOverride,
    notificationsEnabled: Boolean(val.notificationsEnabled),
  };
}

export async function saveLocalUiPrefs(prefs: LocalUiPrefs): Promise<void> {
  await db.meta.put({
    key: 'ui',
    value: {
      expandedIds: [...prefs.expandedIds],
      expandedDoneGroupKeys: [...prefs.expandedDoneGroupKeys],
      localThemeOverride: prefs.localThemeOverride,
      notificationsEnabled: prefs.notificationsEnabled,
    },
  });
}
