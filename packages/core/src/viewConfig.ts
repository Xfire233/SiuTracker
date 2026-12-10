import type {
  AppState,
  BoardDimension,
  BuiltinViewId,
  CreateDefaults,
  CustomPageConfig,
  ListDensity,
  MenuGroup,
  NavActionId,
  NavEntryRef,
  NavSurface,
  PageSectionConfig,
  ResolvedTarget,
  RowDisplayConfig,
  RowFieldKey,
  SectionPresentation,
  SectionSource,
  SortField,
  TaskFilterSpec,
  ThemePreference,
  ViewConfig,
} from './types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const DEFAULT_ROW_FIELD_ORDER: readonly RowFieldKey[] = [
  'pin',
  'progress',
  'priority',
  'scheduled',
  'due',
  'recurrence',
  'tags',
  'note',
];

export const BUILTIN_VIEW_META: Record<BuiltinViewId, { label: string; icon: string }> = {
  tasks: { label: '待办', icon: 'checklist' },
  inbox: { label: '收集箱', icon: 'inbox' },
  tags: { label: '标签', icon: 'label' },
  board: { label: '看板', icon: 'viewKanban' },
  calendar: { label: '日历', icon: 'calendarMonth' },
  search: { label: '搜索', icon: 'search' },
  trash: { label: '回收站', icon: 'delete' },
  settings: { label: '设置', icon: 'settings' },
};

const VALID_FIELD: Record<RowFieldKey, true> = {
  pin: true,
  progress: true,
  priority: true,
  scheduled: true,
  due: true,
  recurrence: true,
  tags: true,
  note: true,
};

const VALID_DENSITY: Record<ListDensity, true> = {
  compact: true,
  standard: true,
  comfortable: true,
};

const VALID_THEME: Record<ThemePreference, true> = {
  system: true,
  light: true,
  dark: true,
};

const VALID_SORT: Record<SortField, true> = {
  manual: true,
  priority: true,
  due: true,
};

const VALID_VIEW: Record<BuiltinViewId, true> = {
  tasks: true,
  inbox: true,
  tags: true,
  board: true,
  calendar: true,
  search: true,
  trash: true,
  settings: true,
};

const VALID_ACTION: Record<NavActionId, true> = {
  'quick-add': true,
};

const VALID_PRESENTATION: Record<SectionPresentation, true> = {
  list: true,
  board: true,
  agenda: true,
};

const VALID_BOARD_DIM: Record<BoardDimension, true> = {
  priority: true,
  tag: true,
  'due-bucket': true,
  parent: true,
};

const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export const PERSISTENT_MENU_ENTRY: NavEntryRef = {
  id: 'nav-menu',
  kind: 'persistent-menu',
  label: '更多',
};

export function createDefaultRowDisplay(): RowDisplayConfig {
  return {
    fieldOrder: [...DEFAULT_ROW_FIELD_ORDER],
    visibleFields: {
      pin: true,
      progress: true,
      priority: true,
      scheduled: false,
      due: true,
      recurrence: true,
      tags: true,
      note: true,
    },
    showBreadcrumb: true,
    showQuickActions: true,
    density: 'standard',
    priorityTint: false,
  };
}

export function createDefaultCreateDefaults(): CreateDefaults {
  return {
    defaultDestination: 'inbox',
    defaultDateReminderTime: null,
    quickDateDays: [0, 1, 2, 7],
    quickDurationsMin: [30, 60],
  };
}

export function createDefaultNav(): NavEntryRef[] {
  return [
    { id: 'nav-tasks', kind: 'builtin-view', view: 'tasks' },
    { id: 'nav-inbox', kind: 'builtin-view', view: 'inbox' },
    { id: 'nav-tags', kind: 'builtin-view', view: 'tags' },
    { ...PERSISTENT_MENU_ENTRY },
  ];
}

export function createDefaultMenu(): MenuGroup[] {
  return [
    {
      id: 'group-views',
      title: '视图',
      items: [
        { id: 'menu-board', kind: 'builtin-view', view: 'board' },
        { id: 'menu-calendar', kind: 'builtin-view', view: 'calendar' },
        { id: 'menu-search', kind: 'builtin-view', view: 'search' },
      ],
    },
    {
      id: 'group-manage',
      title: '管理',
      items: [
        { id: 'menu-trash', kind: 'builtin-view', view: 'trash' },
        { id: 'menu-settings', kind: 'builtin-view', view: 'settings' },
      ],
    },
  ];
}

export function createDefaultViewConfig(): ViewConfig {
  return {
    rowDisplay: createDefaultRowDisplay(),
    theme: 'system',
    defaultSort: 'manual',
    defaultHomeTarget: { id: 'home-tasks', kind: 'builtin-view', view: 'tasks' },
    showCompleted: true,
    createDefaults: createDefaultCreateDefaults(),
    recentTargets: [],
    nav: {
      desktop: createDefaultNav(),
      mobile: createDefaultNav(),
    },
    menu: createDefaultMenu(),
    customPages: [],
  };
}

/** Guarantees strictly one undeletable persistent-menu slot in any navigation list. */
export function ensurePersistentMenu(items: readonly NavEntryRef[]): NavEntryRef[] {
  const result: NavEntryRef[] = [];
  let seenMenu = false;
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.kind === 'persistent-menu') {
      if (seenMenu) continue;
      seenMenu = true;
      result.push({ ...item, id: item.id || PERSISTENT_MENU_ENTRY.id });
      seenIds.add(item.id || PERSISTENT_MENU_ENTRY.id);
      continue;
    }
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    result.push({ ...item });
  }
  if (!seenMenu) {
    result.push({ ...PERSISTENT_MENU_ENTRY });
  }
  return result;
}

function sanitizeNavEntry(raw: unknown): NavEntryRef | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.kind !== 'string') {
    return null;
  }
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined;
  switch (raw.kind) {
    case 'builtin-view':
      return VALID_VIEW[raw.view as BuiltinViewId]
        ? { id: raw.id, kind: 'builtin-view', view: raw.view as BuiltinViewId, ...(label ? { label } : {}) }
        : null;
    case 'action':
      return VALID_ACTION[raw.action as NavActionId]
        ? { id: raw.id, kind: 'action', action: raw.action as NavActionId, ...(label ? { label } : {}) }
        : null;
    case 'custom-page':
      return typeof raw.pageId === 'string' && raw.pageId
        ? { id: raw.id, kind: 'custom-page', pageId: raw.pageId, ...(label ? { label } : {}) }
        : null;
    case 'tag':
      return typeof raw.tagId === 'string' && raw.tagId
        ? { id: raw.id, kind: 'tag', tagId: raw.tagId, ...(label ? { label } : {}) }
        : null;
    case 'task':
      return typeof raw.taskId === 'string' && raw.taskId
        ? { id: raw.id, kind: 'task', taskId: raw.taskId, ...(label ? { label } : {}) }
        : null;
    case 'persistent-menu':
      return { id: raw.id, kind: 'persistent-menu', ...(label ? { label } : {}) };
    default:
      return null;
  }
}

function sanitizeSectionSource(raw: unknown): SectionSource {
  if (!isPlainObject(raw) || typeof raw.kind !== 'string') return { kind: 'all-active' };
  if (raw.kind === 'focus') return { kind: 'focus' };
  if (raw.kind === 'inbox') return { kind: 'inbox' };
  if (raw.kind === 'tag' && typeof raw.tagId === 'string') return { kind: 'tag', tagId: raw.tagId };
  if (raw.kind === 'parent' && typeof raw.parentId === 'string') return { kind: 'parent', parentId: raw.parentId };
  return { kind: 'all-active' };
}

function sanitizeSection(raw: unknown): PageSectionConfig | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '区块';
  const presentation = VALID_PRESENTATION[raw.presentation as SectionPresentation]
    ? (raw.presentation as SectionPresentation)
    : 'list';
  const sort = VALID_SORT[raw.sort as SortField] ? (raw.sort as SortField) : 'manual';
  const boardDimension = VALID_BOARD_DIM[raw.boardDimension as BoardDimension]
    ? (raw.boardDimension as BoardDimension)
    : undefined;
  const filter: TaskFilterSpec = isPlainObject(raw.filter) ? (raw.filter as TaskFilterSpec) : {};
  let rowDisplayOverride: PageSectionConfig['rowDisplayOverride'];
  if (isPlainObject(raw.rowDisplayOverride)) {
    const ov = raw.rowDisplayOverride;
    const vf: Partial<Record<RowFieldKey, boolean>> = {};
    if (isPlainObject(ov.visibleFields)) {
      for (const k of DEFAULT_ROW_FIELD_ORDER) {
        if (typeof ov.visibleFields[k] === 'boolean') vf[k] = ov.visibleFields[k];
      }
    }
    rowDisplayOverride = {
      ...(VALID_DENSITY[ov.density as ListDensity] ? { density: ov.density as ListDensity } : {}),
      ...(typeof ov.showBreadcrumb === 'boolean' ? { showBreadcrumb: ov.showBreadcrumb } : {}),
      ...(Object.keys(vf).length > 0 ? { visibleFields: vf } : {}),
    };
  }
  return {
    id: raw.id,
    title,
    source: sanitizeSectionSource(raw.source),
    filter,
    presentation,
    ...(boardDimension ? { boardDimension } : {}),
    ...(typeof raw.boardParentId === 'string' || raw.boardParentId === null
      ? { boardParentId: raw.boardParentId }
      : {}),
    sort,
    ...(rowDisplayOverride ? { rowDisplayOverride } : {}),
  };
}

/** Normalizes both v1 M1ViewPrefs and v2 ViewConfig records safely. */
export function normalizeViewConfig(raw: unknown): ViewConfig {
  const defaults = createDefaultViewConfig();
  if (!isPlainObject(raw)) return defaults;

  const rd = createDefaultRowDisplay();
  if (isPlainObject(raw.rowDisplay)) {
    if (Array.isArray(raw.rowDisplay.fieldOrder)) {
      const seen = new Set<RowFieldKey>();
      const ordered: RowFieldKey[] = [];
      for (const item of raw.rowDisplay.fieldOrder) {
        if (VALID_FIELD[item as RowFieldKey] && !seen.has(item as RowFieldKey)) {
          seen.add(item as RowFieldKey);
          ordered.push(item as RowFieldKey);
        }
      }
      for (const fallback of DEFAULT_ROW_FIELD_ORDER) {
        if (!seen.has(fallback)) ordered.push(fallback);
      }
      rd.fieldOrder = ordered;
    }
    if (isPlainObject(raw.rowDisplay.visibleFields)) {
      for (const key of DEFAULT_ROW_FIELD_ORDER) {
        if (typeof raw.rowDisplay.visibleFields[key] === 'boolean') {
          rd.visibleFields[key] = raw.rowDisplay.visibleFields[key];
        }
      }
    }
    if (typeof raw.rowDisplay.showBreadcrumb === 'boolean') rd.showBreadcrumb = raw.rowDisplay.showBreadcrumb;
    if (typeof raw.rowDisplay.showQuickActions === 'boolean') rd.showQuickActions = raw.rowDisplay.showQuickActions;
    if (VALID_DENSITY[raw.rowDisplay.density as ListDensity]) rd.density = raw.rowDisplay.density as ListDensity;
    if (typeof raw.rowDisplay.priorityTint === 'boolean') rd.priorityTint = raw.rowDisplay.priorityTint;
  } else if (typeof raw.priorityTint === 'boolean') {
    // Migrate v1 top-level priorityTint into rowDisplay.
    rd.priorityTint = raw.priorityTint;
  }

  const cd = createDefaultCreateDefaults();
  if (isPlainObject(raw.createDefaults)) {
    if (raw.createDefaults.defaultDestination === 'inbox' || raw.createDefaults.defaultDestination === 'active') {
      cd.defaultDestination = raw.createDefaults.defaultDestination;
    }
    if (
      typeof raw.createDefaults.defaultDateReminderTime === 'string' &&
      HHMM_RE.test(raw.createDefaults.defaultDateReminderTime)
    ) {
      cd.defaultDateReminderTime = raw.createDefaults.defaultDateReminderTime;
    }
    if (Array.isArray(raw.createDefaults.quickDateDays)) {
      const nums = [
        ...new Set(
          raw.createDefaults.quickDateDays.filter(
            (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 365,
          ),
        ),
      ].slice(0, 6);
      if (nums.length > 0) cd.quickDateDays = nums;
    }
    if (Array.isArray(raw.createDefaults.quickDurationsMin)) {
      const mins = [
        ...new Set(
          raw.createDefaults.quickDurationsMin.filter(
            (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 5 && n <= 720,
          ),
        ),
      ].slice(0, 6);
      if (mins.length > 0) cd.quickDurationsMin = mins;
    }
  }

  const desktopNav =
    isPlainObject(raw.nav) && Array.isArray(raw.nav.desktop)
      ? ensurePersistentMenu(raw.nav.desktop.map(sanitizeNavEntry).filter((x): x is NavEntryRef => x !== null))
      : defaults.nav.desktop;

  const mobileNav =
    isPlainObject(raw.nav) && Array.isArray(raw.nav.mobile)
      ? ensurePersistentMenu(raw.nav.mobile.map(sanitizeNavEntry).filter((x): x is NavEntryRef => x !== null))
      : defaults.nav.mobile;

  const menu: MenuGroup[] = Array.isArray(raw.menu)
    ? raw.menu
        .filter((g): g is Record<string, unknown> => isPlainObject(g) && typeof g.id === 'string' && Boolean(g.id))
        .map((g) => ({
          id: g.id as string,
          title: typeof g.title === 'string' && g.title.trim() ? g.title.trim() : '分组',
          items: Array.isArray(g.items)
            ? g.items
                .map(sanitizeNavEntry)
                .filter((x): x is NavEntryRef => x !== null && x.kind !== 'persistent-menu')
            : [],
        }))
    : defaults.menu;

  const customPages: CustomPageConfig[] = Array.isArray(raw.customPages)
    ? raw.customPages
        .filter((p): p is Record<string, unknown> => isPlainObject(p) && typeof p.id === 'string' && Boolean(p.id))
        .map((p) => ({
          id: p.id as string,
          title: typeof p.title === 'string' && p.title.trim() ? p.title.trim() : '自定义页面',
          icon: typeof p.icon === 'string' && p.icon.trim() ? p.icon.trim() : 'dashboard',
          sections: Array.isArray(p.sections)
            ? p.sections.map(sanitizeSection).filter((x): x is PageSectionConfig => x !== null)
            : [],
        }))
    : [];

  const homeParsed = sanitizeNavEntry(raw.defaultHomeTarget);
  const defaultHomeTarget =
    homeParsed && homeParsed.kind !== 'persistent-menu' && homeParsed.kind !== 'action'
      ? homeParsed
      : defaults.defaultHomeTarget;

  const recentTargets = Array.isArray(raw.recentTargets)
    ? raw.recentTargets
        .filter(
          (r): r is { kind: 'parent' | 'tag'; id: string } =>
            isPlainObject(r) && (r.kind === 'parent' || r.kind === 'tag') && typeof r.id === 'string',
        )
        .slice(0, 5)
    : [];

  return {
    rowDisplay: rd,
    theme: VALID_THEME[raw.theme as ThemePreference] ? (raw.theme as ThemePreference) : defaults.theme,
    defaultSort: VALID_SORT[raw.defaultSort as SortField] ? (raw.defaultSort as SortField) : defaults.defaultSort,
    defaultHomeTarget,
    showCompleted: typeof raw.showCompleted === 'boolean' ? raw.showCompleted : defaults.showCompleted,
    createDefaults: cd,
    recentTargets,
    nav: {
      desktop: desktopNav,
      mobile: mobileNav,
    },
    menu,
    customPages,
  };
}

export function resolveNavEntryTarget(entry: NavEntryRef, state: AppState): ResolvedTarget {
  switch (entry.kind) {
    case 'builtin-view': {
      const meta = BUILTIN_VIEW_META[entry.view];
      return { status: 'ok', label: entry.label ?? meta.label, icon: meta.icon };
    }
    case 'action':
      return { status: 'ok', label: entry.label ?? '新建', icon: 'add' };
    case 'persistent-menu':
      return { status: 'ok', label: entry.label ?? '更多', icon: 'menu' };
    case 'custom-page': {
      const page = state.viewConfig.customPages.find((p) => p.id === entry.pageId);
      if (!page) {
        return { status: 'deleted', label: entry.label ?? '已删除页面', fallbackKind: 'custom-page' };
      }
      return { status: 'ok', label: entry.label ?? page.title, icon: page.icon || 'dashboard' };
    }
    case 'tag': {
      const tag = state.tags[entry.tagId];
      if (!tag || tag.deletedAt !== null) {
        return { status: 'deleted', label: entry.label ?? '目标已删除', fallbackKind: 'tag' };
      }
      return { status: 'ok', label: entry.label ?? tag.name, icon: 'label' };
    }
    case 'task': {
      const task = state.tasks[entry.taskId];
      if (!task || task.deletedAt !== null) {
        return { status: 'deleted', label: entry.label ?? '目标已删除', fallbackKind: 'task' };
      }
      const hasChildren = Object.values(state.tasks).some(
        (t) => t.deletedAt === null && t.parentId === task.id,
      );
      return {
        status: 'ok',
        label: entry.label ?? task.title,
        icon: hasChildren ? 'layers' : 'notes',
        isLeafTask: !hasChildren,
      };
    }
  }
}

export function resolveSectionSource(source: SectionSource, state: AppState): ResolvedTarget {
  if (source.kind === 'all-active') return { status: 'ok', label: '全部活跃待办', icon: 'checklist' };
  if (source.kind === 'focus') return { status: 'ok', label: '今日焦点', icon: 'wbSunny' };
  if (source.kind === 'inbox') return { status: 'ok', label: '收集箱', icon: 'inbox' };
  if (source.kind === 'tag') {
    const tag = state.tags[source.tagId];
    if (!tag || tag.deletedAt !== null) {
      return { status: 'deleted', label: '绑定标签已删除', fallbackKind: 'tag' };
    }
    return { status: 'ok', label: `#${tag.name}`, icon: 'label' };
  }
  const parent = state.tasks[source.parentId];
  if (!parent || parent.deletedAt !== null) {
    return { status: 'deleted', label: '绑定待办已删除', fallbackKind: 'task' };
  }
  return { status: 'ok', label: parent.title, icon: 'layers' };
}

function sameEntryTarget(a: NavEntryRef, b: NavEntryRef): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'builtin-view' && b.kind === 'builtin-view') return a.view === b.view;
  if (a.kind === 'action' && b.kind === 'action') return a.action === b.action;
  if (a.kind === 'custom-page' && b.kind === 'custom-page') return a.pageId === b.pageId;
  if (a.kind === 'tag' && b.kind === 'tag') return a.tagId === b.tagId;
  if (a.kind === 'task' && b.kind === 'task') return a.taskId === b.taskId;
  return true;
}

export function addNavEntry(config: ViewConfig, surface: NavSurface, entry: NavEntryRef): ViewConfig {
  const list = config.nav[surface];
  if (entry.kind === 'persistent-menu' || list.some((x) => sameEntryTarget(x, entry))) {
    return config;
  }
  const menuIdx = list.findIndex((x) => x.kind === 'persistent-menu');
  const next = [...list];
  if (menuIdx >= 0) next.splice(menuIdx, 0, entry);
  else next.push(entry);
  return {
    ...config,
    nav: {
      ...config.nav,
      [surface]: ensurePersistentMenu(next),
    },
  };
}

export function removeNavEntry(config: ViewConfig, surface: NavSurface, entryId: string): ViewConfig {
  const filtered = config.nav[surface].filter((x) => x.kind === 'persistent-menu' || x.id !== entryId);
  return {
    ...config,
    nav: {
      ...config.nav,
      [surface]: ensurePersistentMenu(filtered),
    },
  };
}

export function clearNavEntries(config: ViewConfig, surface: NavSurface): ViewConfig {
  return {
    ...config,
    nav: {
      ...config.nav,
      [surface]: ensurePersistentMenu([]),
    },
  };
}

export function moveNavEntry(
  config: ViewConfig,
  surface: NavSurface,
  entryId: string,
  direction: -1 | 1,
): ViewConfig {
  const list = [...config.nav[surface]];
  const idx = list.findIndex((x) => x.id === entryId);
  const target = idx + direction;
  if (idx === -1 || target < 0 || target >= list.length) return config;
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item!);
  return {
    ...config,
    nav: {
      ...config.nav,
      [surface]: ensurePersistentMenu(list),
    },
  };
}

export function addMenuItem(config: ViewConfig, groupId: string, entry: NavEntryRef): ViewConfig {
  if (entry.kind === 'persistent-menu') return config;
  const exists = config.menu.some((g) => g.items.some((x) => sameEntryTarget(x, entry)));
  if (exists) return config;
  const groups = config.menu.length > 0 ? config.menu : createDefaultMenu();
  const hasGroup = groups.some((g) => g.id === groupId);
  const targetGroupId = hasGroup ? groupId : groups[0]!.id;
  return {
    ...config,
    menu: groups.map((g) => (g.id === targetGroupId ? { ...g, items: [...g.items, entry] } : g)),
  };
}

export function removeMenuItem(config: ViewConfig, groupId: string, entryId: string): ViewConfig {
  return {
    ...config,
    menu: config.menu.map((g) =>
      g.id === groupId ? { ...g, items: g.items.filter((x) => x.id !== entryId) } : g,
    ),
  };
}

export function moveMenuItem(
  config: ViewConfig,
  groupId: string,
  entryId: string,
  direction: -1 | 1,
): ViewConfig {
  return {
    ...config,
    menu: config.menu.map((g) => {
      if (g.id !== groupId) return g;
      const items = [...g.items];
      const idx = items.findIndex((x) => x.id === entryId);
      const target = idx + direction;
      if (idx === -1 || target < 0 || target >= items.length) return g;
      const [item] = items.splice(idx, 1);
      items.splice(target, 0, item!);
      return { ...g, items };
    }),
  };
}

export function moveRowField(config: ViewConfig, field: RowFieldKey, direction: -1 | 1): ViewConfig {
  const order = [...config.rowDisplay.fieldOrder];
  const idx = order.indexOf(field);
  const target = idx + direction;
  if (idx === -1 || target < 0 || target >= order.length) return config;
  const [item] = order.splice(idx, 1);
  order.splice(target, 0, item!);
  return {
    ...config,
    rowDisplay: {
      ...config.rowDisplay,
      fieldOrder: order,
    },
  };
}

export function resolveEffectiveRowDisplay(
  base: RowDisplayConfig,
  override?: PageSectionConfig['rowDisplayOverride'],
): RowDisplayConfig {
  if (!override) return base;
  return {
    ...base,
    density: override.density ?? base.density,
    showBreadcrumb: override.showBreadcrumb ?? base.showBreadcrumb,
    visibleFields: override.visibleFields
      ? { ...base.visibleFields, ...override.visibleFields }
      : base.visibleFields,
  };
}
