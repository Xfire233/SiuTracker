# SiuTracker 系统架构

本文档定义工程结构、依赖方向、核心数据模型与平台边界。产品行为规则见 [`docs/SPEC.md`](./SPEC.md)，关键取舍见 [`docs/adr/`](./adr/)。

## 1. 目标 Monorepo 布局（M1 起按需创建）

```text
SiuTracker/
├── AGENTS.md
├── GLOSSARY.md
├── package.json                  # pnpm workspace 根配置（M1 创建）
├── pnpm-workspace.yaml           # M1 创建
├── packages/
│   └── core/                     # 零框架/零浏览器依赖：领域模型、纯逻辑、端口契约、同步合并、ICS、LLM 工具契约
├── apps/
│   ├── web/                      # Svelte 5 + Vite + @m3e/web + Dexie；M3 增加 android/ (Capacitor)
│   ├── server/                   # M3：Go embed.FS 极薄单二进制静态宿主（构建期拷入产物；含可选鉴权白名单反代）
│   ├── mcp/                      # M4：复用 core 的 MCP Server（默认 stdio，显式指定数据源）
│   └── cli/                      # M4：复用 core 的 CLI 与可选本地 HTTP API
└── docs/
    ├── SPEC.md
    ├── ARCHITECTURE.md
    ├── STATUS.md
    ├── CHANGELOG.md
    ├── adr/
    └── research/
```

## 2. 技术选型与依赖方向

| 层 | 选型 | 职责 |
| --- | --- | --- |
| 包管理与工具链 | `pnpm` workspace + 严格 TS + Vitest | M1 锁定受支持的 Node LTS 与 `pnpm` 版本；M3 按需补齐 Go 与对应 Capacitor Android 所需 JDK |
| 核心层 `packages/core` | 纯 TypeScript + Vitest | 数据 Schema、树变更与防环、`Effective Priority` 解析、排序/分组/看板/日历纯投影、`Recurrence` 与纯日期计算、快录解析、同步合并、ICS 映射、LLM 工具契约与 `Proposal` 校验 |
| UI 与 PWA `apps/web` | Svelte 5 + Vite + `@m3e/web`（锁定精确 `MIT` 版本）+ 原生 MD3 令牌/CSS Grid·Flex | 单套响应式界面（服务 Web/PWA 与 Android 前台 WebView）；无 VDOM、无 Zustand、无 Tailwind；严格按子路径 ESM 导入标准件（[ADR-0007](./adr/0007-svelte5-m3e-and-go-single-binary.md)） |
| 本地持久化 | IndexedDB（Dexie） | 经 `packages/core` 的 `StoragePort` 注入；Web/PWA 与 Capacitor Android 前台沿用同一 Dexie 存储，避免过早引入跨层原生库桥接 |
| 服务端单二进制 `apps/server`（M3） | Go + `embed.FS` | 构建期将 `apps/web/dist` 复制到包内目录（`embed.FS` 不支持 `../`），编出 `CGO_ENABLED=0` 单静态可执行文件；默认纯静态/SPA 服务，可选默认关闭的同源 CORS 反代 |
| Android 宿主（M3） | Capacitor + 轻量 Kotlin 插件 | **后台零 WebView**：原生 HTTP（绕过 CORS）、`CalendarContract` 读多写单、`AlarmManager` 本地提醒、桌面小组件与 `ACTION_SEND` 轻量原生 **`Activity`**（写入本地待合并队列，下次打开前台合入 Dexie）、系统安全存储 |
| 外部 AI 宿主（M4） | Node / TypeScript | `apps/mcp` 与 `apps/cli` 复用 `packages/core`，仅连显式本地文件副本或已配 WebDAV 仓 |

**依赖与安全边界**：
- `packages/core` 严禁导入 Svelte、DOM/`window`、`@m3e/web`、Dexie、Capacitor 或 Node 私有 I/O API；存储、时钟、UUID、HTTP、加解密、日历、提醒与密钥读写均经端口接口注入。
- 同一条业务不变量仅在 `packages/core` 维护唯一实现。
- 主待办树因需折叠卸载子树 DOM、行内编辑与拖拽，**不强套 `<m3e-tree>`**，由数据渲染可见行并组合标准展开按钮、复选框、菜单与 `@m3e/web/form-field` + 原生输入；`./calendar` 仅作日期选择输入，多视图排期由视图层基于标准件编排。
- Markdown 备注在渲染边界做 HTML 净化（禁止原始 HTML 与不安全协议链接）；动效遵循统一令牌并响应 `prefers-reduced-motion`。
- `MIT` 仅覆盖本仓自有源码，公开发布保留第三方依赖、字体与图标许可声明。

## 3. 核心概念数据模型

具体 TypeScript Schema 自 M1 起落入 `packages/core`：

### 3.1 `Task`
- 层级与顺序：`id`、`parentId: string | null`、`order: number`（同层同值按 `id` 字典序稳定决胜）。
- 内容与状态：`title`、`note: string`、`status: 'inbox' | 'active' | 'done'`、`completedAt: string | null`。
- 图标颜色：`iconColor?: string | null`，六位十六进制 `#RRGGBB`；缺省/`null` 使用中性默认色。与标题共用 `title` 字段组同步，进入无损备份、子树模板与 AI 工具契约。
- 优先级与聚焦：`priority: 'inherit' | 'none' | 'low' | 'medium' | 'high' | 'urgent'`、`isPinned: boolean`、`pinnedOrder: number | null`、`isFocused: boolean`、`focusedDate: string | null`（当地 `YYYY-MM-DD`）、`focusOrder: number | null`。
- 可选时间：`scheduledAt: string | null`、`scheduledEndAt: string | null`、`scheduledHasTime: boolean`、`dueAt: string | null`、`dueHasTime: boolean`、`clearDue?: boolean`（未另设 `dueAt` 且未置 `clearDue` 时，截止时间由 `core` 辅助函数默认取 `scheduledEndAt ?? scheduledAt`；用户点 `×` 清除截止时置 `clearDue = true` 且不动 `scheduledAt`；设置 `dueAt` 不反推 `scheduledAt`；纯日期存 `YYYY-MM-DD`，不经 UTC 午夜换算，带时刻默认当地墙上时间）。
- 重复与组织：`recurrence: RecurrenceRule | null`（含周期、锚点、月末原始锚定日与 `resetChildrenOnRepeat: boolean`，默认 `false`）、`tagIds: string[]`、`childSortOverride: SortSpec | null`。
- 外部日历关联：`syncToDeviceCalendar?: boolean`、`externalIcsUid?: string | null`、`externalIcsRecurrenceId?: string | null`。
- 同步基础字段：`createdAt`、`updatedAt`、`deletedAt: string | null`、`rev: number`（本机单调计数，用于 `Undo` 冲突拦截）；M3 按 [ADR-0008](./adr/0008-per-device-webdav-sync-protocol.md) 补充 `fieldClocks`（字段组单调 HLC 映射）及快照级 `vectorClock` / `tombstones`。

### 3.2 `Tag`
- `id`、`name`（去重归一化）、`color: string | null`、`order: number` 及通用时间戳 / `deletedAt` / `rev`。

### 3.3 `ViewConfig`（可同步配置）
- `rowDisplay`（行字段显隐/顺序、密度、优先级淡底色开关）、`theme`（`'light' | 'dark' | 'system'`，默认本机优先）、`themeColor`（Material 种子色，默认 `#2A6558`，与主题字段组同步）、`defaultSort`、`defaultHomeTarget`、`showCompleted`、`createDefaults`（默认新建落点、纯日期默认提醒时刻、常用快捷日期/计划时长预设）。
- `nav.desktop` 与 `nav.mobile`：独立槽位数组，元素为判别联合 `NavEntryRef`（`builtin-view` | `action` | `custom-page` | `tag` | `task` | `persistent-menu`）；校验器强制两端各有唯一不可删 `persistent-menu`。
- `menu`：两级分组结构，固定保留不可删的「编辑导航 / 菜单」与「恢复默认」系统入口。
- `customPages[]`：`id`、`title`、`icon`、`sections[]`（`source`、`filter`、`presentation`、`sort`、`rowDisplayOverride`）。
- 自定义时段、模板、隐藏空列与回收站清理周期随配置同步。日历订阅地址可能包含私密访问令牌，不进入 WebDAV 设备快照。

### 3.4 仅存本机的数据（禁止同步、普通导出与日志）
- `deviceId`、WebDAV 凭据、可选 E2EE 派生缓存、所有 LLM API Key（Web 端允许本机浏览器存储并首次提示风险，另提供「仅本次会话」开关；Android 存系统安全存储）。
- Android 设备日历 `taskId ↔ nativeEventId` 映射与已勾选只读外部日历 ID。
- 折叠展开态缓存、内存 Undo 栈、本地 `Conflict Record` 与 Android 原生分享/小组件待合并队列。
- 当前显示筛选（`TaskFilterSpec`）仅存会话内存；复用核心匹配规则，与当前视图/区块的数据范围取交集，不写入 `ViewConfig`。
- **Android 备份排除（M3）**：通过 Auto Backup 规则排除上述凭据、`deviceId` 与本机日历行号映射。

## 4. 关键平台与性能约束

- **性能与低常驻消耗（全阶段）**：
  - 本机保存以最近一次成功写入的快照为基准；待办、标签变更、显示设置、同步进度与原生操作回执在同一事务提交。其他窗口已提交更新时阻止旧快照覆盖；存储失败不确认原生队列、不发布未保存的修改。
  - 严格事件驱动，禁止常驻 `setInterval` 轮询；跨日 `Carried-over Focus` 仅注册指向当地次日 `00:00` 的单次定时器并监听 `visibilitychange`。
  - 折叠子树不挂载 DOM；`@m3e/web` 一律按组件子路径 ESM 导入（禁止全量 barrel import）。
  - 轻量指标以同一 Vite 生产构建下的默认首页实际压缩传输量与实机/浏览器交互响应为准，不拿 npm 解包体积代替。
- **Web / PWA（M1 起）**：安全上下文下以 Service Worker 预缓存 App Shell、脚本样式与按需图标（零在线字体/CDN 依赖），支持首次在线后断网冷启动。带内容哈希的静态产物启用预压缩与 `Cache-Control: immutable`，入口 HTML 与 SW 脚本保持可重新验证。
- **`apps/server` Go 反代安全边界（M3）**：可选 CORS 反代默认关闭；目标白名单仅限制可访问上游，**不代替访问鉴权**（公网部署须配合访问控制）；透传 `PROPFIND`（含 `Depth` 头）、`MKCOL`、`GET`、`PUT`、`DELETE`、条件头、`412` 与 `Access-Control-Expose-Headers: ETag`；认证头与请求/响应正文严禁写入日志。
- **WebDAV 同步（M3，[ADR-0008](./adr/0008-per-device-webdav-sync-protocol.md)）**：采用 `vault.json` + `devices/device-<deviceId>.json` 单一方案（直接 `PUT`，不走 `tmp+MOVE`），字段组 HLC 合并配合 `vectorClock` 抑制误报 `Conflict Record`、确定性移树断环与墓碑防复活；可选 `AES-256-GCM` + `PBKDF2-SHA256`（600,000 次，默认关闭）；任一高版本、错密、`vaultId` 失配或他端快照校验失败均整次 fail-closed。Android 保持 Dexie + 前台原生 HTTP 事件驱动同步（`8s` 写后防抖、切后台尽力 flush、`60s` 前台拉取冷却、`429`/`503` 退避），不做后台 `WorkManager` 同步。
- **Android 原生宿主（M3）**：SDK 通过环境变量 `ANDROID_HOME` 或忽略的 `apps/web/android/local.properties` 注入，使用 Gradle Wrapper。前台变更时刷新原生 `AlarmManager` 提醒（并监听重启恢复）；分享 `Activity` 与小组件仅追加轻量队列，下次打开前台合入 Dexie，不在 M0–M3 初版引入嵌入式 JS 引擎（确有强需求时另立 ADR）。
- **外部 LLM 宿主（M4）**：`apps/mcp` 优先 `stdio`；可选本地 HTTP API 默认关闭，仅绑定 loopback 并校验本地令牌。

## 5. 跨项目工程参考（非权威、零构建依赖）

同级 `Tsuyomi` 仓库（Kotlin/Compose 原生 Android 应用）仅作可选工程参考，与本仓无构建或协议依赖：可参照其平台无关契约分层与精简工程纪律（单一权威、改规则即删旧规则、最小失败面），以及 M3 编写 Android Kotlin 插件、Gradle 配置和 `adb` / 模拟器 / `uiautomator2` 调试实践。
