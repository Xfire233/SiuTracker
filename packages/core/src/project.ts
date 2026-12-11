import { PRIORITY_RANK, resolveEffectivePriority } from './priority';
import { listActiveTags } from './tags';
import { compareDue, isDueOverdue, resolveDue } from './time';
import { getBreadcrumb, getEffectiveSort, isTaskClosed } from './tree';
import type {
  AppState,
  ProjectedRow,
  ProjectedTagGroup,
  ProjectedTaskRow,
  SortField,
  Task,
  TrashRootItem,
} from './types';

export interface TreeIndex {
  childrenByParent: Map<string | null, Task[]>;
  undoneDescendantMemo: Map<string, boolean>;
}

export function buildTreeIndex(tasks: Readonly<Record<string, Task>>): TreeIndex {
  const childrenByParent = new Map<string | null, Task[]>();
  for (const task of Object.values(tasks)) {
    if (task.deletedAt !== null) continue;
    const key = task.parentId !== null && tasks[task.parentId]?.deletedAt === null ? task.parentId : null;
    const bucket = childrenByParent.get(key);
    if (bucket) bucket.push(task);
    else childrenByParent.set(key, [task]);
  }
  return { childrenByParent, undoneDescendantMemo: new Map() };
}

function hasUndoneDescendant(index: TreeIndex, id: string, visiting = new Set<string>()): boolean {
  const cached = index.undoneDescendantMemo.get(id);
  if (cached !== undefined) return cached;
  if (visiting.has(id)) return false;
  visiting.add(id);
  const children = index.childrenByParent.get(id) ?? [];
  let found = false;
  for (const child of children) {
    if (!isTaskClosed(child.status) || hasUndoneDescendant(index, child.id, visiting)) {
      found = true;
      break;
    }
  }
  visiting.delete(id);
  index.undoneDescendantMemo.set(id, found);
  return found;
}

export function sortUndoneSiblings(
  items: readonly Task[],
  sortField: SortField,
  tasks: Readonly<Record<string, Task>>,
): Task[] {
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
      const pa = PRIORITY_RANK[resolveEffectivePriority(a.id, tasks).value];
      const pb = PRIORITY_RANK[resolveEffectivePriority(b.id, tasks).value];
      if (pa !== pb) return pb - pa;
    } else if (sortField === 'due') {
      const cmp = compareDue(resolveDue(a), resolveDue(b));
      if (cmp !== 0) return cmp;
    }
    return a.order - b.order || a.id.localeCompare(b.id);
  });

  return [...pinned, ...regular];
}

function sortDoneSiblings(items: readonly Task[]): Task[] {
  return [...items].sort((a, b) => {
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
): ProjectedTaskRow {
  const children = index.childrenByParent.get(task.id) ?? [];
  let childDone = 0;
  let childTotal = 0;
  for (const c of children) {
    if (c.nonCompletable === true || c.status === 'abandoned') continue;
    childTotal += 1;
    if (c.status === 'done') childDone += 1;
  }
  const prio = resolveEffectivePriority(task.id, tasks);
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
    hasChildren: !flatMatch && children.length > 0,
    childDone,
    childTotal,
    isExpanded,
    isContextOnlyDone,
    isCarriedFocus: task.isFocused && !isTaskClosed(task.status) && task.focusedDate !== null && task.focusedDate < todayYmd,
    breadcrumb: includeBreadcrumb ? getBreadcrumb(tasks, task.id) : [],
    parentEffectiveSort,
  };
}

export interface ProjectTreeOptions {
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
): void {
  const effectiveSort = getEffectiveSort(parentId, state.tasks, state.viewConfig.defaultSort);
  const activeOrContext: Task[] = [];
  const pureDone: Task[] = [];

  for (const item of siblings) {
    if (!isTaskClosed(item.status)) {
      activeOrContext.push(item);
    } else if (hasUndoneDescendant(index, item.id)) {
      // Keep done parents with live descendants reachable in place (never duplicated in Done toggle).
      activeOrContext.push(item);
    } else {
      pureDone.push(item);
    }
  }

  const orderedActive = sortUndoneSiblings(activeOrContext, effectiveSort, state.tasks);
  for (const item of orderedActive) {
    const isContextOnlyDone = isTaskClosed(item.status);
    const expandKey = keyPrefix ? `${keyPrefix}${item.id}` : item.id;
    const isExpanded = !matchesTask && expandedIds.has(expandKey);
    const children = index.childrenByParent.get(item.id) ?? [];
    if (!matchesTask || ((!isContextOnlyDone || showCompleted) && matchesTask(item))) {
      out.push(
        makeTaskRow(
          item,
          keyPrefix,
          matchesTask ? 0 : depth,
          isExpanded && children.length > 0,
          !matchesTask && isContextOnlyDone,
          Boolean(matchesTask),
          effectiveSort,
          index,
          state.tasks,
          todayYmd,
          nowLocalIso,
          Boolean(matchesTask),
        ),
      );
    }
    if ((matchesTask || isExpanded) && children.length > 0) {
      appendChildren(
        out,
        item.id,
        children,
        depth + 1,
        keyPrefix,
        expandedIds,
        expandedDoneGroupKeys,
        showCompleted,
        state,
        index,
        todayYmd,
        nowLocalIso,
        matchesTask,
      );
    }
  }

  if (showCompleted && pureDone.length > 0) {
    const parentKey = `${keyPrefix}done:${parentId ?? 'root'}`;
    const isExpanded = !matchesTask && expandedDoneGroupKeys.has(parentKey);
    if (!matchesTask) {
      out.push({
        kind: 'done-toggle',
        rowKey: parentKey,
        parentKey,
        parentId,
        depth,
        count: pureDone.length,
        isExpanded,
      });
    }
    if (matchesTask || isExpanded) {
      for (const item of sortDoneSiblings(pureDone)) {
        const expandKey = keyPrefix ? `${keyPrefix}${item.id}` : item.id;
        const children = index.childrenByParent.get(item.id) ?? [];
        const childExpanded = !matchesTask && expandedIds.has(expandKey);
        if (!matchesTask || matchesTask(item)) {
          out.push(
            makeTaskRow(
              item,
              keyPrefix,
              matchesTask ? 0 : depth,
              childExpanded && children.length > 0,
              false,
              Boolean(matchesTask),
              effectiveSort,
              index,
              state.tasks,
              todayYmd,
              nowLocalIso,
              Boolean(matchesTask),
            ),
          );
        }
        if ((matchesTask || childExpanded) && children.length > 0) {
          appendChildren(
            out,
            item.id,
            children,
            depth + 1,
            keyPrefix,
            expandedIds,
            expandedDoneGroupKeys,
            showCompleted,
            state,
            index,
            todayYmd,
            nowLocalIso,
            matchesTask,
          );
        }
      }
    }
  }
}

export function projectTreeRows(state: AppState, options: ProjectTreeOptions): ProjectedRow[] {
  const index = buildTreeIndex(state.tasks);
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

export function projectFocusRows(
  state: AppState,
  expandedIds: ReadonlySet<string>,
  expandedDoneGroupKeys: ReadonlySet<string>,
  showCompleted: boolean,
  todayYmd: string,
  nowLocalIso: string,
  matchesTask?: (task: Task) => boolean,
): ProjectedRow[] {
  const index = buildTreeIndex(state.tasks);
  const focused = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && !isTaskClosed(t.status) && t.isFocused && (!matchesTask || matchesTask(t)))
    .sort(
      (a, b) =>
        (a.focusOrder ?? Infinity) - (b.focusOrder ?? Infinity) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );

  const keyPrefix = 'focus:';
  const out: ProjectedRow[] = [];
  for (const item of focused) {
    const children = index.childrenByParent.get(item.id) ?? [];
    const isExpanded = !matchesTask && expandedIds.has(`${keyPrefix}${item.id}`);
    out.push(
      makeTaskRow(
        item,
        keyPrefix,
        0,
        isExpanded && children.length > 0,
        false,
        true,
        'manual',
        index,
        state.tasks,
        todayYmd,
        nowLocalIso,
        Boolean(matchesTask),
      ),
    );
    if (isExpanded && children.length > 0) {
      appendChildren(
        out,
        item.id,
        children,
        1,
        keyPrefix,
        expandedIds,
        expandedDoneGroupKeys,
        showCompleted,
        state,
        index,
        todayYmd,
        nowLocalIso,
      );
    }
  }
  return out;
}

export function projectTagGroups(
  state: AppState,
  expandedIds: ReadonlySet<string>,
  expandedDoneGroupKeys: ReadonlySet<string>,
  showCompleted: boolean,
  todayYmd: string,
  nowLocalIso: string,
): ProjectedTagGroup[] {
  const index = buildTreeIndex(state.tasks);
  const activeTasks = Object.values(state.tasks).filter(
    (t) => t.deletedAt === null && t.status === 'active',
  );
  const tags = listActiveTags(state.tags);
  const groups: ProjectedTagGroup[] = [];

  const buildGroupRows = (matched: Task[], keyPrefix: string): ProjectedRow[] => {
    const sorted = sortUndoneSiblings(matched, state.viewConfig.defaultSort, state.tasks);
    const out: ProjectedRow[] = [];
    for (const item of sorted) {
      const children = index.childrenByParent.get(item.id) ?? [];
      const isExpanded = expandedIds.has(`${keyPrefix}${item.id}`);
      out.push(
        makeTaskRow(
          item,
          keyPrefix,
          0,
          isExpanded && children.length > 0,
          false,
          true,
          state.viewConfig.defaultSort,
          index,
          state.tasks,
          todayYmd,
          nowLocalIso,
        ),
      );
      if (isExpanded && children.length > 0) {
        appendChildren(
          out,
          item.id,
          children,
          1,
          keyPrefix,
          expandedIds,
          expandedDoneGroupKeys,
          showCompleted,
          state,
          index,
          todayYmd,
          nowLocalIso,
        );
      }
    }
    return out;
  };

  for (const tag of tags) {
    const matched = activeTasks.filter((t) => t.tagIds.includes(tag.id));
    groups.push({
      tag,
      rows: buildGroupRows(matched, `tag:${tag.id}:`),
      directCount: matched.length,
    });
  }

  const untagged = activeTasks.filter((t) => t.tagIds.length === 0);
  if (untagged.length > 0 || groups.length === 0) {
    groups.push({
      tag: null,
      rows: buildGroupRows(untagged, 'tag:untagged:'),
      directCount: untagged.length,
    });
  }

  return groups;
}

export function projectInboxQueue(state: AppState): Task[] {
  return Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && t.parentId === null && t.status === 'inbox')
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

  const countDesc = (id: string, seen = new Set<string>()): number => {
    seen.add(id);
    let total = 0;
    for (const c of childrenByParent.get(id) ?? []) {
      if (!seen.has(c.id)) total += 1 + countDesc(c.id, seen);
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
    if (!isTaskClosed(t.status) && t.isFocused) focused += 1;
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
      for (const t of Object.values(tasks)) {
        if (
          t.deletedAt === null &&
          !isTaskClosed(t.status) &&
          t.isFocused &&
          t.focusedDate !== null &&
          t.focusedDate < todayYmd
        ) {
          c += 1;
        }
      }
      return c;
    },
  };
}
