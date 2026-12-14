import { PRIORITY_RANK, resolveEffectivePriority } from './priority';
import { listActiveTags } from './tags';
import { compareDue, isDueOverdue, resolveDue } from './time';
import { getBreadcrumb, getEffectiveSort, isTaskClosed } from './tree';
import type {
  AppState,
  ProjectedRow,
  ProjectedTagGroup,
  ProjectedTaskRow,
  ResolvedPriority,
  SortField,
  Task,
  TrashRootItem,
} from './types';

export interface TreeIndex {
  liveTasks: readonly Task[];
  priorityMemo: Map<string, ResolvedPriority>;
  readonly inboxIds: ReadonlySet<string>;
  breadcrumbLimit?: number;
  childrenByParent: Map<string | null, Task[]>;
  undoneDescendantMemo: Map<string, boolean>;
}

/** Share only within the same immutable tasks snapshot. */
export function buildTreeIndex(tasks: Readonly<Record<string, Task>>, breadcrumbLimit?: number): TreeIndex {
  const childrenByParent = new Map<string | null, Task[]>();
  const liveTasks: Task[] = [];
  const undoneDescendantMemo = new Map<string, boolean>();
  for (const task of Object.values(tasks)) {
    if (task.deletedAt !== null) continue;
    liveTasks.push(task);
    const key = task.parentId !== null && tasks[task.parentId]?.deletedAt === null ? task.parentId : null;
    const bucket = childrenByParent.get(key);
    if (bucket) bucket.push(task);
    else childrenByParent.set(key, [task]);

    // Mark each closed ancestor once, regardless of insertion order. An open
    // ancestor will propagate to its own parent when that task is processed.
    if (!isTaskClosed(task.status)) {
      let parent = key === null ? undefined : tasks[key];
      while (parent?.deletedAt === null && isTaskClosed(parent.status) && !undoneDescendantMemo.has(parent.id)) {
        undoneDescendantMemo.set(parent.id, true);
        parent = parent.parentId === null ? undefined : tasks[parent.parentId];
      }
    }
  }
  let inboxIds: Set<string> | undefined;
  return {
    liveTasks, childrenByParent, undoneDescendantMemo, priorityMemo: new Map(), breadcrumbLimit,
    // A closed task has no inbox status of its own. Its root determines scope.
    get inboxIds() {
      if (inboxIds) return inboxIds;
      inboxIds = new Set();
      const stack = (childrenByParent.get(null) ?? []).filter((t) => t.status === 'inbox');
      while (stack.length) {
        const item = stack.pop()!;
        inboxIds.add(item.id);
        const children = childrenByParent.get(item.id);
        if (children) for (const child of children) stack.push(child);
      }
      return inboxIds;
    },
  };
}

export function collectDescendants(index: TreeIndex, parentId: string, accept: (task: Task) => boolean): Task[] {
  const result: Task[] = [];
  const stack = [parentId];
  while (stack.length) {
    const children = index.childrenByParent.get(stack.pop()!);
    if (!children) continue;
    for (const child of children) {
      if (accept(child)) result.push(child);
      if (index.childrenByParent.has(child.id)) stack.push(child.id);
    }
  }
  return result;
}

export function sortUndoneSiblings(
  items: readonly Task[],
  sortField: SortField,
  tasks: Readonly<Record<string, Task>>,
  index?: TreeIndex,
): Task[] {
  if (items.length < 2) return items.slice();
  const priorities = sortField === 'priority' ? index?.priorityMemo ?? new Map<string, ResolvedPriority>() : undefined;
  const pinned: Task[] = [];
  const regular: Task[] = [];
  for (const item of items) {
    if (item.isPinned) pinned.push(item);
    else regular.push(item);
  }

  pinned.sort(
    (a, b) =>
      (a.pinnedOrder ?? Infinity) - (b.pinnedOrder ?? Infinity) ||
      a.order - b.order ||
      a.id.localeCompare(b.id),
  );

  regular.sort((a, b) => {
    if (sortField === 'priority') {
      const pa = PRIORITY_RANK[resolveEffectivePriority(a.id, tasks, priorities).value];
      const pb = PRIORITY_RANK[resolveEffectivePriority(b.id, tasks, priorities).value];
      if (pa !== pb) return pb - pa;
    } else if (sortField === 'due') {
      const cmp = compareDue(resolveDue(a), resolveDue(b));
      if (cmp !== 0) return cmp;
    }
    return a.order - b.order || a.id.localeCompare(b.id);
  });

  return pinned.length ? pinned.concat(regular) : regular;
}

export function sortDoneSiblings(items: Task[]): Task[] {
  return items.sort((a, b) => {
    const ca = a.completedAt ?? a.abandonedAt ?? '';
    const cb = b.completedAt ?? b.abandonedAt ?? '';
    if (ca !== cb) return cb.localeCompare(ca);
    return a.order - b.order || a.id.localeCompare(b.id);
  });
}

export function makeTaskRow(
  task: Task,
  rowKeyPrefix: string,
  depth: number,
  isExpanded: boolean,
  isContextOnlyDone: boolean,
  includeBreadcrumb: boolean,
  parentEffectiveSort: SortField,
  index: TreeIndex,
  tasks: Readonly<Record<string, Task>>,
  todayYmd: string,
  nowLocalIso: string,
  flatMatch = false,
  showCompleted = true,
): ProjectedTaskRow {
  const children = index.childrenByParent.get(task.id) ?? [];
  let hasChildren = showCompleted && children.length > 0;
  let childDone = 0;
  let childTotal = 0;
  for (const c of children) {
    if (!hasChildren && (!isTaskClosed(c.status) || index.undoneDescendantMemo.has(c.id))) hasChildren = true;
    if (c.nonCompletable === true || c.status === 'abandoned') continue;
    childTotal += 1;
    if (c.status === 'done') childDone += 1;
  }
  const prio = resolveEffectivePriority(task.id, tasks, index.priorityMemo);
  let breadcrumb: ProjectedTaskRow['breadcrumb'] | undefined;
  const due = resolveDue(task);
  return {
    kind: 'task',
    rowKey: `${rowKeyPrefix}${task.id}`,
    task,
    depth,
    effectivePriority: prio.value,
    priorityInherited: prio.inherited,
    effectiveDue: due,
    overdue: !isTaskClosed(task.status) && isDueOverdue(due, todayYmd, nowLocalIso),
    hasChildren: !flatMatch && hasChildren,
    childDone,
    childTotal,
    isExpanded: !flatMatch && hasChildren && isExpanded,
    isContextOnlyDone,
    isCarriedFocus: task.isFocused && !isTaskClosed(task.status) && task.focusedDate !== null && task.focusedDate < todayYmd,
    // Materializing every root path eagerly is quadratic in a deep flat result.
    get breadcrumb() {
      if (breadcrumb) return breadcrumb;
      if (!includeBreadcrumb || task.parentId === null) return breadcrumb = [];
      const limit = index.breadcrumbLimit;
      if (limit === undefined) return breadcrumb = getBreadcrumb(tasks, task.id);
      const path: ProjectedTaskRow['breadcrumb'] = [];
      let parent = tasks[task.parentId];
      while (parent?.deletedAt === null && path.length < limit) {
        path.push({ id: parent.id, title: parent.title });
        parent = parent.parentId === null ? undefined : tasks[parent.parentId];
      }
      if (parent?.deletedAt === null && path.length) {
        const first = path[path.length - 1]!;
        first.title = `… / ${first.title}`;
      }
      return breadcrumb = path.reverse();
    },
    parentEffectiveSort,
  };
}

export interface ProjectTreeOptions {
  index?: TreeIndex;
  scope: 'active' | 'inbox';
  rootId?: string | null;
  expandedIds: ReadonlySet<string>;
  expandedDoneGroupKeys: ReadonlySet<string>;
  showCompleted: boolean;
  todayYmd: string;
  nowLocalIso: string;
  keyPrefix?: string;
  /** Return explicit matches in this tree, including those below collapsed ancestors. */
  matchesTask?: (task: Task) => boolean;
}

export function appendChildren(
  out: ProjectedRow[],
  parentId: string | null,
  siblings: readonly Task[],
  depth: number,
  keyPrefix: string,
  expandedIds: ReadonlySet<string>,
  expandedDoneGroupKeys: ReadonlySet<string>,
  showCompleted: boolean,
  state: AppState,
  index: TreeIndex,
  todayYmd: string,
  nowLocalIso: string,
  matchesTask?: (task: Task) => boolean,
  sortField = state.viewConfig.defaultSort,
): void {
  type Entry = { task: Task; depth: number; sort: SortField } | { toggle: Extract<ProjectedRow, { kind: 'done-toggle' }> };
  const stack: Entry[] = [];
  function pushLevel(parent: string | null, items: readonly Task[], level: number): void {
    const sort = getEffectiveSort(parent, state.tasks, sortField);
    const active: Task[] = [];
    const done: Task[] = [];
    for (const item of items) {
      if (!isTaskClosed(item.status) || index.undoneDescendantMemo.has(item.id)) active.push(item);
      else if (showCompleted) done.push(item);
    }
    // Reverse push keeps the toggle after the entire active subtree.
    if (done.length) {
      const parentKey = `${keyPrefix}done:${parent ?? 'root'}`;
      const isExpanded = expandedDoneGroupKeys.has(parentKey);
      if (matchesTask || isExpanded) {
        sortDoneSiblings(done);
        for (let i = done.length - 1; i >= 0; i--) stack.push({ task: done[i]!, depth: level, sort });
      }
      if (!matchesTask) {
        stack.push({ toggle: {
          kind: 'done-toggle', rowKey: parentKey, parentKey, parentId: parent,
          depth: level, count: done.length, isExpanded,
        } });
      }
    }
    const ordered = active.length < 2 ? active : sortUndoneSiblings(active, sort, state.tasks, index);
    for (let i = ordered.length - 1; i >= 0; i--) stack.push({ task: ordered[i]!, depth: level, sort });
  }

  pushLevel(parentId, siblings, depth);
  while (stack.length) {
    const entry = stack.pop()!;
    if ('toggle' in entry) {
      out.push(entry.toggle);
      continue;
    }
    const { task, depth: level, sort } = entry;
    const closed = isTaskClosed(task.status);
    const expanded = !matchesTask && expandedIds.has(`${keyPrefix}${task.id}`);
    if (!matchesTask || ((!closed || showCompleted) && matchesTask(task))) {
      out.push(makeTaskRow(
        task, keyPrefix, matchesTask ? 0 : level, expanded,
        !matchesTask && !showCompleted && closed, Boolean(matchesTask), sort, index,
        state.tasks, todayYmd, nowLocalIso, Boolean(matchesTask), showCompleted,
      ));
    }
    if (matchesTask || expanded) {
      const children = index.childrenByParent.get(task.id);
      if (children) pushLevel(task.id, children, level + 1);
    }
  }
}

export function projectTreeRows(state: AppState, options: ProjectTreeOptions): ProjectedRow[] {
  const index = options.index ?? buildTreeIndex(state.tasks);
  const rootId = options.rootId ?? null;
  const keyPrefix = options.keyPrefix ?? '';
  let rootSiblings = index.childrenByParent.get(rootId) ?? [];

  if (rootId === null) {
    rootSiblings = rootSiblings.filter((t) =>
      options.scope === 'inbox' ? t.status === 'inbox' : t.status !== 'inbox',
    );
  }

  const out: ProjectedRow[] = [];
  appendChildren(
    out,
    rootId,
    rootSiblings,
    0,
    keyPrefix,
    options.expandedIds,
    options.expandedDoneGroupKeys,
    options.showCompleted,
    state,
    index,
    options.todayYmd,
    options.nowLocalIso,
    options.matchesTask,
  );
  return out;
}

type MappedOptions = Omit<ProjectTreeOptions, 'scope' | 'keyPrefix' | 'matchesTask' | 'index'> & {
  sortField: SortField;
  keyPrefix: string;
  flat: boolean;
};

/** A direct hit may also be visible under another expanded hit. Prefer its
 * in-place occurrence, even when that ancestor sorts after the child. */
export function projectMappedRows(
  state: AppState,
  index: TreeIndex,
  ordered: readonly Task[],
  options: MappedOptions,
): ProjectedRow[] {
  const { keyPrefix, expandedIds, expandedDoneGroupKeys, showCompleted, sortField, todayYmd, nowLocalIso, flat } = options;
  const out: ProjectedRow[] = [];
  let nested: Set<string> | undefined;
  if (!flat && expandedIds.size && ordered.length > 1) {
    const stack: string[] = [];
    for (const item of ordered) {
      if (!expandedIds.has(`${keyPrefix}${item.id}`) || nested?.has(item.id)) continue;
      stack.push(item.id);
      while (stack.length) {
        const parent = stack.pop()!;
        const children = index.childrenByParent.get(parent);
        if (!children) continue;
        for (const child of children) {
          if (nested?.has(child.id)) continue;
          if (isTaskClosed(child.status) && !index.undoneDescendantMemo.has(child.id) &&
              !(showCompleted && expandedDoneGroupKeys.has(`${keyPrefix}done:${parent}`))) continue;
          (nested ??= new Set()).add(child.id);
          if (expandedIds.has(`${keyPrefix}${child.id}`)) stack.push(child.id);
        }
      }
    }
  }
  for (const item of ordered) {
    if (nested?.has(item.id)) continue;
    const row = makeTaskRow(
      item, keyPrefix, 0, !flat && expandedIds.has(`${keyPrefix}${item.id}`), false,
      item.parentId !== options.rootId, sortField, index, state.tasks, todayYmd, nowLocalIso, flat, showCompleted,
    );
    out.push(row);
    if (row.isExpanded) {
      appendChildren(out, item.id, index.childrenByParent.get(item.id)!, 1, keyPrefix, expandedIds,
        expandedDoneGroupKeys, showCompleted, state, index, todayYmd, nowLocalIso);
    }
  }
  return out;
}

export function projectFocusRows(
  state: AppState,
  expandedIds: ReadonlySet<string>,
  expandedDoneGroupKeys: ReadonlySet<string>,
  showCompleted: boolean,
  todayYmd: string,
  nowLocalIso: string,
  matchesTask?: (task: Task) => boolean,
  index = buildTreeIndex(state.tasks),
): ProjectedRow[] {
  const focused = index.liveTasks
    .filter((t) => !isTaskClosed(t.status) && t.isFocused && (!matchesTask || matchesTask(t)))
    .sort(
      (a, b) =>
        (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );

  return projectMappedRows(state, index, focused, {
    keyPrefix: 'focus:', sortField: 'manual', expandedIds, expandedDoneGroupKeys,
    showCompleted, todayYmd, nowLocalIso, flat: Boolean(matchesTask),
  });
}

export function groupTasksByTag(tasks: readonly Task[]): Map<string | null, Task[]> {
  const groups = new Map<string | null, Task[]>();
  for (const task of tasks) {
    for (const id of task.tagIds.length ? task.tagIds : [null]) {
      const list = groups.get(id);
      if (!list) groups.set(id, [task]);
      else if (list[list.length - 1] !== task) list.push(task);
    }
  }
  return groups;
}

/** Manual order is a traversal, not a comparison of unrelated sibling orders.
 * Only the selected subtree needs visiting for a parent-bound section. */
export function orderPlainLeaves(
  state: AppState,
  index: TreeIndex,
  sortField: SortField,
  accept: (task: Task) => boolean,
  rootId: string | null = null,
): Task[] {
  const ordered: Task[] = [];
  const stack: Task[] = [];
  function pushLevel(items: Task[]): void {
    const siblings = items.length < 2 ? items : sortUndoneSiblings(items, 'manual', state.tasks, index);
    for (let i = siblings.length - 1; i >= 0; i--) stack.push(siblings[i]!);
  }
  pushLevel(index.childrenByParent.get(rootId) ?? []);
  while (stack.length) {
    const task = stack.pop()!;
    const children = index.childrenByParent.get(task.id);
    if (children) pushLevel(children);
    else if (!task.nonCompletable && accept(task)) ordered.push(task);
  }

  // Stable ties preserve DFS order, including local pins, across branches.
  return ordered.sort((a, b) => {
    const aClosed = isTaskClosed(a.status);
    if (aClosed !== isTaskClosed(b.status)) return aClosed ? 1 : -1;
    if (!aClosed && a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
    if (sortField === 'due') return compareDue(resolveDue(a), resolveDue(b));
    if (sortField === 'priority') {
      return PRIORITY_RANK[resolveEffectivePriority(b.id, state.tasks, index.priorityMemo).value] -
        PRIORITY_RANK[resolveEffectivePriority(a.id, state.tasks, index.priorityMemo).value];
    }
    return 0;
  });
}

export function makePlainTaskRow(
  state: AppState, index: TreeIndex, task: Task, keyPrefix: string, sortField: SortField,
  todayYmd: string, nowLocalIso: string,
): ProjectedTaskRow {
  const row = makeTaskRow(task, keyPrefix, 0, false, false, true, sortField, index,
    state.tasks, todayYmd, nowLocalIso, true);
  let source: string | undefined;
  return Object.defineProperty(row, 'plainSource', {
    enumerable: true,
    get() {
      return source ??= row.breadcrumb.length
        ? row.breadcrumb.map((part) => part.title).join(' / ')
        : task.status === 'inbox' ? '收集箱' : '待办';
    },
  });
}

export function projectTagGroups(
  state: AppState,
  expandedIds: ReadonlySet<string>,
  expandedDoneGroupKeys: ReadonlySet<string>,
  showCompleted: boolean,
  todayYmd: string,
  nowLocalIso: string,
  index = buildTreeIndex(state.tasks),
  matchesTask?: (task: Task) => boolean,
  plainSort?: SortField,
): ProjectedTagGroup[] {
  const byTag = groupTasksByTag(plainSort
    ? orderPlainLeaves(state, index, plainSort, (t) => t.status === 'active' && (!matchesTask || matchesTask(t)))
    : index.liveTasks.filter((t) => t.status === 'active' && (!matchesTask || matchesTask(t))));
  const tags = listActiveTags(state.tags);
  const groups: ProjectedTagGroup[] = [];

  const buildGroupRows = (matched: Task[], keyPrefix: string): ProjectedRow[] => {
    if (plainSort) {
      return matched.map((task) => makePlainTaskRow(state, index, task, keyPrefix, plainSort, todayYmd, nowLocalIso));
    }
    const sortField = state.viewConfig.defaultSort;
    return projectMappedRows(state, index, sortUndoneSiblings(matched, sortField, state.tasks, index), {
      keyPrefix, sortField, expandedIds, expandedDoneGroupKeys, showCompleted, todayYmd, nowLocalIso,
      flat: Boolean(matchesTask),
    });
  };

  for (const tag of tags) {
    const matched = byTag.get(tag.id) ?? [];
    groups.push({
      tag,
      rows: buildGroupRows(matched, `tag:${tag.id}:`),
      directCount: matched.length,
    });
  }

  const untagged = byTag.get(null) ?? [];
  if (untagged.length > 0 || groups.length === 0) {
    groups.push({
      tag: null,
      rows: buildGroupRows(untagged, 'tag:untagged:'),
      directCount: untagged.length,
    });
  }

  return groups;
}

export function projectInboxQueue(state: AppState, index?: TreeIndex): Task[] {
  const roots = index ? index.childrenByParent.get(null) ?? [] : Object.values(state.tasks);
  return roots.filter((t) => t.deletedAt === null && t.parentId === null && t.status === 'inbox')
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function projectTrashItems(state: AppState): TrashRootItem[] {
  const deleted = Object.values(state.tasks).filter((t) => t.deletedAt !== null);
  const childrenByParent = new Map<string, Task[]>();
  const roots: Task[] = [];

  for (const task of deleted) {
    const parent = task.parentId !== null ? state.tasks[task.parentId] : undefined;
    if (parent && parent.deletedAt === task.deletedAt) {
      const list = childrenByParent.get(parent.id);
      if (list) list.push(task);
      else childrenByParent.set(parent.id, [task]);
    } else {
      roots.push(task);
    }
  }

  const countDesc = (id: string): number => {
    const stack = [id];
    let total = 0;
    while (stack.length) {
      const children = childrenByParent.get(stack.pop()!);
      if (!children) continue;
      total += children.length;
      for (const child of children) stack.push(child.id);
    }
    return total;
  };

  return roots
    .sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '') || a.id.localeCompare(b.id))
    .map((task) => ({ task, descendantCount: countDesc(task.id) }));
}

export function countTasksByStatus(tasks: Readonly<Record<string, Task>>): {
  active: number;
  inbox: number;
  inboxRoots: number;
  done: number;
  abandoned: number;
  trashRoots: number;
  focused: number;
  carriedFocus: (todayYmd: string) => number;
} {
  let active = 0;
  let inbox = 0;
  let inboxRoots = 0;
  let done = 0;
  let abandoned = 0;
  let trashRoots = 0;
  let focused = 0;
  const focusDates: string[] = [];
  for (const t of Object.values(tasks)) {
    if (t.deletedAt !== null) {
      const parent = t.parentId !== null ? tasks[t.parentId] : undefined;
      if (!parent || parent.deletedAt !== t.deletedAt) trashRoots += 1;
      continue;
    }
    if (t.status === 'active') active += 1;
    else if (t.status === 'inbox') {
      inbox += 1;
      if (t.parentId === null) inboxRoots += 1;
    } else if (t.status === 'abandoned') {
      abandoned += 1;
    } else {
      done += 1;
    }
    if (!isTaskClosed(t.status) && t.isFocused) {
      focused += 1;
      if (t.focusedDate !== null) focusDates.push(t.focusedDate);
    }
  }
  return {
    active,
    inbox,
    inboxRoots,
    done,
    abandoned,
    trashRoots,
    focused,
    carriedFocus: (todayYmd: string) => {
      let c = 0;
      for (const date of focusDates) if (date < todayYmd) c += 1;
      return c;
    },
  };
}
