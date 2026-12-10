export type TaskStatus = 'inbox' | 'active' | 'done';

export type EffectivePriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export type ExplicitPriority = 'inherit' | EffectivePriority;

export type SortField = 'manual' | 'priority' | 'due';

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly' | 'interval_days';

export type RecurrenceBasis = 'scheduled' | 'completion';

export interface RecurrenceRule {
  freq: RecurrenceFreq;
  interval: number;
  /** 0 = Sunday .. 6 = Saturday (used when freq === 'weekly'). */
  weekdays?: number[];
  /** Original day-of-month 1..31 preserved across shorter months when freq === 'monthly'. */
  anchorDay?: number;
  basis: RecurrenceBasis;
  resetChildrenOnRepeat: boolean;
}

export interface Task {
  id: string;
  parentId: string | null;
  order: number;
  title: string;
  note: string;
  status: TaskStatus;
  completedAt: string | null;
  priority: ExplicitPriority;
  isPinned: boolean;
  pinnedOrder: number | null;
  isFocused: boolean;
  focusedDate: string | null;
  focusOrder: number | null;
  scheduledAt: string | null;
  scheduledEndAt: string | null;
  scheduledHasTime: boolean;
  dueAt: string | null;
  dueHasTime: boolean;
  clearDue?: boolean;
  recurrence: RecurrenceRule | null;
  /** Optional HH:mm reminder time overriding defaultDateReminderTime for pure-date deadlines. */
  reminderTime?: string | null;
  tagIds: string[];
  childSortOverride: SortField | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  rev: number;
}

export interface Tag {
  id: string;
  name: string;
  color: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  rev: number;
}

export interface RecentTarget {
  kind: 'parent' | 'tag';
  id: string;
}

export interface CreateDefaults {
  defaultDestination: 'inbox' | 'active';
  /** HH:mm local reminder time for pure-date deadlines; null disables reminders on pure dates. */
  defaultDateReminderTime: string | null;
  /** Relative day offsets offered as quick date chips (e.g. [0, 1, 2, 7]). */
  quickDateDays: number[];
  /** Duration presets in minutes for scheduled time ranges (e.g. [30, 60]). */
  quickDurationsMin: number[];
}

export type RowFieldKey =
  | 'pin'
  | 'progress'
  | 'priority'
  | 'scheduled'
  | 'due'
  | 'recurrence'
  | 'tags'
  | 'note';

export type ListDensity = 'compact' | 'standard' | 'comfortable';

export interface RowDisplayConfig {
  fieldOrder: RowFieldKey[];
  visibleFields: Record<RowFieldKey, boolean>;
  showBreadcrumb: boolean;
  showQuickActions: boolean;
  density: ListDensity;
  priorityTint: boolean;
}

export type RowDisplayOverride = Partial<Pick<RowDisplayConfig, 'density' | 'showBreadcrumb'>> & {
  visibleFields?: Partial<Record<RowFieldKey, boolean>>;
};

export type ThemePreference = 'system' | 'light' | 'dark';

export type BuiltinViewId =
  | 'tasks'
  | 'inbox'
  | 'tags'
  | 'board'
  | 'calendar'
  | 'search'
  | 'trash'
  | 'settings';

export type NavActionId = 'quick-add';

export type NavEntryRef =
  | { id: string; kind: 'builtin-view'; view: BuiltinViewId; label?: string }
  | { id: string; kind: 'action'; action: NavActionId; label?: string }
  | { id: string; kind: 'custom-page'; pageId: string; label?: string }
  | { id: string; kind: 'tag'; tagId: string; label?: string }
  | { id: string; kind: 'task'; taskId: string; label?: string }
  | { id: string; kind: 'persistent-menu'; label?: string };

export type NavSurface = 'desktop' | 'mobile';

export interface MenuGroup {
  id: string;
  title: string;
  items: NavEntryRef[];
}

export type DueFilterState = 'any' | 'has-due' | 'no-due' | 'overdue' | 'today' | 'week';

export type DateFilterState = 'any' | 'has-date' | 'no-date';

export interface TaskFilterSpec {
  query?: string;
  statuses?: TaskStatus[];
  priorities?: EffectivePriority[];
  tagIds?: string[];
  tagMatch?: 'any' | 'all';
  dueState?: DueFilterState;
  dateState?: DateFilterState;
  focusedOnly?: boolean;
  pinnedOnly?: boolean;
}

export type SectionSource =
  | { kind: 'all-active' }
  | { kind: 'focus' }
  | { kind: 'inbox' }
  | { kind: 'tag'; tagId: string }
  | { kind: 'parent'; parentId: string };

export type SectionPresentation = 'list' | 'board' | 'agenda';

export type BoardDimension = 'priority' | 'tag' | 'due-bucket' | 'parent';

export type DueBucketId = 'overdue' | 'today' | 'week' | 'later' | 'none';

export interface PageSectionConfig {
  id: string;
  title: string;
  source: SectionSource;
  filter: TaskFilterSpec;
  presentation: SectionPresentation;
  boardDimension?: BoardDimension;
  boardParentId?: string | null;
  sort: SortField;
  rowDisplayOverride?: RowDisplayOverride;
}

export interface CustomPageConfig {
  id: string;
  title: string;
  icon: string;
  sections: PageSectionConfig[];
}

export interface ViewConfig {
  rowDisplay: RowDisplayConfig;
  theme: ThemePreference;
  defaultSort: SortField;
  defaultHomeTarget: NavEntryRef;
  showCompleted: boolean;
  createDefaults: CreateDefaults;
  recentTargets: RecentTarget[];
  nav: {
    desktop: NavEntryRef[];
    mobile: NavEntryRef[];
  };
  menu: MenuGroup[];
  customPages: CustomPageConfig[];
}

export interface AppState {
  tasks: Record<string, Task>;
  tags: Record<string, Tag>;
  viewConfig: ViewConfig;
}

export interface ResolvedDue {
  value: string;
  hasTime: boolean;
  fromSchedule: boolean;
}

export interface ResolvedPriority {
  value: EffectivePriority;
  inherited: boolean;
}

export interface CreateTaskInput {
  title: string;
  parentId?: string | null;
  status?: TaskStatus;
  priority?: ExplicitPriority;
  isPinned?: boolean;
  isFocused?: boolean;
  focusedDate?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  scheduledHasTime?: boolean;
  dueAt?: string | null;
  dueHasTime?: boolean;
  clearDue?: boolean;
  recurrence?: RecurrenceRule | null;
  reminderTime?: string | null;
  tagIds?: string[];
  note?: string;
}

export interface TaskPatch {
  title?: string;
  note?: string;
  priority?: ExplicitPriority;
  isPinned?: boolean;
  isFocused?: boolean;
  focusedDate?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  scheduledHasTime?: boolean;
  dueAt?: string | null;
  dueHasTime?: boolean;
  clearDue?: boolean;
  recurrence?: RecurrenceRule | null;
  reminderTime?: string | null;
  tagIds?: string[];
  childSortOverride?: SortField | null;
}

export interface MoveTaskOptions {
  beforeId?: string | null;
  afterId?: string | null;
  targetIndex?: number;
  targetScope?: 'active' | 'inbox';
}

export type MoveTaskResult =
  | { ok: true; state: AppState }
  | { ok: false; reason: 'NOT_FOUND' | 'CYCLE' | 'AUTO_SORT_ACTIVE' };

export interface ToggleDoneResult {
  state: AppState;
  allSiblingsDoneParentId: string | null;
  repeatedNextDate: string | null;
}

export interface OutlineNode {
  title: string;
  done: boolean;
  children: OutlineNode[];
}

export interface BreadcrumbItem {
  id: string;
  title: string;
}

export interface ProjectedTaskRow {
  kind: 'task';
  rowKey: string;
  task: Task;
  depth: number;
  effectivePriority: EffectivePriority;
  priorityInherited: boolean;
  effectiveDue: ResolvedDue | null;
  overdue: boolean;
  hasChildren: boolean;
  childDone: number;
  childTotal: number;
  isExpanded: boolean;
  isContextOnlyDone: boolean;
  isCarriedFocus: boolean;
  breadcrumb: BreadcrumbItem[];
  parentEffectiveSort: SortField;
}

export interface ProjectedDoneToggleRow {
  kind: 'done-toggle';
  rowKey: string;
  parentKey: string;
  parentId: string | null;
  depth: number;
  count: number;
  isExpanded: boolean;
}

export type ProjectedRow = ProjectedTaskRow | ProjectedDoneToggleRow;

export interface ProjectedTagGroup {
  tag: Tag | null;
  rows: ProjectedRow[];
  directCount: number;
}

export interface TrashRootItem {
  task: Task;
  descendantCount: number;
}

export interface BoardColumn {
  id: string;
  title: string;
  accent?: string | null;
  priority?: EffectivePriority;
  bucket?: DueBucketId;
  count: number;
  rows: ProjectedRow[];
  createDefaults: Omit<CreateTaskInput, 'title'>;
}

export interface BoardProjection {
  dimension: BoardDimension;
  missingParent: boolean;
  columns: BoardColumn[];
}

export type BoardDropResult =
  | { ok: true; state: AppState; label: string }
  | { ok: false; reason: 'NEEDS_DATE_PICK'; suggestedYmd: string; bucket: DueBucketId }
  | { ok: false; reason: 'CYCLE' | 'NOT_FOUND' | 'NO_OP' };

export type CalendarMode = 'month' | 'week' | 'day' | 'agenda';

export type CalendarEntryKind = 'primary' | 'due-marker';

export interface CalendarEntry {
  key: string;
  task: Task;
  dateYmd: string;
  kind: CalendarEntryKind;
  hasTime: boolean;
  timeLabel: string | null;
  endTimeLabel: string | null;
  overdue: boolean;
  effectivePriority: EffectivePriority;
  priorityInherited: boolean;
  effectiveDue: ResolvedDue | null;
  sameDayExplicitDue: boolean;
}

export interface CalendarDay {
  ymd: string;
  dayOfMonth: number;
  weekday: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  entries: CalendarEntry[];
}

export interface CalendarProjection {
  mode: CalendarMode;
  anchorYmd: string;
  rangeLabel: string;
  days: CalendarDay[];
  unscheduled: ProjectedTaskRow[];
}

export type QuickTokenKind = 'date' | 'time' | 'priority' | 'tag';

export interface QuickTokenMatch {
  kind: QuickTokenKind;
  raw: string;
  label: string;
}

export interface QuickParseResult {
  title: string;
  scheduledAt: string | null;
  scheduledHasTime: boolean;
  priority: ExplicitPriority | null;
  tagNames: string[];
  tokens: QuickTokenMatch[];
}

export type MdInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'em'; text: string }
  | { type: 'del'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string };

export interface MdListItem {
  checked: boolean | null;
  inlines: MdInline[];
}

export type MdBlock =
  | { type: 'heading'; level: 1 | 2 | 3; inlines: MdInline[] }
  | { type: 'paragraph'; inlines: MdInline[] }
  | { type: 'list'; ordered: boolean; items: MdListItem[] }
  | { type: 'blockquote'; inlines: MdInline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'hr' };

export type ResolvedTarget =
  | { status: 'ok'; label: string; icon: string; isLeafTask?: boolean }
  | { status: 'deleted'; label: string; fallbackKind: 'task' | 'tag' | 'custom-page' };

export interface ScheduledReminder {
  taskId: string;
  title: string;
  fireAtMs: number;
  dueLabel: string;
}

export interface UndoEntry {
  id: string;
  label: string;
  tasksBefore: Record<string, Task | null>;
  tasksAfter: Record<string, Task | null>;
  tagsBefore: Record<string, Tag | null>;
  tagsAfter: Record<string, Tag | null>;
}

export type UndoResult =
  | { ok: true; state: AppState }
  | { ok: false; reason: 'CONFLICT' };

export const CURRENT_SCHEMA_VERSION = 2;

export interface AppSnapshot {
  schemaVersion: number;
  exportedAt: string;
  tasks: Task[];
  tags: Tag[];
  viewConfig: ViewConfig;
}

export type BackupPreviewResult =
  | {
      ok: true;
      schemaVersion: number;
      exportedAt: string;
      counts: {
        active: number;
        inbox: number;
        done: number;
        trash: number;
        tags: number;
        customPages: number;
      };
    }
  | {
      ok: false;
      reason: 'INVALID_JSON' | 'INVALID_SHAPE' | 'UNSUPPORTED_VERSION';
      message: string;
    };

export type BackupParseResult =
  | { ok: true; state: AppState }
  | {
      ok: false;
      reason: 'INVALID_JSON' | 'INVALID_SHAPE' | 'UNSUPPORTED_VERSION';
      message: string;
    };
