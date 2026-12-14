import type {
  AppState,
  BoardDimension,
  CalendarMode,
  DueFilterState,
  EffectivePriority,
  ExplicitPriority,
  ListDensity,
  RowQuickAction,
  RowFieldKey,
  SortField,
  TaskFilterSpec,
} from '@siutracker/core';
import type { IconName } from './icons';

export interface PriorityMeta {
  label: string;
  shortLabel: string;
  icon: IconName;
}

export const EFFECTIVE_PRIORITY_META: Record<EffectivePriority, PriorityMeta> = {
  urgent: { label: '紧急', shortLabel: 'P1', icon: 'error' },
  high: { label: '高', shortLabel: 'P2', icon: 'stat3' },
  medium: { label: '中', shortLabel: 'P3', icon: 'stat2' },
  low: { label: '低', shortLabel: 'P4', icon: 'stat1' },
  none: { label: '无', shortLabel: '无', icon: 'remove' },
};

export const EXPLICIT_PRIORITY_OPTIONS: readonly { value: ExplicitPriority; label: string; icon: IconName }[] = [
  { value: 'inherit', label: '跟随上级（默认）', icon: 'subdirectory' },
  { value: 'urgent', label: '紧急 (P1)', icon: 'error' },
  { value: 'high', label: '高 (P2)', icon: 'stat3' },
  { value: 'medium', label: '中 (P3)', icon: 'stat2' },
  { value: 'low', label: '低 (P4)', icon: 'stat1' },
  { value: 'none', label: '无（不随上级）', icon: 'remove' },
];

export const SORT_LABELS: Record<SortField, string> = {
  manual: '手动排序',
  priority: '优先级',
  due: '截止日期',
};

const dueLabels: Record<DueFilterState, string> = {
  any: '', 'has-due': '有截止日期', 'no-due': '无截止日期', overdue: '已逾期', today: '今天截止',
  week: '从今天起 7 天内截止', 'due-soon': '已逾期或从今天起 7 天内截止', 'later-or-none': '7 天后截止或无截止日期',
};
const statusLabels = { active: '进行中', inbox: '收集箱', done: '已完成', abandoned: '不再做' };

export function describeTaskFilter(f: TaskFilterSpec, tags: AppState['tags']): string {
  const rules: string[] = [];
  if (f.statuses?.length) rules.push(f.statuses.map((s) => statusLabels[s]).join(' / '));
  if (f.query?.trim()) rules.push(`包含「${f.query.trim()}」`);
  if (f.priorities?.length) rules.push(`优先级：${f.priorities.map((p) => EFFECTIVE_PRIORITY_META[p].label).join(' / ')}`);
  if (f.dueState && f.dueState !== 'any') rules.push(dueLabels[f.dueState]);
  if (f.dateState === 'has-date') rules.push('有计划或截止日期');
  if (f.dateState === 'no-date') rules.push('无计划和截止日期');
  if (f.tagIds?.length) rules.push(f.tagIds.map((id) => `#${tags[id]?.name ?? '失效标签'}`).join(f.tagMatch === 'all' ? ' 和 ' : ' 或 '));
  if (f.focusedOnly) rules.push('今日焦点');
  if (f.pinnedOnly) rules.push('已置顶');
  if (f.leavesOnly) rules.push('仅末级待办');
  return rules.join('，且');
}

export const ROW_FIELD_LABELS: Record<RowFieldKey, string> = {
  pin: '置顶图标',
  progress: '子项进度',
  priority: '优先级标签',
  scheduled: '计划时间',
  due: '截止时间',
  recurrence: '重复周期',
  tags: '标签',
  note: '备注摘要',
};

export const DENSITY_LABELS: Record<ListDensity, string> = {
  compact: '紧凑',
  standard: '标准',
  comfortable: '宽松',
};

export const BOARD_DIMENSION_LABELS: Record<BoardDimension, string> = {
  priority: '优先级',
  tag: '标签',
  'due-bucket': '截止日期',
  parent: '按子清单',
};

export const CALENDAR_MODE_LABELS: Record<CalendarMode, string> = {
  month: '月',
  week: '周',
  day: '日',
  agenda: '议程',
};

export const ROW_QUICK_ACTION_LABELS: Readonly<Record<RowQuickAction, string>> = {
  none: '空（不显示）',
  'add-child': '添加子项（仅清单）',
  zoom: '进入清单（仅清单）',
  focus: '今日焦点',
  pin: '置顶',
  due: '截止日期',
  priority: '优先级',
};

export const ROW_QUICK_ACTION_OPTIONS: ReadonlyArray<{
  value: RowQuickAction;
  label: string;
  listOnly?: boolean;
}> = [
  { value: 'none', label: ROW_QUICK_ACTION_LABELS.none },
  { value: 'add-child', label: ROW_QUICK_ACTION_LABELS['add-child'], listOnly: true },
  { value: 'zoom', label: ROW_QUICK_ACTION_LABELS.zoom, listOnly: true },
  { value: 'due', label: ROW_QUICK_ACTION_LABELS.due },
  { value: 'priority', label: ROW_QUICK_ACTION_LABELS.priority },
  { value: 'pin', label: ROW_QUICK_ACTION_LABELS.pin },
  { value: 'focus', label: ROW_QUICK_ACTION_LABELS.focus },
];
