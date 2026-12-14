import Dexie, { type EntityTable } from 'dexie';
import {
  createEmptySyncMeta,
  isPlainObject,
  normalizeViewConfig,
  sanitizeFilter,
  type AppState,
  type ConflictRecord,
  type PeerCacheEntry,
  type SortField,
  type StoragePort,
  type SyncMetadata,
  type Tag,
  type Task,
  type TaskFilterSpec,
  type ThemePreference,
} from '@siutracker/core';

export interface PlainListPrefs {
  enabled: boolean;
  sort: SortField;
  showCompleted: boolean;
  filter: TaskFilterSpec;
}

export interface LocalUiPrefs {
  expandedIds: string[];
  expandedDoneGroupKeys: string[];
  plainLists: Record<string, PlainListPrefs>;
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

// Core snapshots are immutable. Diff against the last *committed* snapshot, never
// the last attempted save: a failed transaction must not lose its dirty rows.
let committed: AppState | null = null;
let committedSync: SyncLocalStore | undefined;
let revision = 0;

export class StaleSnapshotError extends Error {}

function rowChanges<T>(before: Record<string, T> | undefined, after: Record<string, T>) {
  const puts: T[] = [];
  const deletes: string[] = [];
  if (before !== after) {
    for (const id in after) {
      if (after[id] !== before?.[id]) puts.push(clonePlain(after[id]!));
    }
    if (before) {
      for (const id in before) if (!Object.hasOwn(after, id)) deletes.push(id);
    }
  }
  return { puts, deletes };
}

export const dexieStorage = {
  async load(): Promise<AppState | null> {
    const [taskRows, tagRows, configRow, legacyPrefsRow, stamp] = await db.transaction(
      'r', db.tasks, db.tags, db.meta, () => Promise.all([
        db.tasks.toArray(), db.tags.toArray(), db.meta.get('viewConfig'),
        db.meta.get('prefs'), db.meta.get('snapshotRevision'),
      ]),
    );
    revision = Number(stamp?.value ?? 0);
    committed = null;
    committedSync = undefined;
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
    committed = {
      tasks,
      tags,
      viewConfig: normalizeViewConfig(rawConfig),
    };
    return committed;
  },

  async save(state: AppState, sync?: SyncLocalStore, actionIds?: string[]): Promise<void> {
    const tasks = rowChanges(committed?.tasks, state.tasks);
    const tags = rowChanges(committed?.tags, state.tags);
    const expected = revision;
    await db.transaction('rw', db.tasks, db.tags, db.meta, async () => {
      const stored = await db.meta.get('snapshotRevision');
      if (Number(stored?.value ?? 0) !== expected) throw new StaleSnapshotError();
      if (tasks.deletes.length) await db.tasks.bulkDelete(tasks.deletes);
      if (tasks.puts.length) await db.tasks.bulkPut(tasks.puts);
      if (tags.deletes.length) await db.tags.bulkDelete(tags.deletes);
      if (tags.puts.length) await db.tags.bulkPut(tags.puts);
      if (committed?.viewConfig !== state.viewConfig) {
        await db.meta.put({ key: 'viewConfig', value: clonePlain(state.viewConfig) });
      }
      if (sync) {
        await db.meta.put({ key: 'syncMeta', value: clonePlain(sync.meta ?? createEmptySyncMeta()) });
        if (sync.peerCache !== committedSync?.peerCache) {
          await db.meta.put({ key: 'syncPeerCache', value: clonePlain(sync.peerCache) });
        }
        if (sync.conflicts !== committedSync?.conflicts) {
          await db.meta.put({ key: 'syncConflicts', value: clonePlain(sync.conflicts) });
        }
      }
      if (actionIds) await db.meta.put({ key: 'reminderActionIds', value: actionIds });
      await db.meta.put({ key: 'snapshotRevision', value: expected + 1 });
    });
    committed = state;
    committedSync = sync;
    revision = expected + 1;
  },
} satisfies StoragePort;

const DEFAULT_UI_PREFS: LocalUiPrefs = {
  expandedIds: [],
  expandedDoneGroupKeys: [],
  plainLists: {},
  localThemeOverride: null,
  notificationsEnabled: false,
};

function readPlainLists(raw: unknown): Record<string, PlainListPrefs> {
  const lists: Record<string, PlainListPrefs> = Object.create(null);
  if (!isPlainObject(raw)) return lists;
  for (const [key, value] of Object.entries(raw)) {
    if (!isPlainObject(value)) continue;
    const { tagIds, tagMatch, priorities, dueState } = sanitizeFilter(value.filter);
    lists[key] = {
      enabled: value.enabled === true,
      sort: value.sort === 'priority' || value.sort === 'due' ? value.sort : 'manual',
      showCompleted: value.showCompleted === true,
      filter: { tagIds, tagMatch, priorities, dueState },
    };
  }
  return lists;
}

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
    plainLists: readPlainLists(val.plainLists),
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
      plainLists: prefs.plainLists,
      localThemeOverride: prefs.localThemeOverride,
      notificationsEnabled: prefs.notificationsEnabled,
    },
  });
}

export interface SyncLocalStore {
  meta: SyncMetadata | null;
  peerCache: Record<string, PeerCacheEntry>;
  conflicts: ConflictRecord[];
}

export async function loadSyncLocalStore(): Promise<SyncLocalStore> {
  const [metaRow, peerRow, conflictRow, stamp] = await db.transaction('r', db.meta, () => Promise.all([
    db.meta.get('syncMeta'), db.meta.get('syncPeerCache'), db.meta.get('syncConflicts'),
    db.meta.get('snapshotRevision'),
  ]));
  if (Number(stamp?.value ?? 0) !== revision) throw new StaleSnapshotError();
  return {
    meta:
      metaRow && typeof metaRow.value === 'object' && metaRow.value !== null
        ? (metaRow.value as SyncMetadata)
        : createEmptySyncMeta(),
    peerCache:
      peerRow && typeof peerRow.value === 'object' && peerRow.value !== null
        ? (peerRow.value as Record<string, PeerCacheEntry>)
        : {},
    conflicts: Array.isArray(conflictRow?.value) ? (conflictRow.value as ConflictRecord[]) : [],
  };
}

export async function loadReminderActionIds(): Promise<string[]> {
  const row = await db.meta.get('reminderActionIds');
  return Array.isArray(row?.value) ? row.value : [];
}
