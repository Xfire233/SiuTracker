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
): ResolvedPriority {
  const visited = new Set<string>();
  let cursorId: string | null = taskId;

  while (cursorId !== null && !visited.has(cursorId)) {
    visited.add(cursorId);
    const current: Task | undefined = tasks[cursorId];
    if (!current) break;
    if (current.priority !== 'inherit') {
      return {
        value: current.priority,
        inherited: cursorId !== taskId,
      };
    }
    cursorId = current.parentId;
  }

  return { value: 'none', inherited: false };
}
