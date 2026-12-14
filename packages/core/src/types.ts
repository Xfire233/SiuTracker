export type TaskStatus = 'inbox' | 'active' | 'done' | 'abandoned';

export type EffectivePriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export type ExplicitPriority = 'inherit' | EffectivePriority;

export type SortField = 'manual' | 'priority' | 'due';

export type RecurrenceFreq = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'interval_days';

export type RecurrenceBasis = 'scheduled' | 'completion';

export type RecurrenceHolidayMode = 'none' | 'cn-workday' | 'cn-holiday';

export interface MonthDayNth {
  week: 1 | 2 | 3 | 4 | -1;
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
}

export type DeferDelta = { kind: 'days'; days: number } | { kind: 'next-monday' };

export type TrashRetentionDays = 0 | 7 | 30 | 90;

export interface RecurrenceRule {
  freq: RecurrenceFreq;
  interval: number;
  /** 0 = Sunday .. 6 = Saturday (used when freq === 'weekly'). */
  weekdays?: number[];
  /** 0 = Sunday .. 6 = Saturday weekdays excluded from scheduled occurrences (max 6 entries). */
  skipWeekdays?: number[];
  /** Sorted unique YYYY-MM-DD dates excluded from scheduled occurrences and reminders. */
  skipDates?: string[];
  /** Original day-of-month 1..31 preserved across shorter months when freq === 'monthly'. */
  anchorDay?: number;
  monthDayNth?: MonthDayNth;
  endDate?: string;
  maxCount?: number;
  completedCount?: number;
  calendar?: 'gregorian' | 'lunar';
  lunarMonth?: number;
  lunarDay?: number;
  lunarLeap?: boolean;
  holidayMode?: RecurrenceHolidayMode;
  basis: RecurrenceBasis;
  resetChildrenOnRepeat: boolean;
}

export interface Task {
  id: string;
  parentId: string | null;
  order: number;
  title: string;
  note: string;
  /** Custom icon color in #RRGGBB; absent or null uses the neutral icon color. */
  iconColor?: string | null;
  status: TaskStatus;
  completedAt: string | null;
  abandonedAt?: string | null;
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
  reminderOffsets?: number[];
  snoozedUntil?: string | null;
  tagIds: string[];
  childSortOverride: SortField | null;
  syncToDeviceCalendar?: boolean;
  isList?: boolean;
  nonCompletable?: boolean;
  externalIcsUid?: string | null;
  externalIcsRecurrenceId?: string | null;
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

export type RowQuickAction = 'none' | 'add-child' | 'zoom' | 'focus' | 'pin' | 'due' | 'priority';

export interface RowDisplayConfig {
  fieldOrder: RowFieldKey[];
  visibleFields: Record<RowFieldKey, boolean>;
  showBreadcrumb: boolean;
  showQuickActions: boolean;
  rowActions: [RowQuickAction, RowQuickAction];
  addChildInSwipe: boolean;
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

export type DueFilterState =
  | 'any'
  | 'has-due'
  | 'no-due'
  | 'overdue'
  | 'today'
  | 'week'
  | 'due-soon'
  | 'later-or-none';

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
  /** When true, excludes tasks that currently have live (non-deleted) child tasks. */
  leavesOnly?: boolean;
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

export type CustomPageLayout = 'stack' | 'grid-2';

export interface CustomPageConfig {
  id: string;
  title: string;
  icon: string;
  layout?: CustomPageLayout;
  sections: PageSectionConfig[];
}

export interface IcsSubscription {
  id: string;
  name: string;
  url: string;
  targetStatus: 'active' | 'inbox';
  parentId: string | null;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastCount: number;
  mode?: 'import' | 'overlay';
  color?: string;
}

export interface TaskTemplateNode {
  title: string;
  note: string;
  iconColor?: string | null;
  priority: ExplicitPriority;
  isList?: boolean;
  nonCompletable?: boolean;
  tagIds: string[];
  recurrence?: RecurrenceRule | null;
  reminderTime?: string | null;
  reminderOffsets?: number[];
  children: TaskTemplateNode[];
}

export interface TaskTemplate {
  id: string;
  name: string;
  createdAt: string;
  root: TaskTemplateNode;
}

export interface IcsOverlayEvent {
  instanceId: string;
  eventId: string;
  subscriptionId: string;
  calendarName: string;
  color: string;
  title: string;
  description: string;
  allDay: boolean;
  startYmd: string;
  endYmd: string;
  startTime: string | null;
  endTime: string | null;
}

export type CustomPageTemplateId =
  | 'eisenhower'
  | 'today-cockpit'
  | 'weekly-sprint'
  | 'gtd-flow'
  | 'overdue-rescue'
  | 'priority-board'
  | 'blank';

export interface CustomPageTemplateMeta {
  id: CustomPageTemplateId;
  title: string;
  description: string;
  icon: string;
  layout: 'stack' | 'grid-2';
  supportsSource: boolean;
  previewSections: readonly string[];
}

export type BoardTemplateId = 'workflow' | 'sprint' | 'study';

export interface BoardTemplateMeta {
  id: BoardTemplateId;
  title: string;
  description: string;
  rootTitle: string;
  icon: string;
  columns: readonly string[];
}

export type FuzzyTimeSlotKey =
  | 'dawn'
  | 'earlyMorning'
  | 'morning'
  | 'noon'
  | 'afternoon'
  | 'evening'
  | 'night';

export type FuzzyTimeSlots = Record<FuzzyTimeSlotKey, string | null>;

export interface FuzzyTimeCustomRule {
  keyword: string;
  time: string;
}

export interface FuzzyTimeConfig {
  enabled: boolean;
  slots: FuzzyTimeSlots;
  custom: FuzzyTimeCustomRule[];
}

export interface ViewConfig {
  rowDisplay: RowDisplayConfig;
  theme: ThemePreference;
  themeColor: string;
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
  icsSubscriptions: IcsSubscription[];
  boardHideEmpty: boolean;
  trashRetentionDays: TrashRetentionDays;
  taskTemplates: TaskTemplate[];
  fuzzyTimes: FuzzyTimeConfig;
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
  reminderOffsets?: number[];
  snoozedUntil?: string | null;
  tagIds?: string[];
  note?: string;
  iconColor?: string | null;
  isList?: boolean;
  nonCompletable?: boolean;
}

export interface TaskPatch {
  title?: string;
  note?: string;
  iconColor?: string | null;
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
  abandonedAt?: string | null;
  reminderOffsets?: number[];
  snoozedUntil?: string | null;
  syncToDeviceCalendar?: boolean;
  tagIds?: string[];
  childSortOverride?: SortField | null;
  isList?: boolean;
  nonCompletable?: boolean;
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
  recurrenceEnded?: boolean;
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
  plainSource?: string;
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

export type QuickTokenKind = 'date' | 'time' | 'priority' | 'tag' | 'recurrence';

export interface QuickTokenMatch {
  kind: QuickTokenKind;
  raw: string;
  label: string;
  auto?: boolean;
}

export type QuickParseToken = QuickTokenMatch;

export interface QuickParseResult {
  title: string;
  scheduledAt: string | null;
  scheduledEndAt?: string | null;
  scheduledHasTime: boolean;
  priority: ExplicitPriority | null;
  tagNames: string[];
  recurrence?: RecurrenceRule | null;
  defaultedDateFromRecurrence?: boolean;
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
  | { status: 'ok'; label: string; icon: string; iconColor?: string | null; isLeafTask?: boolean }
  | { status: 'deleted'; label: string; fallbackKind: 'task' | 'tag' | 'custom-page' };

export interface ScheduledReminder {
  taskId: string;
  title: string;
  fireAtMs: number;
  dueLabel: string;
  offsetMinutes?: number;
  isSnooze?: boolean;
}

export interface UndoEntry {
  id: string;
  label: string;
  tasksBefore: Record<string, Task | null>;
  tasksAfter: Record<string, Task | null>;
  tagsBefore: Record<string, Tag | null>;
  tagsAfter: Record<string, Tag | null>;
  beforeViewConfig?: ViewConfig;
  afterViewConfig?: ViewConfig;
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
        abandoned: number;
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

// M3a WebDAV sync (ADR-0008: per-device-v1) & interop types

export type HlcString = string;
export type VectorClock = Record<string, HlcString>;

export type TaskFieldGroup =
  | 'title'
  | 'note'
  | 'status'
  | 'parent'
  | 'priority'
  | 'pin'
  | 'focus'
  | 'schedule'
  | 'due'
  | 'recurrence'
  | 'reminder'
  | 'tags'
  | 'childSort'
  | 'deleted'
  | 'calendar';

export type TagFieldGroup = 'name' | 'color' | 'order' | 'deleted';

export type ViewConfigSlot =
  | 'rowDisplay'
  | 'theme'
  | 'defaultSort'
  | 'defaultHomeTarget'
  | 'showCompleted'
  | 'createDefaults'
  | 'fuzzyTimes'
  | 'taskTemplates'
  | 'boardHideEmpty'
  | 'trashRetentionDays'
  | 'navDesktop'
  | 'navMobile'
  | 'menu'
  | 'recentTargets';

export interface SyncTombstones {
  tasks: Record<string, HlcString>;
  tags: Record<string, HlcString>;
  customPages: Record<string, HlcString>;
}

export interface SyncMetadata {
  hlc: HlcString;
  vectorClock: VectorClock;
  taskClocks: Record<string, Partial<Record<TaskFieldGroup, HlcString>>>;
  tagClocks: Record<string, Partial<Record<TagFieldGroup, HlcString>>>;
  viewClocks: Partial<Record<ViewConfigSlot, HlcString>>;
  customPageClocks: Record<string, HlcString>;
  tombstones: SyncTombstones;
}

export type ConflictReason = 'concurrent-edit' | 'cycle-broken' | 'duplicate-tag-name';

export interface ConflictRecord {
  id: string;
  createdAt: string;
  entityKind: 'task' | 'tag' | 'view-config' | 'custom-page';
  entityId: string;
  entityTitle: string;
  fieldGroup: string;
  reason: ConflictReason;
  winnerClock: HlcString;
  loserClock: HlcString;
  loserDeviceId: string;
  winnerValue: unknown;
  loserValue: unknown;
}

export const VAULT_FORMAT_VERSION = 1;
export const VAULT_PROTOCOL = 'per-device-v1';
export const DEVICE_ENVELOPE_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;

export interface VaultEncryptionNone {
  mode: 'none';
}

export interface VaultEncryptionAesGcm {
  mode: 'aes-gcm-v1';
  kdf: 'pbkdf2-sha256';
  iterations: number;
  saltB64: string;
  keyCheck: {
    ivB64: string;
    ciphertextB64: string;
  };
}

export type VaultEncryptionSpec = VaultEncryptionNone | VaultEncryptionAesGcm;

export interface VaultManifest {
  formatVersion: number;
  vaultId: string;
  protocol: string;
  createdAt: string;
  encryption: VaultEncryptionSpec;
}

export interface DevicePayload {
  schemaVersion: number;
  deviceId: string;
  deviceLabel: string;
  hlc: HlcString;
  vectorClock: VectorClock;
  syncedAt: string;
  tasks: Task[];
  tags: Tag[];
  viewConfig: ViewConfig;
  taskClocks: Record<string, Partial<Record<TaskFieldGroup, HlcString>>>;
  tagClocks: Record<string, Partial<Record<TagFieldGroup, HlcString>>>;
  viewClocks: Partial<Record<ViewConfigSlot, HlcString>>;
  customPageClocks: Record<string, HlcString>;
  tombstones: SyncTombstones;
}

export interface PlainDeviceEnvelope {
  envelopeVersion: 1;
  vaultId: string;
  deviceId: string;
  exportedAt: string;
  sha256: string;
  payload: DevicePayload;
}

export interface EncryptedDeviceEnvelope {
  envelopeVersion: 1;
  vaultId: string;
  deviceId: string;
  exportedAt: string;
  cipher: 'aes-256-gcm';
  ivB64: string;
  ciphertextB64: string;
}

export type DeviceEnvelope = PlainDeviceEnvelope | EncryptedDeviceEnvelope;

export interface RemoteFileMeta {
  href: string;
  name: string;
  isCollection: boolean;
  etag: string | null;
  lastModified: string | null;
  contentLength: number | null;
}

export interface PeerCacheEntry {
  deviceId: string;
  fileName: string;
  etag: string | null;
  lastModified: string | null;
  contentLength: number | null;
  deviceLabel: string;
  lastSyncedAt: string;
}

export interface WebDavEndpoint {
  baseUrl: string;
  username: string;
  password: string;
}

export interface SyncBinding {
  baseUrl: string;
  username: string;
  deviceId: string;
  manifest: VaultManifest;
}

export type FirstBindResolution = 'merge' | 'remote-overwrite';

export type SyncErrorCode =
  | 'NETWORK'
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'NOT_FOUND'
  | 'INVALID_MANIFEST'
  | 'NON_EMPTY_UNINITIALIZED'
  | 'UNSUPPORTED_VERSION'
  | 'UNSUPPORTED_SCHEMA'
  | 'VAULT_MISMATCH'
  | 'ENCRYPTION_MISMATCH'
  | 'PASSPHRASE_REQUIRED'
  | 'WRONG_PASSPHRASE'
  | 'INVALID_ENVELOPE'
  | 'CHECKSUM_MISMATCH'
  | 'DECRYPT_FAILED'
  | 'CONCURRENT_INIT';

export interface SyncError {
  ok: false;
  code: SyncErrorCode;
  message: string;
  peerDeviceId?: string;
  status?: number;
  retryAfterMs?: number;
}

export type BindInspectionResult =
  | { ok: true; kind: 'empty' }
  | { ok: true; kind: 'vault'; manifest: VaultManifest; peerFiles: RemoteFileMeta[] }
  | SyncError;

export interface IcsPreviewWarning {
  index: number;
  summary: string;
  reason: string;
}

export interface IcsImportPreview {
  totalFound: number;
  toCreate: number;
  toUpdate: number;
  linkedChildren: number;
  warnings: IcsPreviewWarning[];
}

export interface IcsImportResult {
  state: AppState;
  created: number;
  updated: number;
  linkedChildren: number;
  warnings: IcsPreviewWarning[];
}

export type IcsExportMode = 'vtodo' | 'vevent';
