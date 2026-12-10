---
status: accepted
---

# 采用单一无限递归 Task 实体、轻三态与计划默认作截止的双时间字段

为消除「单个待办」与「列表 / 文件夹 / 项目 / 清单项」之间的割裂，同时避免引入项目管理与重型日历复杂度，全系统仅定义唯一递归实体 `Task`（通过 `parentId` 形成任意深度树），不设 `Project`、`Folder`、`List`、`Checklist`、`Space` 或独立 `Event` 类型。`Status` 收敛为 `inbox`、`active`、`done` 三态；时间仅挂可选的 `Scheduled Time` 与 `Due Time`，填写 `Scheduled Time` 且未另设 `Due Time` 时默认沿用计划时间（时段取结束时刻）以减少重复录入，点 `×` 清除截止时以隐式标记 `clearDue` 阻断回退且不动计划时间，仅设 `Due Time` 不反推计划时间。

## Considered Options

- **保留顶层 `Space` / `Project` 容器**：重新制造容器与待办转换成本，破坏单页混排展开。
- **完整 GTD 状态集（`waiting`、`someday`、`reference`、`Contexts`）**：增加强制归类负担；需要时可用扁平 `Tag` 表达。
- **拆分 `task` 与无勾选 `event`**：放大收集箱、看板、排序与树操作的分支复杂度。
- **强迫每次分别填写 `Scheduled Time` 与 `Due Time`**：日常排期操作繁琐。
- **在界面暴露复杂三态状态名（如“随计划 / 明确无截止 / 显式截止”）**：增加理解负担；改为前端只呈现直觉的计划与截止两个槽位，内部用 `clearDue` 布尔值承接清除操作。
- **引入全量协作 CRDT**：超出个人待办需求，过早放大存储与实现复杂度。

## Consequences

- `packages/core` 对所有移动、导入与 `Proposal` 强制防环；具体展开/完成/排序与重复行为由 [`docs/SPEC.md`](../SPEC.md) 唯一定义。
- 排序、日期桶与提醒统一调用 `packages/core` 的截止时间解析辅助函数（`dueAt` → 若未设 `clearDue` 则 `scheduledEndAt ?? scheduledAt` → `null`），且仍与优先级完全正交。
