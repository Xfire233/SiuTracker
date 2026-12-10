export type TaskStatus = 'inbox' | 'active' | 'done';

export type EffectivePriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export type ExplicitPriority = 'inherit' | EffectivePriority;

export type SortField = 'manual' | 'priority' | 'due';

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
}

export interface M1ViewPrefs {
  defaultSort: SortField;
  showCompleted: boolean;
  priorityTint: boolean;
  createDefaults: CreateDefaults;
  recentTargets: RecentTarget[];
}

export interface AppState {
  tasks: Record<string, Task>;
  tags: Record<string, Tag>;
  prefs: M1ViewPrefs;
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

export const CURRENT_SCHEMA_VERSION = 1;

export interface AppSnapshot {
  schemaVersion: number;
  exportedAt: string;
  tasks: Task[];
  tags: Tag[];
  prefs: M1ViewPrefs;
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
