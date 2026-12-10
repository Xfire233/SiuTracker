import { resolveEffectivePriority } from './priority';
import { listActiveTags } from './tags';
import { isDueOverdue, resolveDue } from './time';
import { getBreadcrumb } from './tree';
import type { AppState, EffectivePriority, Task } from './types';

export type AiScenario = 'inbox-triage' | 'capture-breakdown' | 'qa-focus';

export interface AiContextStats {
  scenario: AiScenario;
  taskCount: number;
  tagCount: number;
  approxChars: number;
}

export interface BuiltAiContext {
  systemPrompt: string;
  userMessage: string;
  stats: AiContextStats;
}

const PRIO_RANK: Readonly<Record<EffectivePriority, number>> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

const RESPONSE_CONTRACT = `你是 SiuTracker 的极简个人待办助手。SiuTracker 只有单一递归实体 Task（既可是单条待办也可包含子 Task），状态仅 inbox / active / done，无 Project/Folder/Waiting/Someday。
优先级（inherit / none / low / medium / high / urgent）与日期严格正交：无日期的高优/紧急 Task 是一等公民，切勿催填或编造日期。
请始终返回严格 JSON（不要输出多余前缀），格式如下：
{
  "answer": "给用户的简明中文说明（Markdown 纯文本）",
  "summary": "若包含变更，用一句话概括本次提案",
  "operations": [
    // 如仅回答问题无需改动，返回空数组 []
    // 允许的 op（绝不编造不存在的 taskId；不可彻底删除）：
    // {"op":"create_task","tempId":"t1","parentId":null,"parentTempId":"t0","title":"...","note":"","status":"active","priority":"inherit","isFocused":false,"scheduledAt":"YYYY-MM-DD 或 YYYY-MM-DDTHH:mm","dueAt":null,"tagNames":["标签"]}
    // {"op":"update_task","taskId":"...","patch":{"title":"...","priority":"high","isFocused":true,"scheduledAt":"...","dueAt":"...","note":"..."},"tagNames":["追加标签"]}
    // {"op":"move_task","taskId":"...","newParentId":"...|null","targetScope":"active"}
    // {"op":"triage_inbox","taskId":"...","targetParentId":"...|null","addTagNames":["标签"],"priority":"medium","isFocused":false,"scheduledAt":"..."}
    // {"op":"toggle_done","taskId":"...","stopRecurrence":false}
    // {"op":"soft_delete_task","taskId":"..."}
    // {"op":"create_tag","name":"标签名"}
  ]
}
仅修改用户请求直接涉及的条目；涉及父子拆解时可用 tempId 与 parentTempId 一次建立层级。`;

function compactTask(state: AppState, task: Task, todayYmd: string, nowLocalIso: string, tagNameById: Map<string, string>) {
  const eff = resolveEffectivePriority(task.id, state.tasks).value;
  const due = resolveDue(task);
  return {
    id: task.id,
    parentId: task.parentId,
    title: task.title,
    status: task.status,
    ...(task.priority !== 'inherit' ? { priority: task.priority } : {}),
    ...(eff !== 'none' ? { effectivePriority: eff } : {}),
    ...(task.isFocused ? { isFocused: true, carried: task.focusedDate !== null && task.focusedDate < todayYmd } : {}),
    ...(task.isPinned ? { isPinned: true } : {}),
    ...(task.scheduledAt ? { scheduledAt: task.scheduledAt } : {}),
    ...(task.scheduledEndAt ? { scheduledEndAt: task.scheduledEndAt } : {}),
    ...(due ? { due: due.value, ...(isDueOverdue(due, todayYmd, nowLocalIso) ? { overdue: true } : {}) } : {}),
    ...(task.tagIds.length > 0 ? { tags: task.tagIds.map((id) => tagNameById.get(id)).filter(Boolean) } : {}),
    ...(task.note ? { note: task.note.slice(0, 140) } : {}),
  };
}

/**
 * Builds the minimal task/tag context for each M4 scenario so unrelated history,
 * deleted tasks, sync metadata, and local secrets are never transmitted.
 */
export function buildAiScenarioContext(input: {
  state: AppState;
  scenario: AiScenario;
  userPrompt: string;
  targetTaskId?: string | null;
  todayYmd: string;
  nowLocalIso: string;
}): BuiltAiContext {
  const { state, scenario, todayYmd, nowLocalIso } = input;
  const activeTags = listActiveTags(state.tags);
  const tagNameById = new Map(activeTags.map((t) => [t.id, t.name]));
  const tagPayload = activeTags.map((t) => ({ id: t.id, name: t.name }));
  const live = Object.values(state.tasks).filter((t) => t.deletedAt === null);

  let payload: Record<string, unknown>;
  let sentTaskCount: number;

  if (scenario === 'inbox-triage') {
    const inbox = live
      .filter((t) => t.status === 'inbox')
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .slice(0, 50)
      .map((t) => compactTask(state, t, todayYmd, nowLocalIso, tagNameById));
    const candidateParents = live
      .filter((t) => t.status === 'active' && t.parentId === null)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .slice(0, 35)
      .map((t) => ({ id: t.id, title: t.title }));
    sentTaskCount = inbox.length + candidateParents.length;
    payload = {
      scenario: 'inbox-triage',
      today: todayYmd,
      inbox,
      candidateParents,
      tags: tagPayload,
      instruction: input.userPrompt.trim() || '请为当前收集箱条目给出简洁的归类、标签与优先级整理提案（优先使用 triage_inbox）。',
    };
  } else if (scenario === 'capture-breakdown') {
    const target = input.targetTaskId ? state.tasks[input.targetTaskId] : null;
    const validTarget = target && target.deletedAt === null ? target : null;
    if (validTarget) {
      const children = live
        .filter((t) => t.parentId === validTarget.id)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .slice(0, 30)
        .map((t) => compactTask(state, t, todayYmd, nowLocalIso, tagNameById));
      sentTaskCount = 1 + children.length;
      payload = {
        scenario: 'breakdown-task',
        today: todayYmd,
        targetTask: {
          ...compactTask(state, validTarget, todayYmd, nowLocalIso, tagNameById),
          note: validTarget.note.slice(0, 1200),
          breadcrumb: getBreadcrumb(state.tasks, validTarget.id).map((b) => b.title),
        },
        existingChildren: children,
        tags: tagPayload,
        instruction: input.userPrompt.trim() || '请将该待办拆解为可执行、粒度适中的子 Task 树（通过 create_task 挂在该 parentId 下，可用 tempId 建多层）。',
      };
    } else {
      const candidateParents = live
        .filter((t) => t.status === 'active' && t.parentId === null)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .slice(0, 25)
        .map((t) => ({ id: t.id, title: t.title }));
      sentTaskCount = candidateParents.length;
      payload = {
        scenario: 'natural-capture',
        today: todayYmd,
        candidateParents,
        tags: tagPayload,
        instruction: input.userPrompt.trim(),
      };
    }
  } else {
    const incomplete = live
      .filter((t) => t.status !== 'done')
      .sort((a, b) => {
        if (a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
        const pa = PRIO_RANK[resolveEffectivePriority(a.id, state.tasks).value];
        const pb = PRIO_RANK[resolveEffectivePriority(b.id, state.tasks).value];
        if (pa !== pb) return pb - pa;
        const da = resolveDue(a)?.value ?? '9999-99-99';
        const db = resolveDue(b)?.value ?? '9999-99-99';
        if (da !== db) return da.localeCompare(db);
        return a.order - b.order || a.id.localeCompare(b.id);
      })
      .slice(0, 100)
      .map((t) => compactTask(state, t, todayYmd, nowLocalIso, tagNameById));
    sentTaskCount = incomplete.length;
    payload = {
      scenario: 'qa-focus',
      today: todayYmd,
      now: nowLocalIso,
      activeTasks: incomplete,
      tags: tagPayload,
      instruction: input.userPrompt.trim() || '请结合优先级（含无日期高优项）与截止时间，推荐今日 3–5 条 Daily Focus，并给出可选 update_task 提案。',
    };
  }

  const userMessage = JSON.stringify(payload);
  return {
    systemPrompt: RESPONSE_CONTRACT,
    userMessage,
    stats: {
      scenario,
      taskCount: sentTaskCount,
      tagCount: activeTags.length,
      approxChars: RESPONSE_CONTRACT.length + userMessage.length,
    },
  };
}
