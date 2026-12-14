import { PRIORITY_RANK, resolveEffectivePriority } from './priority';
import { listActiveTags } from './tags';
import { isDueOverdue, resolveDue } from './time';
import { getBreadcrumb } from './tree';
import type { AppState, ResolvedPriority, Task } from './types';

export type AiScenario = 'inbox-triage' | 'capture-breakdown' | 'qa-focus' | 'board-design';

export interface AiContextStats {
  scenario: AiScenario;
  taskCount: number;
  tagCount: number;
  approxChars: number;
  pageCount: number;
  ancestorCount: number;
}

export interface BuiltAiContext {
  systemPrompt: string;
  userMessage: string;
  stats: AiContextStats;
  instructionChars: number;
}

const RESPONSE_CONTRACT = `你是 SiuTracker 的极简个人待办助手。SiuTracker 只有单一递归实体 Task（既可是单条待办也可包含子 Task），状态仅 inbox / active / done / abandoned（不再做），无 Project/Folder/Waiting/Someday。
优先级（inherit / none / low / medium / high / urgent）与日期严格正交：无日期的高优/紧急 Task 是一等公民，切勿催填或编造日期。
请始终返回严格 JSON（不要输出多余前缀），格式如下：
{
  "answer": "给用户的简明中文说明（Markdown 纯文本）",
  "summary": "若包含变更，用一句话概括本次提案",
  "operations": [
    // 如仅回答问题无需改动，返回空数组 []
    // 允许的 op（绝不编造不存在的 taskId；不可彻底删除）：
    // {"op":"create_task","tempId":"t1","parentId":null,"parentTempId":"t0","title":"...","note":"","status":"active","priority":"inherit","isFocused":false,"isList":false,"nonCompletable":false,"iconColor":"#C43C50","scheduledAt":"YYYY-MM-DD 或 YYYY-MM-DDTHH:mm","dueAt":null,"tagNames":["标签"]}
    // {"op":"update_task","taskId":"...","patch":{"title":"...","priority":"high","isFocused":true,"isList":false,"nonCompletable":false,"iconColor":null,"scheduledAt":"...","dueAt":"...","note":"..."},"tagNames":["追加标签"]}
    // {"op":"move_task","taskId":"...","newParentId":"...|null","targetScope":"active"}
    // {"op":"triage_inbox","taskId":"...","targetParentId":"...|null","addTagNames":["标签"],"priority":"medium","isFocused":false,"scheduledAt":"..."}
    // {"op":"toggle_done","taskId":"...","stopRecurrence":false}
    // {"op":"soft_delete_task","taskId":"..."}
    // {"op":"create_tag","name":"标签名"}
  ]
}
仅修改用户请求直接涉及的条目；涉及父子拆解时可用 tempId 与 parentTempId 一次建立层级。
可选字段：isList(boolean，声明为可容纳子任务的清单；有子任务时自动为 true)；iconColor（六位十六进制 #RRGGBB，null 恢复默认，省略则不改）；recurrence 可配 skipWeekdays(0=周日..6=周六，最多6天) 与 skipDates(["YYYY-MM-DD"]) 跳过特定星期或日期。`;

const BOARD_DESIGN_CONTRACT = `【自定义视图 / 看板设计扩展】
当用户需要创建看板、四象限、流程阶段列或主题聚合页时，可使用 create_custom_page（可先搭配 create_tag 或 create_task）：
- {"op":"create_custom_page","title":"页面标题(<=40字)","icon":"dashboard","layout":"stack|grid-2","pinToNav":false,"addToMenu":true,"sections":[{"title":"分区标题","source":{"kind":"all-active|focus|inbox|tag|parent","tagId":"...","tagName":"标签名","parentId":"...","parentTempId":"t0"},"filter":{"statuses":["active"],"priorities":["urgent","high"],"dueState":"any|has-due|no-due|overdue|today|week|due-soon|later-or-none","dateState":"any|has-date|no-date","focusedOnly":false,"pinnedOnly":false,"leavesOnly":false,"tagMatch":"any|all","tagIds":[],"tagNames":[],"query":""},"presentation":"list|board|agenda","boardDimension":"priority|tag|due-bucket|parent","boardParentId":"...|null","boardParentTempId":"t0","sort":"manual|priority|due"}]}
设计原则：
1. 优先复用已有标签或容器（isList/nonCompletable: true 的待办）。若需流程阶段列（如「待处理 / 进行中 / 已完成」），可先 create_task 建父容器（设 "nonCompletable":true 与 "tempId":"board_root"）及各阶段子列（parentTempId:"board_root"，同样设 "nonCompletable":true），再用 create_custom_page 的分区设 presentation:"board"、boardDimension:"parent"、boardParentTempId:"board_root"。
2. 四象限用 layout:"grid-2" 和四个同源（同一 parent 或 all-active）的 list 分区。将 priorities 的 ["urgent","high"]、["medium","low","none"] 两组与 dueState 的 "due-soon"、"later-or-none" 两种取值交叉组合。默认父子项分别归类，不限末级，不加其他筛选。
3. 主题/标签聚合可直接用 source.kind:"tag" + tagName 或 filter.tagNames（支持自动建标签）；日程流可用 presentation:"agenda"。`;

function compactTask(state: AppState, task: Task, todayYmd: string, nowLocalIso: string, tagNameById: Map<string, string>,
  eff = resolveEffectivePriority(task.id, state.tasks).value) {
  const due = resolveDue(task);
  return {
    id: task.id,
    parentId: task.parentId,
    title: task.title,
    ...(task.iconColor ? { iconColor: task.iconColor } : {}),
    status: task.status,
    ...(task.priority !== 'inherit' ? { priority: task.priority } : {}),
    ...(eff !== 'none' ? { effectivePriority: eff } : {}),
    ...(task.isFocused ? { isFocused: true, carried: task.focusedDate !== null && task.focusedDate < todayYmd } : {}),
    ...(task.isPinned ? { isPinned: true } : {}),
    ...(task.scheduledAt ? { scheduledAt: task.scheduledAt } : {}),
    ...(task.scheduledEndAt ? { scheduledEndAt: task.scheduledEndAt } : {}),
    ...(due ? { due: due.value, ...(isDueOverdue(due, todayYmd, nowLocalIso) ? { overdue: true } : {}) } : {}),
    ...(task.isList ? { isList: true } : {}),
    ...(task.nonCompletable ? { nonCompletable: true } : {}),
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
  let ancestorCount = 0;

  if (scenario === 'inbox-triage') {
    const inbox = live
      .filter((t) => t.status === 'inbox')
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .slice(0, 50)
      .map((t) => compactTask(state, t, todayYmd, nowLocalIso, tagNameById));
    const activeLists = live.filter((t) => t.status === 'active' && t.isList === true);
    const candidateParents = (activeLists.length > 0 ? activeLists : live.filter((t) => t.status === 'active' && t.parentId === null))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .slice(0, 35)
      .map((t) => ({ id: t.id, title: t.title, ...(t.iconColor ? { iconColor: t.iconColor } : {}) }));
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
      const breadcrumb = getBreadcrumb(state.tasks, validTarget.id).map((b) => b.title);
      ancestorCount = breadcrumb.length;
      payload = {
        scenario: 'breakdown-task',
        today: todayYmd,
        targetTask: {
          ...compactTask(state, validTarget, todayYmd, nowLocalIso, tagNameById),
          note: validTarget.note.slice(0, 1200),
          breadcrumb,
        },
        existingChildren: children,
        tags: tagPayload,
        instruction: input.userPrompt.trim() || '请将该待办拆解为可执行、粒度适中的子 Task 树（通过 create_task 挂在该 parentId 下，可用 tempId 建多层）。',
      };
    } else {
      const activeLists = live.filter((t) => t.status === 'active' && t.isList === true);
      const candidateParents = (activeLists.length > 0 ? activeLists : live.filter((t) => t.status === 'active' && t.parentId === null))
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .slice(0, 25)
        .map((t) => ({ id: t.id, title: t.title, ...(t.iconColor ? { iconColor: t.iconColor } : {}) }));
      sentTaskCount = candidateParents.length;
      payload = {
        scenario: 'natural-capture',
        today: todayYmd,
        candidateParents,
        tags: tagPayload,
        instruction: input.userPrompt.trim(),
      };
    }
  } else if (scenario === 'board-design') {
    const containers = live
      .filter((t) => t.status !== 'done' && t.status !== 'abandoned' && (t.parentId === null || t.isList === true || t.nonCompletable === true))
      .sort(
        (a, b) =>
          (a.nonCompletable ? 0 : a.isList ? 1 : 2) - (b.nonCompletable ? 0 : b.isList ? 1 : 2) ||
          a.order - b.order ||
          a.id.localeCompare(b.id),
      )
      .slice(0, 40)
      .map((t) => ({
        id: t.id,
        parentId: t.parentId,
        title: t.title,
        ...(t.iconColor ? { iconColor: t.iconColor } : {}),
        isList: t.isList === true || t.nonCompletable === true,
        nonCompletable: t.nonCompletable === true,
      }));
    const customPages = state.viewConfig.customPages.map((p) => ({
      id: p.id,
      title: p.title,
      layout: p.layout ?? 'stack',
      sections: p.sections.map((s) => ({
        title: s.title,
        presentation: s.presentation,
        sourceKind: s.source.kind,
        ...(s.boardDimension ? { boardDimension: s.boardDimension } : {}),
      })),
    }));
    sentTaskCount = containers.length;
    payload = {
      scenario: 'board-design',
      today: todayYmd,
      containers,
      tags: tagPayload,
      customPages,
      instruction:
        input.userPrompt.trim() ||
        '请结合现有分类容器、标签与已建页面，设计一个清晰好用的自定义看板或聚合页面（使用 create_custom_page，必要时搭配 create_tag 或 nonCompletable 阶段列）。',
    };
  } else {
    const priorities = new Map<string, ResolvedPriority>();
    const incomplete = live
      .filter((t) => t.status !== 'done' && t.status !== 'abandoned')
      .map((task) => ({ task, priority: resolveEffectivePriority(task.id, state.tasks, priorities).value, due: resolveDue(task)?.value ?? '9999-99-99' }))
      .sort((a, b) => {
        if (a.task.isFocused !== b.task.isFocused) return a.task.isFocused ? -1 : 1;
        return PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority] || a.due.localeCompare(b.due) ||
          a.task.order - b.task.order || a.task.id.localeCompare(b.task.id);
      })
      .slice(0, 100)
      .map(({ task, priority }) => compactTask(state, task, todayYmd, nowLocalIso, tagNameById, priority));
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

  const systemPrompt =
    scenario === 'board-design' ? `${RESPONSE_CONTRACT}\n\n${BOARD_DESIGN_CONTRACT}` : RESPONSE_CONTRACT;
  const userMessage = JSON.stringify(payload);
  return {
    systemPrompt,
    userMessage,
    instructionChars: JSON.stringify(payload.instruction).length,
    stats: {
      scenario,
      taskCount: sentTaskCount,
      tagCount: activeTags.length,
      ancestorCount,
      pageCount: scenario === 'board-design' ? state.viewConfig.customPages.length : 0,
      approxChars: systemPrompt.length + userMessage.length,
    },
  };
}
