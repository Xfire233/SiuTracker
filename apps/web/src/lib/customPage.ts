import {
  collectFilteredTasks, collectSourceTasks, createTaskMatcher, projectBoardColumns, projectFilteredTasks, projectPlainRows,
  resolveDue, resolveEffectivePriority, resolveSectionSource, sortFilteredTasks,
  type BoardProjection, type ProjectedRow,
  type DueFilterState, type PageSectionConfig, type SectionSource, type Task, type TaskFilterSpec,
} from '@siutracker/core';
import { formatDueLabel } from './dateFormat';
import { BOARD_DIMENSION_LABELS, EFFECTIVE_PRIORITY_META, SORT_LABELS } from './priorityMeta';
import { store } from './store.svelte';

export function sectionKey(pageId: string, sectionId: string): string {
  return `cp:${pageId}:${sectionId}:`;
}

// Keep the nearest ancestors visible for identically named, deeply nested lists.
export function listPath(task: Task): string {
  const parts = [task.title];
  let parent = task.parentId;
  while (parent && parts.length < 4) {
    const item = store.state.tasks[parent];
    if (item?.deletedAt !== null) break;
    parts.push(item.title);
    parent = item.parentId;
  }
  if (parent) parts.push('…');
  return parts.reverse().join(' / ');
}

export function listOptions(sections: readonly PageSectionConfig[]) {
  const referenced = new Set<string>();
  for (const sec of sections) {
    if (sec.source.kind === 'parent') referenced.add(sec.source.parentId);
    if (sec.boardParentId) referenced.add(sec.boardParentId);
  }
  return store.treeIndex.liveTasks
    .filter((t) => referenced.has(t.id) || (t.status !== 'inbox' &&
      (t.isList || t.nonCompletable || store.treeIndex.childrenByParent.has(t.id))))
    .map((t) => ({ id: t.id, title: listPath(t), order: t.order }))
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export function sourceLabel(source: SectionSource): string {
  if (source.kind === 'all-active') return '全部待办';
  if (source.kind === 'parent') {
    const parent = store.state.tasks[source.parentId];
    if (parent?.deletedAt === null) return `「${listPath(parent)}」下的各级待办`;
  }
  return resolveSectionSource(source, store.state).label;
}

const dueLabels: Record<DueFilterState, string> = {
  any: '', 'has-due': '有截止日期', 'no-due': '无截止日期', overdue: '已逾期', today: '今天截止',
  week: '从今天起 7 天内截止', 'due-soon': '已逾期或从今天起 7 天内截止', 'later-or-none': '7 天后截止或无截止日期',
};
const statusLabels = { active: '进行中', inbox: '收集箱', done: '已完成', abandoned: '不再做' };

function conditions(f: TaskFilterSpec): string {
  const rules: string[] = [];
  if (f.statuses?.length) rules.push(f.statuses.map((s) => statusLabels[s]).join(' / '));
  if (f.query?.trim()) rules.push(`包含「${f.query.trim()}」`);
  if (f.priorities?.length) rules.push(`优先级：${f.priorities.map((p) => EFFECTIVE_PRIORITY_META[p].label).join(' / ')}`);
  if (f.dueState && f.dueState !== 'any') rules.push(dueLabels[f.dueState]);
  if (f.dateState === 'has-date') rules.push('有计划或截止日期');
  if (f.dateState === 'no-date') rules.push('无计划和截止日期');
  if (f.tagIds?.length) rules.push(f.tagIds.map((id) => `#${store.state.tags[id]?.name ?? '失效标签'}`).join(f.tagMatch === 'all' ? ' 和 ' : ' 或 '));
  if (f.focusedOnly) rules.push('今日焦点');
  if (f.pinnedOnly) rules.push('已置顶');
  if (f.leavesOnly) rules.push('仅末级待办');
  return rules.join('，且');
}

export function sectionRules(sec: PageSectionConfig, key: string) {
  const plain = sec.presentation === 'list' && store.plainFor(key);
  const extra = conditions(plain ? plain.filter : store.taskDisplayFilter);
  const format = sec.presentation === 'board' ? `看板按${BOARD_DIMENSION_LABELS[sec.boardDimension ?? 'priority']}分列`
    : sec.presentation === 'agenda' ? '日程只显示有日期的待办' : plain ? '平铺只显示末级待办' : '列表';
  const sort = plain ? plain.sort : sec.sort;
  const completion = sec.filter.statuses?.length || sec.source.kind === 'focus' ? ''
    : (plain ? plain.showCompleted : store.viewConfig.showCompleted) ? '含已完成和不再做' : '隐藏已完成和不再做';
  return {
    source: sourceLabel(sec.source), conditions: conditions(sec.filter) || '不限条件',
    display: [format, sort === 'manual' ? '手动顺序' : `按${SORT_LABELS[sort]}排序`, completion].filter(Boolean).join(' · '),
    extra: extra ? `${plain ? '平铺' : '页面'}还在筛选：${extra}` : '',
  };
}

export function sampleReason(item: Task): string {
  const priority = resolveEffectivePriority(item.id, store.state.tasks, store.treeIndex.priorityMemo);
  const due = resolveDue(item);
  const date = due ? `${formatDueLabel(due, store.todayYmd)}截止${due.fromSchedule ? '（随计划）' : ''}` : '无截止日期';
  return `优先级${EFFECTIVE_PRIORITY_META[priority.value].label}${priority.inherited ? '（继承）' : ''} · ${date}`;
}

export interface SectionProjection {
  count: number;
  missing: boolean;
  rows?: ProjectedRow[];
  board?: BoardProjection;
  dated?: Task[];
}

// Compare unique tasks, not the sum of counts. Mixed sources and independent display
// settings don't have a common denominator, so report each section on its own.
export function previewCoverage(pageId: string, entries: readonly { section: PageSectionConfig; result: SectionProjection }[]) {
  const source = entries[0]?.section.source;
  if (!source || (source.kind !== 'parent' && source.kind !== 'all-active')) return;
  if (entries.some(({ section: s, result }) => result.missing || s.filter.statuses?.length || !result.rows ||
    s.source.kind !== source.kind || (source.kind === 'parent' && s.source.kind === 'parent' && source.parentId !== s.source.parentId) ||
    store.plainFor(sectionKey(pageId, s.id)))) return;
  const scope = collectSourceTasks(store.state, source, store.viewConfig.showCompleted, store.treeIndex);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { result } of entries) {
    for (const row of result.rows!) {
      if (row.kind !== 'task') continue;
      if (seen.has(row.task.id)) repeated.add(row.task.id);
      else seen.add(row.task.id);
    }
  }
  const omitted = scope.tasks.find((task) => !seen.has(task.id));
  return { count: seen.size, total: scope.tasks.length, repeated: repeated.size, omitted };
}

export function previewItems(result: SectionProjection): Task[] {
  if (result.dated) return result.dated.slice(0, 2);
  const samples: Task[] = [];
  for (const group of result.board?.columns ?? [result]) {
    if (!group.rows) continue;
    for (const row of group.rows) {
      if (row.kind !== 'task' || samples[0]?.id === row.task.id) continue;
      samples.push(row.task);
      if (samples.length === 2) return samples;
    }
  }
  return samples;
}

// Both the live page and the editor use the exact same scope, local preferences and projection.
export function projectSection(sec: PageSectionConfig, keyPrefix: string): SectionProjection {
  const state = store.state;
  const index = store.treeIndex;
  const plain = sec.presentation === 'list' && store.plainFor(keyPrefix);
  if (plain) {
    const list = projectPlainRows(state, {
      index, source: sec.source, filter: sec.filter, sortField: plain.sort, keyPrefix: `plain:${keyPrefix}`,
      showCompleted: plain.showCompleted, todayYmd: store.todayYmd, nowLocalIso: store.nowLocalIso,
      matchesTask: store.displayFilterCount(plain.filter)
        ? createTaskMatcher(plain.filter, state, store.todayYmd, store.nowLocalIso, index) : undefined,
    });
    return { rows: list.rows, count: list.totalMatched, missing: list.missingSource };
  }
  const options = {
    index,
    source: sec.source,
    filter: sec.filter,
    sortField: sec.sort,
    showCompleted: store.viewConfig.showCompleted,
    todayYmd: store.todayYmd,
    nowLocalIso: store.nowLocalIso,
    matchesTask: store.taskDisplayMatches,
    keyPrefix,
  };
  if (sec.presentation === 'list') {
    const list = projectFilteredTasks(state, {
      ...options,
      expandedIds: store.expandedIds,
      expandedDoneGroupKeys: store.expandedDoneGroupKeys,
    });
    return { rows: list.rows, count: list.totalMatched, missing: list.missingSource };
  }

  const { missing, tasks } = collectFilteredTasks(state, options);
  if (missing) return { missing, count: 0 };
  if (sec.presentation === 'agenda') {
    const dated = sortFilteredTasks(state, index, tasks.filter((t) => t.scheduledAt !== null || t.dueAt !== null), sec.sort);
    return { dated, count: dated.length, missing };
  }

  const board = projectBoardColumns(state, {
    index, tasks, keyPrefix,
    dimension: sec.boardDimension ?? 'priority',
    parentId: sec.boardParentId ?? (sec.source.kind === 'parent' ? sec.source.parentId : null),
    sortField: sec.sort,
    expandedIds: store.expandedIds,
    expandedDoneGroupKeys: store.expandedDoneGroupKeys,
    showCompleted: options.showCompleted || Boolean(sec.filter.statuses?.length),
    todayYmd: options.todayYmd,
    nowLocalIso: options.nowLocalIso,
  });
  // A multi-tag card can occur in multiple columns, while the parent
  // dimension only includes descendants of its column roots.
  const count = board.dimension === 'parent'
    ? board.columns.reduce((sum, col) => sum + col.count, 0) : tasks.length;
  return { board, count, missing: board.missingParent };
}
