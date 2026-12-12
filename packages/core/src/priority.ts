import type { EffectivePriority, ResolvedPriority, Task } from './types';

export const PRIORITY_RANK: Readonly<Record<EffectivePriority, number>> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

export const PRIORITY_ORDER: readonly EffectivePriority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export function resolveEffectivePriority(
  taskId: string,
  tasks: Readonly<Record<string, Task>>,
  memo?: Map<string, ResolvedPriority>,
): ResolvedPriority {
  const cached = memo?.get(taskId);
  if (cached) return cached;

  // Cache the entire inheritance path in this task snapshot. Inherited explicit
  // `none` must remain distinguishable from a chain with no explicit value.
  let path: Set<string> | undefined;
  let cursor: string | null = taskId;
  let result: ResolvedPriority = { value: 'none', inherited: false };
  while (cursor !== null && !path?.has(cursor)) {
    const task: Task | undefined = tasks[cursor];
    if (!task) break;
    if (task.priority !== 'inherit') {
      result = { value: task.priority, inherited: cursor !== taskId };
      if (cursor === taskId) memo?.set(cursor, result);
      break;
    }
    const ancestor = memo?.get(cursor);
    if (ancestor) {
      result = ancestor;
      break;
    }
    (path ??= new Set()).add(cursor);
    cursor = task.parentId;
  }
  if (memo && path) {
    for (const id of path) memo.set(id, result);
  }
  return result;
}
