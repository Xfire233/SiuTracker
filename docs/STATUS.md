# SiuTracker 项目状态（STATUS）

> 跨会话续作入口。仅记录当前真实状态、环境前提与下一步动作；规格见 `docs/SPEC.md`，架构见 `docs/ARCHITECTURE.md`。

## 当前阶段

- **阶段**：M0 文档基建已完成并完成去臃肿瘦身，待启动 **M1（核心树与轻量 GTD）**。
- **业务代码**：尚未创建；当前目录尚未执行 `git init`。
- **未决设计问题**：无（M3 WebDAV 具体单一协议方案待进入 M3 前按 `ADR-0004` 二选一，不阻塞 M1 / M2）。

## 里程碑总览

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0：调研、Grilling 与文档基建 | `done` | 2026-12-10 完成调研、4 轮 grilling、UI/轻量栈选型与文档精简对齐 |
| M1：核心树与轻量 GTD | `next` | 初始化 `pnpm` Monorepo（`packages/core`、`apps/web`）；交付待办树、收集箱、优先级、排序、置顶、每日焦点、标签、PWA 离线冷启动与版本化 `.json` 备份恢复 |
| M2：多视图、完全自定义与常用功能 | `pending` | 动态看板、日历视图、三层 `View Config`（含可调导航栏/拖入 `Task`/常驻二级菜单）、重复待办、Markdown 安全预览、搜索筛选与快录 token |
| M3：WebDAV 同步、互通与 Android 端 | `pending` | 单一 WebDAV 同步方案与可选 E2EE、`apps/server` Go 单二进制宿主（含可选鉴权白名单反代）、ICS/JSON/CSV/MD、Capacitor Android APK（后台零 WebView、提醒、分享 `Activity`/小组件队列、日历读多写单） |
| M4：多通道自定义 LLM 辅助 | `pending` | `core` 工具契约与 `Proposal`、应用内自定义端点、MCP Server、CLI / 可选本地 HTTP API |

## 环境前提快照（2026-12-10）

- `git`: 2.54.0.windows.1
- `node`: 25.2.1（本机快照，非项目基线；M1 锁定受支持 LTS 与 `pnpm` 版本）
- `pnpm`: 10.26.1
- `bun`: 1.4.2
- `java`: 17.0.12 LTS（M3 若选用 Capacitor Android 9.x，需升级或配置 JDK 21）
- `rustc` / `cargo`: 1.92.0
- **`go`**：**未安装**（仅构建 M3 `apps/server` 单二进制前需安装，不阻塞 M1 / M2）
- **Android SDK**：本机已安装但未入 `PATH` / `ANDROID_HOME`（仅 M3 需要，通过 env 或忽略的 `apps/web/android/local.properties` 注入；本机路径见 `.local/ACTIVE_HANDOFF.md`）

## 下一步行动

1. 用户确认开工后，初始化 Git 与 `pnpm` workspace 骨架（`packages/core` + `apps/web` [Svelte 5 + Vite + `@m3e/web` + Dexie] + Vitest + 严格 TS + ESLint）。
2. 在 `AGENTS.md` 补齐真实可用的文件级校验命令表。
3. 实现 `packages/core` 的 M1 领域模型与纯逻辑（树操作与防环、`Effective Priority` 继承与显式 `none`、逐层排序+单节点覆盖、`Pin` 完成保留、跨天 `Daily Focus`、扁平 `Tag` 分组、`Inbox` 整支归类、版本化 `.json` 导出/恢复）及单元测试。
4. 实现 `apps/web` 的默认极简待办首页（可见行组合 `@m3e/web` 标准基础控件）、`Inbox` 双模式、可退出大纲键盘操作、拖拽+行菜单替代、`Zoom-in View`、Undo、回收站与 PWA 离线预缓存，并在浏览器实测验证。

## 风险与前置留意

- **`@m3e/web` 与 Shadow DOM**：单主维护者项目且基于 Shadow DOM；安装时需注意 peerDep（`lit ^3.3.0`、`tslib ^2.8.1`）并锁定精确版本，主待办树不强套 `<m3e-tree>`，M1 尽早验证拖拽与焦点行为。
- **Go / JDK 工具链**：M3 打包 `apps/server` 需安装 `go`，若 Capacitor Android 升至 9.x 需 JDK 21。
- **清洁借鉴边界**：参考 `Mindwtr`、`OpenTodo`、`organice` 时仅借鉴设计思路，不复制 `AGPL-3.0` 源码以保持 `MIT` 纯净。
