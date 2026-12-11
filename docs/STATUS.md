# SiuTracker 项目状态（STATUS）

> 跨会话续作入口。仅记录当前真实状态、环境前提与下一步动作；规格见 `docs/SPEC.md`，架构见 `docs/ARCHITECTURE.md`。

## 当前阶段

- **阶段**：所有规划里程碑 **M0–M4（含 M3c `apps/server` Go `embed.FS` 单二进制宿主）** 均已完成；本轮 11 项界面与交互改进已实现并完成 API 35 AVD 验收，功能变更见 [`CHANGELOG.md` 的 Unreleased](./CHANGELOG.md#unreleased)。
- **当前基线**：基于 `dca6faa` 的 11 项界面改进与模糊时段配置已集成回 `main`；独立工作树 `SiuTracker-ui-polish` 暂保留。Android 版本推进至 `1.1`（`versionCode = 2`）。
- **未决设计问题**：无（`ADR-0008` 已取代 `ADR-0004` 待决状态）。
- **本轮验证（2026-12-11）**：7 个相关核心测试文件共 74 项通过；CLI / HTTP / MCP 外部集成 8 项通过；core / web / CLI / MCP 类型检查与改动范围 ESLint 通过；Web / Node 生产构建、Capacitor 同步与 Android `assembleDebug` 通过。AVD 实测覆盖 11 项功能、375px 窄屏、横屏、亮暗/系统主题、减少动态效果、菜单上下边界与真实触摸手势；补充浏览器大字号检查已通过。截图及本机环境信息见本工作树 `.local/`。

## 里程碑总览

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0：调研、Grilling 与文档基建 | `done` | 2026-12-10 完成调研、4 轮 grilling、UI/轻量栈选型与文档精简对齐 |
| M1：核心树与轻量 GTD | `done` | 2026-12-10 交付 `pnpm` Monorepo（`packages/core`、`apps/web`），锁定 `@m3e/web@2.14.1`，含无限树、收集箱双模式、优先级继承/显式 `none`、逐层排序、置顶保留、今日焦点、标签分组、回收站、大纲态、Undo、PWA 离线冷启动与版本化 JSON 备份恢复 |
| M2：多视图、完全自定义与常用功能 | `done` | 2026-12-10 交付动态 4 维看板、月/周/日/议程日历（含无日期侧栏与 `due` 虚线标记）、三层 `ViewConfig`（独立桌面侧栏/移动底栏与拖入 `Task` 固定、常驻可定制二级菜单、多区块自定义页面、条目行字段显隐/排序与密度）、软删目标占位与回收站恢复自动接回、重复待办（含按计划/完成两口径与停止重复）、安全 AST Markdown 预览、全库正交搜索筛选、中文快录 token 解析、单次定时 Web 本地提醒与 `v2` JSON 备份（兼容恢复 `v1`） |
| M3：WebDAV 同步、互通与 Android 端 | `done` | 2026-12-10 交付：**M3a** `core` 每设备 WebDAV 同步（`ADR-0008`）、可选 `AES-256-GCM` E2EE、ICS/CSV/MD 与同步/冲突/互通 UI；**M3b** Capacitor `9.1.1` Android APK（OkHttp 原生 HTTP 绕 CORS、Keystore `AES-256-GCM` 凭据存储、Wi-Fi 检测、`AlarmManager` + 重启重建提醒、`CalendarContract` 读多写单、零后台 WebView `ACTION_SEND` 分享与桌面小组件队列、Auto Backup 排除）；**M3c** `apps/server` 零依赖 Go `embed.FS` `CGO_ENABLED=0` 单二进制宿主（静态/PWA 缓存策略 + 默认关闭的鉴权白名单 WebDAV 反代与 `207` `<href>` 重写） |
| M4：多通道自定义 LLM 辅助 | `done` | 2026-12-10 交付 `core` 统一读写工具契约与 `Proposal`（防环/枚举校验、`rev` 乐观过期阻断与重算、三场景最小上下文、OpenAI-compatible / Anthropic / Gemini 协议适配与脱敏）、Android Keystore `slot` 隔离（`ai` 与 `sync` 独立）、默认关闭且懒加载的应用内 AI 设置/助手 UI（单事务可撤销）、Node CLI（`apps/cli`）与可选 loopback + Bearer token 本地 HTTP API、以及零依赖 stdio JSON-RPC 2.0 MCP Server（`apps/mcp`） |

## 环境前提快照（2026-12-10）

- `git`: 2.54.0.windows.1
- `node`: 25.2.1（本机快照，非项目基线；M1 锁定受支持 LTS 与 `pnpm` 版本）
- `pnpm`: 10.26.1
- `bun`: 1.4.2
- `java`: 默认 `PATH` 为 `17.0.12 LTS`；Android Studio 自带 JBR `25.0.2` 用于 Capacitor `9.1.1` / Gradle 9 构建（路径见 `.local/ACTIVE_HANDOFF.md`）
- `rustc` / `cargo`: 1.92.0
- `go`: `1.27.5 windows/amd64`（用户级安装并写入用户 `PATH`，路径见 `.local/ACTIVE_HANDOFF.md`）
- **Android SDK**：本机已安装但未入 `PATH` / `ANDROID_HOME`（仅 M3 需要，通过 env 或忽略的 `apps/web/android/local.properties` 注入；本机路径见 `.local/ACTIVE_HANDOFF.md`）

## 下一步行动

1. 后续按需收集手机端使用反馈；本机 APK、安装记录与签名环境见 `.local/ACTIVE_HANDOFF.md`。
2. 构建仍报告 Vite 大 chunk 与 Gradle 弃用提示，均未阻断构建；不在本轮界面改进中调整打包策略。

## 风险与前置留意

- **`@m3e/web@2.14.1` 实测特性**：`M3eSnackbar.open` 将 `<m3e-snackbar>` 挂在 `document.body`；应用将 `<m3e-theme>` 直接挂在 body 下，以组件生成的全局色彩令牌统一页面与 Snackbar。`m3e-badge` 仅 `medium`/`large` 显示数字文本；移动端导航需覆写 `--m3e-nav-bar-vertical-item-width`；`<m3e-nav-item>` 选中态通过 `syncSelected` action 同步。
- **Bundle 拆分**：`BoardView`、`CalendarView`、`SearchView`、`CustomPageView` 与 `AiAssistantDialog` 均通过缓存的动态 `import()` 按需加载，保持默认首页与关闭 AI 时的 chunk 精简。
- **Go / JDK 工具链**：构建 `apps/server`（M3c）需 Go 1.24+；构建 `apps/web/android`（Capacitor `9.1.1`）需 `JAVA_HOME` 指向 JDK 21+（如本机 JBR 25）。
- **侧载签名**：覆盖安装须保持手机现有签名身份。本机测试版延用既有调试证书签署 Release 构建，不等同于应用商店正式发行签名；密钥与 APK 均不入库。
- **清洁借鉴边界**：参考 `Mindwtr`、`OpenTodo`、`organice` 时仅借鉴设计思路，不复制 `AGPL-3.0` 源码以保持 `MIT` 纯净。
