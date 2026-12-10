# 开源待办 / 日程 / 大纲候选项目调研

- **调研日期**：2026-12-10（数据通过 GitHub 主干源码树、文档、Issue 状态与仓库元信息核实）
- **评估结论**：不直接 Fork 重型或结构不兼容的开源仓，选择干净自建精简 `pnpm` Monorepo（详见 [`ADR-0001`](../adr/0001-greenfield-monorepo-over-forking.md)）。排除候选的决定性依据是**领域模型、同步架构、双端 UI 形态与许可证边界**，而非源码文件数量或 Stars 多少；仅清洁借鉴 **Mindwtr**、**OpenTodo** 与 **organice** 的公开产品及工程思路。

## 1. 重点短名单对比

| 项目 | Stars / 协议 / 最近推送 | 架构与技术栈 | 离线优先与同步 | 无限统一嵌套 | Web + Android 形态 | 收集箱 / 焦点 / 视图 | ICS 与设备日历 | 自定义 LLM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [dongdongbh/Mindwtr](https://github.com/dongdongbh/Mindwtr) | 2,569 · `AGPL-3.0` · 2026-12-09 | TS（Bun monorepo）：`packages/core`、`apps/desktop`(React/Tauri)、`apps/android-native`(Kotlin/Compose + QuickJS)、`apps/ios-native`(Swift/SwiftUI + JavaScriptCore)、`apps/cloud`、`apps/mcp-server` | 真本地优先（SQLite + JSON 同步）；原生 WebDAV（强制要求 RFC 强 ETag 与 `If-Match`/`If-None-Match`，不支持则 fail-closed）+ 可选 E2EE | 不支持。`Task` / `Project` / `Section` / `Area` 分离，`Task` 仅含扁平 `checklist` 与 `taskMode: 'task' \| 'list'` | 双端 UI 分裂。1.4.0 起 `apps/mobile`(RN) 冻结；桌面为 React/Tauri（另有 Web 部署），Android 为独立 Kotlin/Compose + QuickJS 运行共享 `core` | 标杆级 guided/quick 收集箱、Mind Sweep、每日焦点、看板、日历、Timeline、4 档优先级、层级标签、常驻 Menu 面板 | 核心有 ICS 解析与 `calendar-push-service.ts`；`android-native` 已有 `CalendarPushWrites.kt` / `HostCalendars.kt`，其 README 标注 Review 侧尚未读设备日历 | 内置 `openai` / `anthropic` / `gemini` provider、独立 `apps/mcp-server` 与桌面 Rust Local API |
| [super-productivity/super-productivity](https://github.com/super-productivity/super-productivity) | 24,500 · `MIT` · 2026-12-09 | TS（Angular + Capacitor + Electron + `packages/super-sync-server`） | 真本地优先；Operation-Log 同步；支持 WebDAV / Nextcloud / Dropbox / SuperSync(beta)，非强 ETag 或压缩修改 ETag 的 WebDAV 仅尽最大努力写前校验，无原子写保护 | 不支持核心多级嵌套。仅 1 层 `parentId`/`subTaskIds`：上游 `#643` 曾标 `currently not planned`（后因 stale 关闭）；`#4816` 关闭为 `#2657` 的重复项；`#2657` 于 2026-11 关闭为 `not planned` 后在 2026-12 重开以讨论默认禁用的可选树形插件，但维护者明确重申多层嵌套不在核心任务模型与默认视图范围内（亦非已交付方案） | 单套 UI：Angular Web + Capacitor Android/iOS | 有看板、Planner/日程、优先级、标签、`task-view-customizer`；无 Mindwtr 式分步收集箱 | 支持基础 CalDAV 与外部日历展示；Android 原生目录无系统日历读多写单桥接 | 无内置多协议 AI 助手，仅 Plugin API |
| [OpenTodoApp/OpenTodo](https://github.com/OpenTodoApp/OpenTodo) | 1,368 · `AGPL-3.0` · 2026-12-09 | TS（React 19 + Dexie + Yjs 富文本）+ Go 服务端（`modernc.org/sqlite` + `embed.FS`）+ Android 客户端 | 客户端有 IndexedDB 离线副本，但手机端连接其自有 Go 服务端（首启与实时同步依赖该服务端）；WebDAV 仅作定时备份，并非无服务端的跨端同步协议 | 部分支持。支持任意层级子任务（`Tab` 缩进、折叠、进度环），但仍区分 `Project` 与 `Task` | React Web PWA + Android 系统 WebView 壳（附可选 beta 原生列表页与原生提醒/小组件/分享） | Inbox 处理流、看板、日历/时间块、自定义行布局与保存视图（另含团队共享、习惯、番茄钟等） | 有 CalDAV 服务端点、外部日历同步/订阅与导入导出 | 标杆级三通道：应用内对话（`Proposal` 审核 + Undo）、MCP Server、CLI `ot` |
| [200ok-ch/organice](https://github.com/200ok-ch/organice) | 2,714 · `AGPL-3.0` · 2026-12-08 | JS（React 16 + Redux + Immutable + Parcel，无 TS 业务源码） | 真本地/纯前端直连 WebDAV / Dropbox / Forgejo / GitLab | 最贴近。Org 标题天然兼具待办与无限折叠子树 | 响应式 Web/PWA；含 Capacitor 依赖但仅建 `ios/`，无 Android 工程 | 标签、优先级、Agenda；无看板、无现代日历网格、无分步收集箱、无自定义页面 | 无 ICS 双向与 Android 设备日历 | 无 |

## 2. 已排查并排除的其它项目

| 类别 | 项目 | 关键元信息 | 排除原因 |
| --- | --- | --- | --- |
| 服务端优先 | `go-vikunja/vikunja` | 6,325★ · `AGPL-3.0` · Go · 2026-12-10 | 服务端优先，无纯客户端 WebDAV 实时同步 |
| 服务端优先 | `chrisvel/tududi` | 3,608★ · `MIT` · JS · 2026-12-10 | 服务端优先，无原生 Android，无 WebDAV 同步 |
| 服务端优先 | `donetick/donetick` | 2,815★ · `AGPL-3.0` · Go · 2026-12-03 | 偏向家务循环且服务端优先 |
| 缺关键端 | `tasks/tasks` | 5,861★ · `GPL-3.0` · Kotlin · 2026-12-10 | 仅 Android，无 Web 端（走 CalDAV） |
| 缺关键端 | `mhoeher/opentodolist` | 281★ · `GPL-3.0` · C++ · 2026-07-12 | 无 Web 客户端，Qt/QML 定制成本高 |
| 重型 PKM / 协作 | `logseq/logseq` | 45,842★ · `AGPL-3.0` · Clojure · 2026-12-10 | 重型知识库，ClojureScript 与 DB 图谱改造成本高 |
| 重型 PKM / 协作 | `laurent22/joplin` | 57,538★ · 见仓库 LICENSE · TS · 2026-12-10 | 重型笔记软件，背离极简待办定位 |
| 重型 PKM / 协作 | `AppFlowy-IO/AppFlowy` | 80,198★ · `AGPL-3.0` · Dart · 2026-12-07 | 重型 Notion 类协作平台 |
| 重型 PKM / 协作 | `toeverything/AFFiNE` | 82,701★ · 见仓库 LICENSE · TS · 2026-12-10 | 重型文档/白板协作平台 |
| 轻量但缺核心项 | `manuelernestog/weektodo` | 2,207★ · `GPL-3.0` · Vue · 2025-07-20 | 扁平子任务，无 WebDAV / Android / 看板 / LLM |
| 早期小仓 | `outlmd/outl`、`juev/lists`、`vocso-com/workbase`、`igrek51/todotree`、`liuchangchxy/dayspark`、`riyadmondol2006/Taskfern`、`xeroneon/calendarx` | 0–294★ | 生态/测试薄弱或缺少 Web / WebDAV / 核心视图 |

## 3. 清洁借鉴与许可证边界

- SiuTracker 采用 `MIT` 协议，**禁止直接复制** `Mindwtr`、`OpenTodo`、`organice` 等 `AGPL-3.0` / `GPL-3.0` 仓库的源代码文件；同时 `MIT` 仅覆盖自有源码，首次公开发布须在项目根放入带版权声明的 `MIT` 许可文本，并在分发产物中保留第三方依赖、字体与图标的许可声明。
- 允许清洁借鉴其公开文档与产品/工程思路：
  - **Mindwtr**：`Inbox` 双模式（快录 + 逐条卡片整理）、`Daily Focus` 概念、移动底栏常驻可展开菜单入口、WebDAV 探测与修订号/tombstone 合并思想；其原生端用 QuickJS / JavaScriptCore 托管共享 `core` 的模式可作架构存在性参考，但 SiuTracker 不提前选定具体无 WebView JS 运行时产品，留待 M3 实机测试后确定。
  - **OpenTodo**：应用内对话 `Proposal` 预览确认 + 一键撤销、与 MCP / CLI 共用底层能力的三通道 AI 交互模式。
  - **organice**：Org 大纲的折叠子树体验可作交互参考，但其产品形态并非所需的双端待办应用。
