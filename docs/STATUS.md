# SiuTracker 项目状态（STATUS）

> 跨会话续作入口。仅记录当前真实状态、环境前提与下一步动作；规格见 `docs/SPEC.md`，架构见 `docs/ARCHITECTURE.md`。

## 当前阶段

- **阶段**：**M1（核心树与轻量 GTD）** 已实现并通过静态检查、单元测试、生产 PWA 构建与无头浏览器实测（含离线冷启动与 JSON 备份恢复），待按需提交后进入 **M2（多视图、完全自定义与常用功能）**。
- **基线提交**：`fbe5694`（M0 文档基线）；当前工作区包含 M1 完整交付。
- **未决设计问题**：无（M3 WebDAV 具体单一协议方案待进入 M3 前按 `ADR-0004` 二选一，不阻塞 M2）。

## 里程碑总览

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0：调研、Grilling 与文档基建 | `done` | 2026-12-10 完成调研、4 轮 grilling、UI/轻量栈选型与文档精简对齐 |
| M1：核心树与轻量 GTD | `done` | 2026-12-10 交付 `pnpm` Monorepo（`packages/core`、`apps/web`），锁定 `@m3e/web@2.14.1`，含无限树、收集箱双模式、优先级继承/显式 `none`、逐层排序、置顶保留、今日焦点、标签分组、回收站、大纲态、Undo、PWA 离线冷启动与版本化 JSON 备份恢复 |
| M2：多视图、完全自定义与常用功能 | `next` | 动态看板、日历视图、三层 `View Config`（含可调导航栏/拖入 `Task`/常驻二级菜单）、重复待办、Markdown 安全预览、搜索筛选与快录 token |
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

1. 启动 M2：在 `packages/core` 扩展 `ViewConfig` 三层配置、`Dynamic Board` 投影/拖拽落位、`Calendar` 投影、重复待办规则与中文快捷日期/属性 token 解析（默认写入 `Scheduled Time`）。
2. 在 `apps/web` 按次级入口接入动态看板、日历视图、可自定义导航与首页配置、Markdown 安全预览、搜索筛选与新建默认预设扩展（纯日期默认提醒时刻、常用快捷日期与时长）。

## 风险与前置留意

- **`@m3e/web@2.14.1` 实测特性**：`M3eSnackbar.open` 将 `<m3e-snackbar>` 挂在 `document.body`（需通过 `apps/web/src/styles/app.css` 注入反色主题令牌）；`m3e-badge` 仅 `medium`/`large` 显示数字文本；移动端 5 项 `<m3e-nav-bar>` 需覆写 `--m3e-nav-bar-vertical-item-width`；`<m3e-nav-item>` 选中态通过 `syncSelected` action 同步。
- **Bundle 体积**：当前生产主包 `848.76 kB`（gzip `197.38 kB`），M2 新增视图建议使用动态 `import()` 按需拆分。
- **Go / JDK 工具链**：M3 打包 `apps/server` 需安装 `go`，若 Capacitor Android 升至 9.x 需 JDK 21。
- **清洁借鉴边界**：参考 `Mindwtr`、`OpenTodo`、`organice` 时仅借鉴设计思路，不复制 `AGPL-3.0` 源码以保持 `MIT` 纯净。
