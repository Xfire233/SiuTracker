# SiuTracker 项目状态（STATUS）

> 跨会话续作入口。仅记录当前真实状态、环境前提与下一步动作；规格见 `docs/SPEC.md`，架构见 `docs/ARCHITECTURE.md`。

## 当前阶段

- **阶段**：**M4（多通道自定义 LLM 辅助：`core` 工具契约与 `Proposal`、应用内自定义端点、Node CLI / 可选 loopback HTTP API、stdio MCP Server）** 已实现，仅剩可选的 **M3c（Go 单二进制 `apps/server`，需先安装 `go`）**。
- **基线提交**：`5b19131`（M3b Capacitor Android 原生宿主）；`a24adab`（M3a WebDAV 同步与互通）；`4197bdc`（`ADR-0008` 冻结）；`3e5e389`（M2）；`cade7f1`（M1）；`fbe5694`（M0 文档基线）。
- **未决设计问题**：无（`ADR-0008` 已取代 `ADR-0004` 待决状态）。

## 里程碑总览

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0：调研、Grilling 与文档基建 | `done` | 2026-12-10 完成调研、4 轮 grilling、UI/轻量栈选型与文档精简对齐 |
| M1：核心树与轻量 GTD | `done` | 2026-12-10 交付 `pnpm` Monorepo（`packages/core`、`apps/web`），锁定 `@m3e/web@2.14.1`，含无限树、收集箱双模式、优先级继承/显式 `none`、逐层排序、置顶保留、今日焦点、标签分组、回收站、大纲态、Undo、PWA 离线冷启动与版本化 JSON 备份恢复 |
| M2：多视图、完全自定义与常用功能 | `done` | 2026-12-10 交付动态 4 维看板、月/周/日/议程日历（含无日期侧栏与 `due` 虚线标记）、三层 `ViewConfig`（独立桌面侧栏/移动底栏与拖入 `Task` 固定、常驻可定制二级菜单、多区块自定义页面、条目行字段显隐/排序与密度）、软删目标占位与回收站恢复自动接回、重复待办（含按计划/完成两口径与停止重复）、安全 AST Markdown 预览、全库正交搜索筛选、中文快录 token 解析、单次定时 Web 本地提醒与 `v2` JSON 备份（兼容恢复 `v1`） |
| M3：WebDAV 同步、互通与 Android 端 | `in_progress` | **M3a `done`**：`core` 每设备 WebDAV 同步（`ADR-0008`）、可选 `AES-256-GCM` E2EE、ICS/CSV/MD 与同步/冲突/互通 UI；**M3b `done`**：Capacitor `9.1.1` Android APK（OkHttp 原生 HTTP 绕 CORS、Keystore `AES-256-GCM` 凭据存储、Wi-Fi 检测、`AlarmManager` + 重启重建提醒、`CalendarContract` 读多写单、零后台 WebView `ACTION_SEND` 分享与桌面小组件队列、Auto Backup 排除）；**M3c `pending`**：`apps/server` Go 单二进制宿主（可选鉴权白名单反代） |
| M4：多通道自定义 LLM 辅助 | `done` | 2026-12-10 交付 `core` 统一读写工具契约与 `Proposal`（防环/枚举校验、`rev` 乐观过期阻断与重算、三场景最小上下文、OpenAI-compatible / Anthropic / Gemini 协议适配与脱敏）、Android Keystore `slot` 隔离（`ai` 与 `sync` 独立）、默认关闭且懒加载的应用内 AI 设置/助手 UI（单事务可撤销）、Node CLI（`apps/cli`）与可选 loopback + Bearer token 本地 HTTP API、以及零依赖 stdio JSON-RPC 2.0 MCP Server（`apps/mcp`） |

## 环境前提快照（2026-12-10）

- `git`: 2.54.0.windows.1
- `node`: 25.2.1（本机快照，非项目基线；M1 锁定受支持 LTS 与 `pnpm` 版本）
- `pnpm`: 10.26.1
- `bun`: 1.4.2
- `java`: 默认 `PATH` 为 `17.0.12 LTS`；Android Studio 自带 JBR `25.0.2` 用于 Capacitor `9.1.1` / Gradle 9 构建（路径见 `.local/ACTIVE_HANDOFF.md`）
- `rustc` / `cargo`: 1.92.0
- **`go`**：**未安装**（仅构建 M3 `apps/server` 单二进制前需安装，不阻塞 M1 / M2）
- **Android SDK**：本机已安装但未入 `PATH` / `ANDROID_HOME`（仅 M3 需要，通过 env 或忽略的 `apps/web/android/local.properties` 注入；本机路径见 `.local/ACTIVE_HANDOFF.md`）

## 下一步行动

1. 按需提交 **M4** 改动。
2. **M3c（可选）**：待本机安装 `go` 工具链后，交付 `apps/server` Go `embed.FS` 单二进制宿主与默认关闭的鉴权白名单 CORS 反代（透传 `PROPFIND`/`MKCOL`/`GET`/`PUT`/`DELETE` 与 `ETag`）。

## 风险与前置留意

- **`@m3e/web@2.14.1` 实测特性**：`M3eSnackbar.open` 将 `<m3e-snackbar>` 挂在 `document.body`（需通过 `apps/web/src/styles/app.css` 注入反色主题令牌）；`m3e-badge` 仅 `medium`/`large` 显示数字文本；移动端 5 项 `<m3e-nav-bar>` 需覆写 `--m3e-nav-bar-vertical-item-width`；`<m3e-nav-item>` 选中态通过 `syncSelected` action 同步。
- **Bundle 拆分**：`BoardView`、`CalendarView`、`SearchView`、`CustomPageView` 与 `AiAssistantDialog` 均通过缓存的动态 `import()` 按需加载，保持默认首页与关闭 AI 时的 chunk 精简。
- **Go / JDK 工具链**：打包 `apps/server`（M3c）需安装 `go`；构建 `apps/web/android`（Capacitor `9.1.1`）需 `JAVA_HOME` 指向 JDK 21+（如本机 JBR 25）。
- **清洁借鉴边界**：参考 `Mindwtr`、`OpenTodo`、`organice` 时仅借鉴设计思路，不复制 `AGPL-3.0` 源码以保持 `MIT` 纯净。
