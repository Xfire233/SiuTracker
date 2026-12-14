# SiuTracker

SiuTracker 是一个本地优先、高自由度的极简个人待办（GTD）应用。本词表仅定义项目专属领域术语及其英文规范标识符，不包含技术实现细节。

## 核心待办与层级

**Task（待办）**:
系统内唯一的内容单元；默认是单条可执行待办，在详情中显式开启「清单」（`isList`）后可容纳子级 `Task` 并作为移动与看板分组目标。
_Avoid_: 日程、事件、Event、项目、Project、文件夹、Folder、子任务、Subtask、清单项、Checklist item

**Persistent List（持久清单）**:
在已声明清单（`isList`）之上进一步开启「不可完成」（`nonCompletable`）标记的 `Task`，用于承载长期存在的分组（如「工作」「生活」「购物清单」），不提供完成勾选、每日焦点与重复规则，但仍可自由嵌套、排序与附加备注。
_Avoid_: 独立文件夹实体、Notebook、Project 类型

**Root Task（根待办）**:
位于主树顶层、没有父级 `Task` 的 `Task`。
_Avoid_: 顶级项目、笔记本、空间、Space、Area

**Subtree（子树）**:
某个 `Task` 连同其全部后代 `Task` 构成的层级集合。
_Avoid_: 项目树、任务组、文件夹内容

**Zoom-in View（聚焦节点视图）**:
以任意单个 `Task` 作为临时页面根节点进入的局部视图，用于深层嵌套时的专注查看。
_Avoid_: 项目详情页、子列表页

## 状态与时间

**Status（状态）**:
每条 `Task` 所处的生命周期位置，仅含收集箱（`inbox`）、活跃（`active`）、已完成（`done`）和已放弃/不再做（`abandoned`）。
_Avoid_: 阶段、Stage、泳道状态、Column

**Inbox（收集箱）**:
用于快速记录尚未归类的 `Task`（及当场拆出的列表）的暂存区域。
_Avoid_: 草稿箱、Backlog、未分类列表

**Inbox Processing（收集箱整理）**:
将 `Inbox` 中的条目补充属性、移入主树并转为活跃态（或完成、删除）的过程。
_Avoid_: 清零向导、Triage 弹窗

**Due Time（截止时间）**:
`Task` 期望或必须完成的可选日期或具体时刻；未另设（且未手动清除）时默认沿用已填的 `Scheduled Time`，与优先级相互独立。
_Avoid_: 计划时间、提醒时间、Effective Due Time

**Scheduled Time（计划时间）**:
用户安排着手处理某条 `Task` 的可选日期或时段；仅设 `Due Time` 不会反推本项。
_Avoid_: 截止日、会议时段

**Recurrence（重复规则）**:
描述周期性 `Task` 完成后如何推算下一次时间的规则。
_Avoid_: 习惯、Habit、打卡

## 优先级、组织与聚焦

**Explicit Priority（显式优先级）**:
直接记录在单条 `Task` 上的优先级选择，含「继承祖先」「显式无」以及低、中、高、紧急。
_Avoid_: 默认优先级、继承优先级

**Effective Priority（有效优先级）**:
结合自身 `Explicit Priority` 与祖先链继承关系得出的最终优先级。
_Avoid_: 显示优先级、实际等级

**Pin（置顶）**:
将 `Task` 锁定在所属父层未完成区顶部的局部标记。
_Avoid_: 焦点、星标、全局置顶

**Daily Focus（每日焦点）**:
跨任意层级手动挑选并汇总到当日执行清单中的关注标记。
_Avoid_: 置顶、今日到期、自动清空列表

**Carried-over Focus（延续焦点）**:
前一日及更早加入 `Daily Focus`、跨天后仍未完成而被保留的 `Task`。
_Avoid_: 逾期任务、Overdue

**Tag（标签）**:
可多选挂载到 `Task` 上的扁平分类标记。
_Avoid_: Context、情境、分类目录、文件夹

## 视图与自定义

**Plain Mode（平铺模式）**:
将当前清单范围内各条分支的末级待办并列展示、逐条标明来源清单的视图。末级待办是没有未删除子项且可完成的 `Task`，与是否展开或设为焦点无关。
_Avoid_: 全部展开、今日焦点、展开至底层

**Dynamic Board（动态看板）**:
按优先级、标签、日期桶或指定父 `Task` 直接子级动态分列的看板视角，本身不是独立数据实体。
_Avoid_: 独立看板、Board 实体、工作流看板

**Custom Page（自定义页面）**:
由用户新建、组合一个或多个 `Page Section` 构成的个性化页面。
_Avoid_: 仪表盘、Dashboard、Smart Project

**Page Section（页面区块）**:
`Custom Page` 内独立配置数据范围、筛选、展示形态与排序的内容块。
_Avoid_: 卡片、小组件、面板

**Navigation Bar（导航栏）**:
主界面的可定制快捷切换与动作栏，可自由放置内置视图、快捷动作、`Custom Page`、`Tag` 及任意 `Task`。
_Avoid_: 固定 Tab 栏

**Persistent Menu（常驻菜单）**:
固定保留在 `Navigation Bar` 上、不可删除的兜底二级菜单入口。
_Avoid_: 更多弹窗、设置页

**View Config（视图配置）**:
记录行字段显隐、列表密度、`Navigation Bar`、`Persistent Menu` 与 `Custom Page` 的界面配置集合。
_Avoid_: 偏好缓存

## 同步、外部日历与 AI 辅助

**Deleted Task（已删除待办）**:
暂存于回收站、在彻底清除前可恢复的 `Task`。
_Avoid_: 归档任务、Archived

**Conflict Record（冲突记录）**:
多端并发修改同一条目的同一内容并完成决胜后，保留下来的被覆盖版本。
_Avoid_: 同步报错、覆盖日志

**Managed Calendar（托管系统日历）**:
设备日历中由本应用专门维护、用于单向承接推送 `Task` 的独立日历。
_Avoid_: 主日历同步、双向日历

**Proposal（变更提案）**:
自定义 LLM 在修改用户数据前生成、待用户确认的变更清单。
_Avoid_: AI 自动修改、草稿任务
