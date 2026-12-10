# SiuTracker 项目状态（STATUS）

> 跨会话续作入口。仅记录当前真实状态、环境前提与下一步动作；规格见 `docs/SPEC.md`，架构见 `docs/ARCHITECTURE.md`。

## 当前阶段

- **阶段**：**M3a（WebDAV 同步、可选 E2EE 与 ICS/CSV/MD 互通）** 已实现，待按需提交后按 **Android 本地优先**进入 **M3b（Capacitor Android APK 原生宿主）** → **M3c（可选 Go 单二进制 `apps/server`）**。
- **基线提交**：`4197bdc`（`ADR-0008` 冻结）；`3e5e389`（M2）；`cade7f1`（M1）；`fbe5694`（M0 文档基线）。
- **未决设计问题**：无（`ADR-0008` 已取代 `ADR-0004` 待决状态）。

## 里程碑总览

| 里程碑 | 状态 | 说明 |
| --- | --- | --- |
| M0：调研、Grilling 与文档基建 | `done` | 2026-12-10 完成调研、4 轮 grilling、UI/轻量栈选型与文档精简对齐 |
| M1：核心树与轻量 GTD | `done` | 2026-12-10 交付 `pnpm` Monorepo（`packages/core`、`apps/web`），锁定 `@m3e/web@2.14.1`，含无限树、收集箱双模式、优先级继承/显式 `none`、逐层排序、置顶保留、今日焦点、标签分组、回收站、大纲态、Undo、PWA 离线冷启动与版本化 JSON 备份恢复 |
| M2：多视图、完全自定义与常用功能 | `done` | 2026-12-10 交付动态 4 维看板、月/周/日/议程日历（含无日期侧栏与 `due` 虚线标记）、三层 `ViewConfig`（独立桌面侧栏/移动底栏与拖入 `Task` 固定、常驻可定制二级菜单、多区块自定义页面、条目行字段显隐/排序与密度）、软删目标占位与回收站恢复自动接回、重复待办（含按计划/完成两口径与停止重复）、安全 AST Markdown 预览、全库正交搜索筛选、中文快录 token 解析、单次定时 Web 本地提醒与 `v2` JSON 备份（兼容恢复 `v1`） |
| M3：WebDAV 同步、互通与 Android 端 | `in_progress` | **M3a `done`**：`core` 每设备 WebDAV 同步（`ADR-0008`）、可选 `AES-256-GCM` E2EE、ICS/CSV/MD 与同步/冲突/互通 UI；**M3b `next`**：Capacitor Android APK（原生 HTTP、Keystore、`AlarmManager`、日历读多写单、分享 `Activity`/小组件队列）；**M3c `pending`**：`apps/server` Go 单二进制宿主（可选鉴权白名单反代） |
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

1. **M3b**：初始化 Capacitor Android 宿主并接入 `setHttpPortOverride`（原生 HTTP 绕 CORS）、`setCredentialStoreOverride`（Android Keystore 安全存储 + Auto Backup 排除）与 `setWifiCheckOverride`（仅 Wi-Fi 开关），补齐 `AlarmManager` 提醒、`CalendarContract` 读多写单、`ACTION_SEND` 轻量分享 `Activity` 与桌面小组件待合并队列，打通离线 APK 构建与实机/模拟器实测（若选用 Capacitor Android 9.x 需先配置 JDK 21）。
2. **M3c**：待本机安装 `go` 工具链后，交付 `apps/server` Go `embed.FS` 单二进制宿主与默认关闭的鉴权白名单 CORS 反代（透传 `PROPFIND`/`MKCOL`/`GET`/`PUT`/`DELETE` 与 `ETag`）。

## 风险与前置留意

- **`@m3e/web@2.14.1` 实测特性**：`M3eSnackbar.open` 将 `<m3e-snackbar>` 挂在 `document.body`（需通过 `apps/web/src/styles/app.css` 注入反色主题令牌）；`m3e-badge` 仅 `medium`/`large` 显示数字文本；移动端 5 项 `<m3e-nav-bar>` 需覆写 `--m3e-nav-bar-vertical-item-width`；`<m3e-nav-item>` 选中态通过 `syncSelected` action 同步。
- **Bundle 拆分**：`BoardView`、`CalendarView`、`SearchView` 与 `CustomPageView` 已在 `App.svelte` 通过缓存的动态 `import()` 按需加载，保持默认首页 chunk 精简。
- **Go / JDK 工具链**：M3 打包 `apps/server` 需安装 `go`，若 Capacitor Android 升至 9.x 需 JDK 21。
- **清洁借鉴边界**：参考 `Mindwtr`、`OpenTodo`、`organice` 时仅借鉴设计思路，不复制 `AGPL-3.0` 源码以保持 `MIT` 纯净。
