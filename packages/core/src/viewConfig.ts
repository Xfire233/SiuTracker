import { normalizeHexColor, normalizeIconColor } from './colors';
import { normalizeIcsSubscriptionUrl } from './interop';
import { normalizeRecurrenceExclusions } from './recurrence';
import type {
  AppState,
  BoardTemplateMeta,
  BoardDimension,
  BuiltinViewId,
  CreateDefaults,
  CustomPageConfig,
  CustomPageTemplateId,
  CustomPageTemplateMeta,
  ExplicitPriority,
  FuzzyTimeConfig,
  FuzzyTimeCustomRule,
  FuzzyTimeSlotKey,
  FuzzyTimeSlots,
  IcsSubscription,
  ListDensity,
  MenuGroup,
  NavActionId,
  NavEntryRef,
  NavSurface,
  PageSectionConfig,
  RecurrenceFreq,
  RecurrenceRule,
  ResolvedTarget,
  RowDisplayConfig,
  RowQuickAction,
  RowFieldKey,
  SectionPresentation,
  SectionSource,
  SortField,
  Task,
  TaskFilterSpec,
  TaskTemplate,
  TaskTemplateNode,
  ThemePreference,
  TrashRetentionDays,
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

const VALID_ROW_QUICK_ACTION: Record<RowQuickAction, true> = {
  none: true,
  'add-child': true,
  zoom: true,
  focus: true,
  pin: true,
  due: true,
  priority: true,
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
    rowActions: ['add-child', 'none'],
    addChildInSwipe: false,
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
    { id: 'nav-quick-add', kind: 'action', action: 'quick-add', label: '新建' },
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
        { id: 'menu-tags', kind: 'builtin-view', view: 'tags' },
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

export const FUZZY_TIME_SLOT_KEYS: readonly FuzzyTimeSlotKey[] = [
  'dawn',
  'earlyMorning',
  'morning',
  'noon',
  'afternoon',
  'evening',
  'night',
];

export const MAX_FUZZY_TIME_CUSTOM_RULES = 30;

export function createDefaultFuzzyTimes(): FuzzyTimeConfig {
  return {
    enabled: true,
    slots: {
      dawn: null,
      earlyMorning: '09:00',
      morning: '10:00',
      noon: '12:00',
      afternoon: '14:00',
      evening: '18:00',
      night: '20:00',
    },
    custom: [],
  };
}

export function normalizeFuzzyTimes(raw: unknown): FuzzyTimeConfig {
  const defaults = createDefaultFuzzyTimes();
  if (!isPlainObject(raw)) return defaults;
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled;
  const slots: FuzzyTimeSlots = { ...defaults.slots };
  if (isPlainObject(raw.slots)) {
    for (const key of FUZZY_TIME_SLOT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(raw.slots, key)) continue;
      const val = raw.slots[key];
      if (val === null || val === '') {
        slots[key] = null;
      } else if (typeof val === 'string' && HHMM_RE.test(val.trim())) {
        slots[key] = val.trim();
      }
    }
  }
  const custom: FuzzyTimeCustomRule[] = [];
  if (Array.isArray(raw.custom)) {
    const seen = new Set<string>();
    for (const entry of raw.custom) {
      if (!isPlainObject(entry)) continue;
      const keyword = typeof entry.keyword === 'string' ? entry.keyword.trim().replace(/\s+/g, ' ') : '';
      const time = typeof entry.time === 'string' ? entry.time.trim() : '';
      if (!keyword || keyword.length > 16 || !HHMM_RE.test(time)) continue;
      const dedupeKey = keyword.toLocaleLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      custom.push({ keyword, time });
      if (custom.length >= MAX_FUZZY_TIME_CUSTOM_RULES) break;
    }
  }
  return { enabled, slots, custom };
}

export const DEFAULT_THEME_COLOR = '#2A6558';

export function createDefaultViewConfig(): ViewConfig {
  return {
    rowDisplay: createDefaultRowDisplay(),
    theme: 'system',
    themeColor: DEFAULT_THEME_COLOR,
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
    icsSubscriptions: [],
    boardHideEmpty: false,
    trashRetentionDays: 30,
    taskTemplates: [],
    fuzzyTimes: createDefaultFuzzyTimes(),
  };
}

function isChoice<K extends string>(valid: Record<K, true>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(valid, value);
}

function uniqueIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Guarantees strictly one undeletable persistent-menu slot in any navigation list. */
export function ensurePersistentMenu(items: readonly NavEntryRef[]): NavEntryRef[] {
  const result: NavEntryRef[] = [];
  let seenMenu = false;
  const menuId = items.find((item) => item.kind === 'persistent-menu')?.id || PERSISTENT_MENU_ENTRY.id;
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.kind === 'persistent-menu') {
      if (seenMenu) continue;
      seenMenu = true;
      result.push({ ...item, id: menuId });
      continue;
    }
    if (item.id === menuId || seenIds.has(item.id)) continue;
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
      return isChoice(VALID_VIEW, raw.view)
        ? { id: raw.id, kind: 'builtin-view', view: raw.view, ...(label ? { label } : {}) }
        : null;
    case 'action':
      return isChoice(VALID_ACTION, raw.action)
        ? { id: raw.id, kind: 'action', action: raw.action, ...(label ? { label } : {}) }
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
  if (raw.kind === 'tag') return { kind: 'tag', tagId: typeof raw.tagId === 'string' ? raw.tagId : '' };
  if (raw.kind === 'parent') return { kind: 'parent', parentId: typeof raw.parentId === 'string' ? raw.parentId : '' };
  return { kind: 'all-active' };
}

export function sanitizeFilter(raw: unknown): TaskFilterSpec {
  if (!isPlainObject(raw)) return {};
  const filter: TaskFilterSpec = {};
  if (typeof raw.query === 'string') filter.query = raw.query;
  if (Array.isArray(raw.tagIds)) filter.tagIds = [...new Set(raw.tagIds.filter((id): id is string => typeof id === 'string' && !!id))];
  if (raw.tagMatch === 'any' || raw.tagMatch === 'all') filter.tagMatch = raw.tagMatch;
  if (Array.isArray(raw.statuses)) {
    filter.statuses = raw.statuses.filter((s) => s === 'active' || s === 'inbox' || s === 'abandoned' || s === 'done');
  }
  if (Array.isArray(raw.priorities)) {
    filter.priorities = raw.priorities.filter((p) => isChoice(VALID_PRIORITY, p) && p !== 'inherit');
  }
  const due = raw.dueState;
  if (due === 'any' || due === 'has-due' || due === 'no-due' || due === 'overdue' || due === 'today' ||
      due === 'week' || due === 'due-soon' || due === 'later-or-none') filter.dueState = due;
  if (raw.dateState === 'any' || raw.dateState === 'has-date' || raw.dateState === 'no-date') filter.dateState = raw.dateState;
  for (const field of ['focusedOnly', 'pinnedOnly', 'leavesOnly'] as const) {
    if (typeof raw[field] === 'boolean') filter[field] = raw[field];
  }
  return filter;
}

function sanitizeSection(raw: unknown): PageSectionConfig | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '区块';
  const presentation = isChoice(VALID_PRESENTATION, raw.presentation) ? raw.presentation : 'list';
  const sort = isChoice(VALID_SORT, raw.sort) ? raw.sort : 'manual';
  const boardDimension = isChoice(VALID_BOARD_DIM, raw.boardDimension) ? raw.boardDimension : undefined;
  const filter = sanitizeFilter(raw.filter);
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
      ...(isChoice(VALID_DENSITY, ov.density) ? { density: ov.density } : {}),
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

const VALID_PRIORITY: Record<ExplicitPriority, true> = {
  inherit: true,
  none: true,
  low: true,
  medium: true,
  high: true,
  urgent: true,
};

const VALID_FREQ: Record<RecurrenceFreq, true> = {
  daily: true,
  weekly: true,
  monthly: true,
  yearly: true,
  interval_days: true,
};

function sanitizeTemplateReminderOffsets(raw: unknown): number[] | undefined {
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

function sanitizeTemplateRecurrence(raw: unknown): RecurrenceRule | null | undefined {
  if (raw === null) return null;
  if (!isPlainObject(raw) || !isChoice(VALID_FREQ, raw.freq)) {
    return undefined;
  }
  const interval =
    typeof raw.interval === 'number' && Number.isFinite(raw.interval) && raw.interval >= 1
      ? Math.floor(raw.interval)
      : 1;
  const weekdays = Array.isArray(raw.weekdays)
    ? [...new Set(raw.weekdays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))]
    : undefined;
  const anchorDay =
    typeof raw.anchorDay === 'number' && Number.isInteger(raw.anchorDay) && raw.anchorDay >= 1 && raw.anchorDay <= 31
      ? raw.anchorDay
      : undefined;
  const candidate: RecurrenceRule = {
    freq: raw.freq as RecurrenceFreq,
    interval,
    ...(weekdays && weekdays.length > 0 ? { weekdays } : {}),
    ...(Array.isArray(raw.skipWeekdays) ? { skipWeekdays: raw.skipWeekdays as number[] } : {}),
    ...(Array.isArray(raw.skipDates) ? { skipDates: raw.skipDates as string[] } : {}),
    ...(anchorDay !== undefined ? { anchorDay } : {}),
    ...(isPlainObject(raw.monthDayNth) ? { monthDayNth: raw.monthDayNth as unknown as RecurrenceRule['monthDayNth'] } : {}),
    ...(typeof raw.endDate === 'string' ? { endDate: raw.endDate } : {}),
    ...(typeof raw.maxCount === 'number' ? { maxCount: raw.maxCount } : {}),
    ...(typeof raw.completedCount === 'number' ? { completedCount: raw.completedCount } : {}),
    ...(raw.calendar === 'lunar' || raw.calendar === 'gregorian' ? { calendar: raw.calendar } : {}),
    ...(typeof raw.lunarMonth === 'number' ? { lunarMonth: raw.lunarMonth } : {}),
    ...(typeof raw.lunarDay === 'number' ? { lunarDay: raw.lunarDay } : {}),
    ...(typeof raw.lunarLeap === 'boolean' ? { lunarLeap: raw.lunarLeap } : {}),
    ...(raw.holidayMode === 'none' || raw.holidayMode === 'cn-workday' || raw.holidayMode === 'cn-holiday'
      ? { holidayMode: raw.holidayMode }
      : {}),
    basis: raw.basis === 'completion' ? 'completion' : 'scheduled',
    resetChildrenOnRepeat: Boolean(raw.resetChildrenOnRepeat),
  };
  return normalizeRecurrenceExclusions(candidate);
}

function sanitizeTaskTemplateNode(raw: unknown, depth: number): TaskTemplateNode | null {
  if (depth > 20 || !isPlainObject(raw)) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) return null;
  const note = typeof raw.note === 'string' ? raw.note : '';
  const priority: ExplicitPriority =
    isChoice(VALID_PRIORITY, raw.priority)
      ? raw.priority
      : 'inherit';
  const tagIds = Array.isArray(raw.tagIds)
    ? [...new Set(raw.tagIds.filter((s): s is string => typeof s === 'string' && s.length > 0))]
    : [];
  const recurrence = sanitizeTemplateRecurrence(raw.recurrence);
  const reminderTime =
    raw.reminderTime === null
      ? null
      : typeof raw.reminderTime === 'string' && HHMM_RE.test(raw.reminderTime.trim())
        ? raw.reminderTime.trim()
        : undefined;
  const reminderOffsets = sanitizeTemplateReminderOffsets(raw.reminderOffsets);
  const iconColor = normalizeIconColor(raw.iconColor);
  const children = Array.isArray(raw.children)
    ? raw.children
        .map((c) => sanitizeTaskTemplateNode(c, depth + 1))
        .filter((c): c is TaskTemplateNode => c !== null)
    : [];
  return {
    title,
    note,
    ...(iconColor !== undefined ? { iconColor } : {}),
    priority,
    ...(typeof raw.isList === 'boolean' ? { isList: raw.isList } : {}),
    ...(typeof raw.nonCompletable === 'boolean' ? { nonCompletable: raw.nonCompletable } : {}),
    tagIds,
    ...(recurrence !== undefined ? { recurrence } : {}),
    ...(reminderTime !== undefined ? { reminderTime } : {}),
    ...(reminderOffsets !== undefined ? { reminderOffsets } : {}),
    children,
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
        if (isChoice(VALID_FIELD, item) && !seen.has(item)) {
          seen.add(item);
          ordered.push(item);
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
    if (Array.isArray(raw.rowDisplay.rowActions)) {
      const a0 = raw.rowDisplay.rowActions[0];
      const a1 = raw.rowDisplay.rowActions[1];
      rd.rowActions = [
        isChoice(VALID_ROW_QUICK_ACTION, a0) ? a0 : rd.rowActions[0],
        isChoice(VALID_ROW_QUICK_ACTION, a1) ? a1 : rd.rowActions[1],
      ];
    }
    if (typeof raw.rowDisplay.addChildInSwipe === 'boolean') rd.addChildInSwipe = raw.rowDisplay.addChildInSwipe;
    if (isChoice(VALID_DENSITY, raw.rowDisplay.density)) rd.density = raw.rowDisplay.density;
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
    ? uniqueIds(raw.menu
        .filter((g): g is Record<string, unknown> => isPlainObject(g) && typeof g.id === 'string' && Boolean(g.id))
        .map((g) => ({
          id: g.id as string,
          title: typeof g.title === 'string' && g.title.trim() ? g.title.trim() : '分组',
          items: Array.isArray(g.items)
            ? uniqueIds(g.items
                .map(sanitizeNavEntry)
                .filter((x): x is NavEntryRef => x !== null && x.kind !== 'persistent-menu'))
            : [],
        })))
    : defaults.menu;

  const customPages: CustomPageConfig[] = Array.isArray(raw.customPages)
    ? uniqueIds(raw.customPages
        .filter((p): p is Record<string, unknown> => isPlainObject(p) && typeof p.id === 'string' && Boolean(p.id))
        .map((p) => ({
          id: p.id as string,
          title: typeof p.title === 'string' && p.title.trim() ? p.title.trim() : '自定义页面',
          icon: typeof p.icon === 'string' && p.icon.trim() ? p.icon.trim() : 'dashboard',
          ...(p.layout === 'grid-2' ? { layout: 'grid-2' as const } : {}),
          sections: Array.isArray(p.sections)
            ? uniqueIds(p.sections.map(sanitizeSection).filter((x): x is PageSectionConfig => x !== null))
            : [],
        })))
    : [];

  const homeParsed = sanitizeNavEntry(raw.defaultHomeTarget);
  const defaultHomeTarget =
    homeParsed && homeParsed.kind !== 'persistent-menu' && homeParsed.kind !== 'action'
      ? homeParsed
      : defaults.defaultHomeTarget;

  const seenTargets = new Set<string>();
  const recentTargets = Array.isArray(raw.recentTargets)
    ? raw.recentTargets
        .filter(
          (r): r is { kind: 'parent' | 'tag'; id: string } =>
            isPlainObject(r) && (r.kind === 'parent' || r.kind === 'tag') && typeof r.id === 'string',
        )
        .filter((item) => {
          const key = item.kind + ':' + item.id;
          if (seenTargets.has(key)) return false;
          seenTargets.add(key);
          return true;
        })
        .slice(0, 5)
    : [];

  const icsSubscriptions: IcsSubscription[] = [];
  if (Array.isArray(raw.icsSubscriptions)) {
    const seenSubIds = new Set<string>();
    const g: unknown = globalThis;
    const urlCtor =
      typeof g === 'object' && g !== null && 'URL' in g && typeof g.URL === 'function' ? g.URL : null;
    for (const entry of raw.icsSubscriptions) {
      if (!isPlainObject(entry)) continue;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      if (!id || seenSubIds.has(id)) continue;
      const url = typeof entry.url === 'string' ? normalizeIcsSubscriptionUrl(entry.url) : null;
      if (!url) continue;
      seenSubIds.add(id);
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      let fallbackName = url;
      if (!rawName && urlCtor) {
        try {
          const parsed: unknown = Reflect.construct(urlCtor, [url]);
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            'hostname' in parsed &&
            typeof parsed.hostname === 'string' &&
            parsed.hostname
          ) {
            fallbackName = parsed.hostname;
          }
        } catch {
          fallbackName = url;
        }
      }
      const name = rawName || fallbackName;
      const targetStatus: 'active' | 'inbox' = entry.targetStatus === 'inbox' ? 'inbox' : 'active';
      const parentId = typeof entry.parentId === 'string' && entry.parentId.trim() ? entry.parentId.trim() : null;
      const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;
      const lastSyncedAt =
        typeof entry.lastSyncedAt === 'string' && entry.lastSyncedAt.trim() ? entry.lastSyncedAt.trim() : null;
      const lastError =
        typeof entry.lastError === 'string' && entry.lastError.trim() ? entry.lastError.trim() : null;
      const lastCount =
        typeof entry.lastCount === 'number' && Number.isInteger(entry.lastCount) && entry.lastCount >= 0
          ? entry.lastCount
          : 0;
      const mode: 'import' | 'overlay' = entry.mode === 'overlay' ? 'overlay' : 'import';
      const rawColor = typeof entry.color === 'string' ? entry.color.trim() : '';
      const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#2b5f8a';
      icsSubscriptions.push({
        id,
        name,
        url,
        targetStatus,
        parentId,
        enabled,
        lastSyncedAt,
        lastError,
        lastCount,
        mode,
        color,
      });
      if (icsSubscriptions.length >= 30) break;
    }
  }

  const boardHideEmpty = Boolean(raw.boardHideEmpty);
  const trashRetentionDays: TrashRetentionDays =
    raw.trashRetentionDays === 0 ||
    raw.trashRetentionDays === 7 ||
    raw.trashRetentionDays === 30 ||
    raw.trashRetentionDays === 90
      ? raw.trashRetentionDays
      : 30;

  const taskTemplates: TaskTemplate[] = [];
  if (Array.isArray(raw.taskTemplates)) {
    const seenTemplateIds = new Set<string>();
    for (const entry of raw.taskTemplates) {
      if (!isPlainObject(entry)) continue;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      if (!id || seenTemplateIds.has(id)) continue;
      const root = sanitizeTaskTemplateNode(entry.root, 0);
      if (!root) continue;
      seenTemplateIds.add(id);
      const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : root.title;
      const createdAt = typeof entry.createdAt === 'string' && entry.createdAt.trim() ? entry.createdAt.trim() : '';
      taskTemplates.push({ id, name, createdAt, root });
      if (taskTemplates.length >= 40) break;
    }
  }
  const fuzzyTimes = normalizeFuzzyTimes(raw.fuzzyTimes);

  return {
    rowDisplay: rd,
    theme: isChoice(VALID_THEME, raw.theme) ? raw.theme : defaults.theme,
    themeColor: normalizeHexColor(raw.themeColor) ?? defaults.themeColor,
    defaultSort: isChoice(VALID_SORT, raw.defaultSort) ? raw.defaultSort : defaults.defaultSort,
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
    icsSubscriptions,
    boardHideEmpty,
    trashRetentionDays,
    taskTemplates,
    fuzzyTimes,
  };
}

function resolveTaskTarget(task: Task, state: AppState, label = task.title): ResolvedTarget {
  const isList = task.isList === true || task.nonCompletable === true || Object.values(state.tasks).some(
    (t) => t.deletedAt === null && t.parentId === task.id,
  );
  return {
    status: 'ok',
    label,
    icon: isList ? 'layers' : 'notes',
    ...(task.iconColor !== undefined ? { iconColor: task.iconColor } : {}),
    isLeafTask: !isList,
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
      return resolveTaskTarget(task, state, entry.label);
    }
  }
}

export function resolveSectionSource(source: SectionSource, state: AppState): ResolvedTarget {
  if (source.kind === 'all-active') return { status: 'ok', label: '全部活跃待办', icon: 'checklist' };
  if (source.kind === 'focus') return { status: 'ok', label: '今日焦点', icon: 'star' };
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
  return resolveTaskTarget(parent, state);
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

export function reorderNavEntry(
  config: ViewConfig,
  surface: NavSurface,
  fromIndex: number,
  toIndex: number,
): ViewConfig {
  const list = config.nav[surface];
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return config;
  }
  const next = [...list];
  const [item] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, item!);
  return {
    ...config,
    nav: {
      ...config.nav,
      [surface]: ensurePersistentMenu(next),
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

const IMPORTANT = ['urgent', 'high'] as const;
const OTHER_PRIORITIES = ['medium', 'low', 'none'] as const;
const EISENHOWER_QUADRANTS = [
  { title: '重要且紧急 · 马上做', priorities: IMPORTANT, dueState: 'due-soon', sort: 'due' },
  { title: '重要不紧急 · 排期做', priorities: IMPORTANT, dueState: 'later-or-none', sort: 'due' },
  { title: '紧急不重要 · 尽快处理', priorities: OTHER_PRIORITIES, dueState: 'due-soon', sort: 'due' },
  { title: '不重要不紧急 · 有空再看', priorities: OTHER_PRIORITIES, dueState: 'later-or-none', sort: 'priority' },
] as const;

/** Builds four non-overlapping Eisenhower matrix sections (importance x urgency within 7 days). */
export function createEisenhowerSections(
  source: SectionSource,
  nextId: () => string,
): PageSectionConfig[] {
  return EISENHOWER_QUADRANTS.map(({ title, priorities, dueState, sort }) => ({
    id: nextId(),
    title,
    source: { ...source },
    filter: { priorities: [...priorities], dueState },
    presentation: 'list',
    sort,
  }));
}

/** Recognize standard matrices for rule hints and an explicit mode switch, never migration. */
export function eisenhowerMode(sections: readonly PageSectionConfig[]): 'all' | 'leaves' | null {
  if (sections.length !== EISENHOWER_QUADRANTS.length) return null;
  const first = sections[0]!;
  const scope = first.source;
  if (scope.kind !== 'all-active' && !(scope.kind === 'parent' && scope.parentId.trim())) return null;
  const leaves = first.filter.leavesOnly === true;
  const seen = new Set<number>();
  for (const { presentation, source, filter } of sections) {
    if (presentation !== 'list' || source.kind !== scope.kind ||
        (scope.kind === 'parent' && (source.kind !== 'parent' || source.parentId !== scope.parentId))) return null;
    if ((filter.leavesOnly === true) !== leaves || filter.query?.trim() || filter.statuses?.length ||
        filter.tagIds?.length || filter.focusedOnly || filter.pinnedOnly ||
        (filter.dateState && filter.dateState !== 'any')) return null;

    const priorities = filter.priorities;
    if (!priorities) return null;
    const index = EISENHOWER_QUADRANTS.findIndex((q) => q.dueState === filter.dueState &&
      q.priorities.length === priorities.length && q.priorities.every((p) => priorities.includes(p)));
    if (index < 0 || seen.has(index)) return null;
    seen.add(index);
  }
  return leaves ? 'leaves' : 'all';
}

export const CUSTOM_PAGE_TEMPLATES: readonly CustomPageTemplateMeta[] = [
  {
    id: 'today-cockpit',
    title: '今日行动台',
    description: '每天打开先看这里：焦点、逾期、今天到期和收件箱一次看完',
    icon: 'star',
    layout: 'stack',
    supportsSource: false,
    previewSections: ['今日焦点', '已逾期', '今天到期', '收集箱待整理'],
  },
  {
    id: 'eisenhower',
    title: '重要紧急四象限',
    description: '父子项分别按有效优先级和截止日期归类。逾期、今天及后 6 天算紧急，未设截止时默认沿用计划日期。',
    icon: 'dashboard',
    layout: 'grid-2',
    supportsSource: true,
    previewSections: EISENHOWER_QUADRANTS.map((q) => q.title),
  },
  {
    id: 'weekly-sprint',
    title: '本周推进',
    description: '聚焦高优先级和接下来 7 天的安排，其余放在备忘区',
    icon: 'calendarMonth',
    layout: 'grid-2',
    supportsSource: true,
    previewSections: ['本周高优', '未来 7 天日程', '无日期备忘'],
  },
  {
    id: 'gtd-flow',
    title: '收集与执行总览',
    description: '从随手记到按标签推进，适合定期清空收集箱和复盘',
    icon: 'inbox',
    layout: 'stack',
    supportsSource: false,
    previewSections: ['收集箱待整理', '高优下一步', '按标签分列看板', '以后再看'],
  },
  {
    id: 'overdue-rescue',
    title: '逾期与紧急清理',
    description: '专门用来快速清掉过期项和火烧眉毛的紧急事项',
    icon: 'flag',
    layout: 'stack',
    supportsSource: true,
    previewSections: ['已逾期', '紧急待办', '高优先级'],
  },
  {
    id: 'priority-board',
    title: '优先级看板页',
    description: '把指定范围的待办直接铺成按优先级分列的横排看板',
    icon: 'viewKanban',
    layout: 'stack',
    supportsSource: true,
    previewSections: ['按优先级看板', '无日期高优提醒'],
  },
  {
    id: 'blank',
    title: '空白页面',
    description: '不放预设区块，进去后自己一个个搭配来源和筛选条件',
    icon: 'add',
    layout: 'stack',
    supportsSource: false,
    previewSections: [],
  },
];

export function buildCustomPageFromTemplate(
  templateId: CustomPageTemplateId,
  source: SectionSource,
  nextId: () => string,
): { title: string; icon: string; layout: 'stack' | 'grid-2'; sections: PageSectionConfig[] } {
  const cloneSource = (): SectionSource => ({ ...source });
  switch (templateId) {
    case 'eisenhower':
      return {
        title: '重要紧急四象限',
        icon: 'dashboard',
        layout: 'grid-2',
        sections: createEisenhowerSections(source, nextId),
      };
    case 'today-cockpit':
      return {
        title: '今日行动台',
        icon: 'star',
        layout: 'stack',
        sections: [
          {
            id: nextId(),
            title: '今日焦点',
            source: { kind: 'focus' },
            filter: { leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
          {
            id: nextId(),
            title: '已逾期',
            source: { kind: 'all-active' },
            filter: { dueState: 'overdue', leavesOnly: true },
            presentation: 'list',
            sort: 'due',
          },
          {
            id: nextId(),
            title: '今天到期',
            source: { kind: 'all-active' },
            filter: { dueState: 'today', leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
          {
            id: nextId(),
            title: '收集箱待整理',
            source: { kind: 'inbox' },
            filter: {},
            presentation: 'list',
            sort: 'manual',
          },
        ],
      };
    case 'weekly-sprint':
      return {
        title: '本周推进',
        icon: 'calendarMonth',
        layout: 'grid-2',
        sections: [
          {
            id: nextId(),
            title: '本周高优',
            source: cloneSource(),
            filter: { priorities: ['urgent', 'high'], dueState: 'due-soon', leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
          {
            id: nextId(),
            title: '未来 7 天日程',
            source: cloneSource(),
            filter: { dueState: 'week', leavesOnly: true },
            presentation: 'agenda',
            sort: 'due',
          },
          {
            id: nextId(),
            title: '无日期备忘',
            source: cloneSource(),
            filter: { dateState: 'no-date', leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
        ],
      };
    case 'gtd-flow':
      return {
        title: '收集与执行总览',
        icon: 'inbox',
        layout: 'stack',
        sections: [
          {
            id: nextId(),
            title: '收集箱待整理',
            source: { kind: 'inbox' },
            filter: {},
            presentation: 'list',
            sort: 'manual',
          },
          {
            id: nextId(),
            title: '高优下一步',
            source: { kind: 'all-active' },
            filter: { priorities: ['urgent', 'high'], leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
          {
            id: nextId(),
            title: '按标签分列看板',
            source: { kind: 'all-active' },
            filter: { leavesOnly: true },
            presentation: 'board',
            boardDimension: 'tag',
            sort: 'manual',
          },
          {
            id: nextId(),
            title: '以后再看',
            source: { kind: 'all-active' },
            filter: { priorities: ['medium', 'low', 'none'], dueState: 'later-or-none', leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
        ],
      };
    case 'overdue-rescue':
      return {
        title: '逾期与紧急清理',
        icon: 'flag',
        layout: 'stack',
        sections: [
          {
            id: nextId(),
            title: '已逾期',
            source: cloneSource(),
            filter: { dueState: 'overdue', leavesOnly: true },
            presentation: 'list',
            sort: 'due',
          },
          {
            id: nextId(),
            title: '紧急待办',
            source: cloneSource(),
            filter: { priorities: ['urgent'], leavesOnly: true },
            presentation: 'list',
            sort: 'due',
          },
          {
            id: nextId(),
            title: '高优先级',
            source: cloneSource(),
            filter: { priorities: ['high'], leavesOnly: true },
            presentation: 'list',
            sort: 'due',
          },
        ],
      };
    case 'priority-board':
      return {
        title: '优先级看板页',
        icon: 'viewKanban',
        layout: 'stack',
        sections: [
          {
            id: nextId(),
            title: '按优先级看板',
            source: cloneSource(),
            filter: { leavesOnly: true },
            presentation: 'board',
            boardDimension: 'priority',
            sort: 'due',
          },
          {
            id: nextId(),
            title: '无日期高优提醒',
            source: cloneSource(),
            filter: { priorities: ['urgent', 'high'], dateState: 'no-date', leavesOnly: true },
            presentation: 'list',
            sort: 'priority',
          },
        ],
      };
    case 'blank':
      return {
        title: '空白页面',
        icon: 'add',
        layout: 'stack',
        sections: [],
      };
  }
}

export const BOARD_TEMPLATES: readonly BoardTemplateMeta[] = [
  {
    id: 'workflow',
    title: '流程进度看板',
    description: '经典三步加归档列，适合跟进事情从开始到完成',
    rootTitle: '流程看板',
    icon: 'viewKanban',
    columns: ['待处理', '进行中', '待确认', '已完成'],
  },
  {
    id: 'sprint',
    title: '项目推进看板',
    description: '拆出需求池、本周推进和待验收，适合版本或阶段任务',
    rootTitle: '项目推进',
    icon: 'checklist',
    columns: ['需求池', '本周推进', '待验收'],
  },
  {
    id: 'study',
    title: '学习阅读看板',
    description: '把想学的内容按进度排开，学完归入待复习巩固',
    rootTitle: '学习计划',
    icon: 'notes',
    columns: ['待学清单', '学习中', '待复习'],
  },
];
