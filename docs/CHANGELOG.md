# 变更与重要决策记录（CHANGELOG）

记录 SiuTracker 的重要需求变更、架构决策与阶段性交付。格式参考 Keep a Changelog，按倒序维护。

## [Unreleased]

### Added
- 交付 **M3a（WebDAV 每设备同步、可选 E2EE 与 ICS/CSV/MD 互通）**：
  - `packages/core`：在 `Task` 补充可选外部日历关联字段（`syncToDeviceCalendar`、`externalIcsUid`、`externalIcsRecurrenceId` 并接入 `backup.ts` 校验）；在 `ports.ts` 新增 `HttpPort` 与 `CryptoPort` 隔离接口；按 `ADR-0008` 新增 `hlc.ts`（单调 HLC 与确定性断环时钟）、`syncMerge.ts`（旁路差异记钟 `recordStateDelta`、15 字段组 `Task` / 4 字段组 `Tag` / 分槽 `ViewConfig` 与 `customPages[id]` HLC 合并、`vectorClock` 抑制误报 `ConflictRecord`、同名标签冲突后缀、孤儿升根与确定性移树断环、彻底删除永久墓碑及 90 天全端同步清理门槛、冲突败方恢复 `restoreConflictLoser`）、`webdavXml.ts`（命名空间无关 RFC 4918 `207` 解析并忽略非 `200` `propstat`）、`syncCrypto.ts`（纯 ES2022 UTF-8/Base64、键排序 `canonicalJson`、`vault.json` 校验与 AEAD `keyCheck`、明文 SHA-256 与密文 `AES-256-GCM` + `PBKDF2-SHA256` 600,000 次封包/解包，任意条目损坏 fail-closed）、`webdavSync.ts`（目录防误指检测、并发初始化复读校验、直接 `PUT` 不走 `tmp+MOVE`、空闲单次 `PROPFIND` 跳过未变更他端、任一他端坏包整次中止、换密/切换明密文全端合并重建 `vaultId`、`Retry-After` 与指数退避、旧设备合并移除与坏包强制移除）及 `interop.ts`（RFC 5545 `.ics` 折行展开、`VEVENT`/`VTODO` 解析、全天排他 `DTEND` 换算、`(UID, RECURRENCE-ID)` 去重、`RELATED-TO` 父子重建、异常/无日期 `VEVENT` 预览告警不编造日期，`.ics` `VTODO`/`VEVENT` 75 字节折行导出，UTF-8 BOM `.csv` 与层级 `.md` 归档导出）；补充 `packages/core/src/__tests__/m3a.test.ts`。
  - `apps/web`：新增 `webHttp.ts`（预留 M3b `setHttpPortOverride`）、`webCrypto.ts`、`syncStorage.ts`（本机 `deviceId`/设备名及本机/仅会话凭据隔离，预留 M3b `setCredentialStoreOverride`）、`syncController.svelte.ts`（单飞互斥、`8s` 写后防抖、切后台 `flush`、`60s` 前台拉取冷却、`429`/`503` 退避及 M3b `setWifiCheckOverride`）；接入 `db.ts`（沿用 `meta` 表存 `syncMeta`/`syncPeerCache`/`syncConflicts`）、`store.svelte.ts`（`commit` 旁路记钟、外部同步静默落库递增量 `rev`、旧 `.json` 备份恢复自动断开同步绑定）与 `App.svelte`（`visibilitychange` / `pagehide` / `online` 钩子）；新增 `SyncSettingsSection.svelte`（绑定检测、双端非空首次绑定三选一弹窗、仅会话解锁、仅 Wi-Fi 开关、旧设备列表与合并/强制移除、换密/开关加密重建弹窗与 `ConflictRecord` 逐条恢复/忽略）并在 `SettingsView.svelte` 接入 `.ics` 预览导入与 `.ics` / `.csv` / `.md` 导出。
- 冻结 **M3 WebDAV 同步方案**（新增 `docs/adr/0008-per-device-webdav-sync-protocol.md`，取代 `ADR-0004` 待决态）并同步 `docs/SPEC.md`、`docs/ARCHITECTURE.md`、`docs/STATUS.md`：
  - 明确产品以 **Android 本地优先**为主力端、Web / PWA 为伴侣端，M3 按 **M3a（同步/E2EE/互通核心与 UI）→ M3b（Capacitor Android APK 原生插件）→ M3c（可选 Go 单二进制 `apps/server`）** 推进。
  - 锁定每设备独立状态文件布局（`vault.json` + `devices/device-<deviceId>.json`，直接 `PUT` 不走 `tmp+MOVE`）、字段组单调 HLC 合并 + `vectorClock` 真冲突判定与 `Conflict Record`、确定性移树断环、彻底删除墓碑及全端覆盖 90 天清理门槛、任一他端坏包/错密/高版本/非空无 `vault.json` 目录整次 fail-closed、双端非空首次绑定弹窗三选一（默认双向合并）、可选 `AES-256-GCM` + `PBKDF2-SHA256`（600,000 次，切换或轮换口令时全端合并并重建 `vaultId`），以及 Android 前台原生 HTTP 事件驱动同步与抗限流节流策略。
- 交付 **M2（多视图、完全自定义与常用功能）**：
  - `packages/core`：新增 `ViewConfig` 三层配置与校验/迁移（`rowDisplay`、`createDefaults`、桌面/移动独立导航槽位、分组式常驻二级菜单、多区块 `CustomPageConfig`、`defaultHomeTarget`，以及含底线恢复入口保障的增删改查与软删引用状态解析 `resolveNavEntryTarget` / `resolveSectionSource`）；新增 `recurrence`（日/周/月月末顺延/年重复、`by-schedule` 与 `by-completion` 双口径、保 `scheduledAt`–`dueAt` 偏移与可选重置直接子项、`stopRecurrence`）；新增纯规则中文快录 token 解析器 `quickParse`（`@今天/@明天/@后天/@下周X/@M月D日/@YYYY-MM-DD HH:mm`、`!高` 等、`#标签`，日期默认写入 `scheduledAt` 且提供 token 预览元数据）；新增零外部依赖 XSS 安全 Markdown AST 解析器 `markdown`（仅放行 `http:`/`https:`/`mailto:` 链接，无 HTML 直出）；新增 `search` 全库正交筛选与区块上下文继承推导、`board` 4 维动态看板投影（`priority` / `tag` / `due-bucket` / `parent`）与拖拽落位语义（含多天截止桶 `NEEDS_DATE_PICK` 提示信号）、`calendar` 月/周/日/议程投影（`scheduledAt` 主日程 + 跨日 `due` 虚线标记 + 无日期侧栏与拖放改期）、`reminders` 事件驱动下一触发时刻计算与到期检索（纯日期仅在配置 `defaultDateReminderTime` 时触发）；备份快照升级至 `schemaVersion: 2`（含 `viewConfig`、`recurrence` 与 `customPages` 计数）并保持 `v1` 快照只读兼容恢复。
  - `apps/web`：升级 Dexie 本地持久化（v2 `viewConfig` 兼容迁移与本机通知偏好）与 `WebReminderScheduler`（单次 `setTimeout` + `visibilitychange` 重算，空闲零轮询）；升级 `QuickAdd`（实时 token 解析预览芯片）、`TaskRow`（密度档位、可配置字段显隐与顺序、备注单行摘要、跨列移动菜单替代与向导航栏拖拽固定）与 `TaskDetailDialog`（计划起止与快捷时长预设、独立 `due` 与静默 `clearDue`、重复规则编辑器与编辑/分栏/预览安全 `MarkdownView`）；按需动态 `import()` 接入 `BoardView`、`CalendarView`、`SearchView` 与 `CustomPageView`（含多区块编辑器）；新增 `PersistentMenuDialog`（分组快捷入口 + 不可删底线「导航/菜单编辑」「设置」「恢复默认」）、`NavEditorDialog`（桌面侧栏、移动底栏与二级菜单独立定制，支持清空后仍由底线常驻入口恢复）、`DeletedTargetView`（软删占位与一键移除引用，回收站恢复后原入口自动接回）与扩展 `SettingsView`（密度、行字段显隐排序、默认首页、快捷日期/时长/纯日期默认提醒时刻、Web 通知权限开关与 `v2`/`v1` JSON 备份恢复）。
- 交付 **M1（核心树与轻量 GTD）**：
  - 初始化 Git 仓库与 `pnpm` Monorepo（`MIT` `LICENSE`、`.gitattributes`、严格 `tsconfig.base.json`、ESLint 扁平配置及 `packages/core` 零外部依赖隔离）。
  - `packages/core`：实现单一递归 `Task` 树、防环移动与缩进升级、`Effective Priority` 继承与显式 `none` 阻断、`Scheduled Time` 默认作截止与内部 `clearDue`、纯日期本地口径、逐层排序与单节点覆写（自动排序禁普通同层手挪、置顶项可随时手排且完成保留恢复）、跨天 `Daily Focus` 与延期待办清理、扁平 `Tag` 管理与多标签分组、可见行投影（折叠分支零节点输出、隐藏已完成时保留活跃后代上下文父行且不重复计数）、`Inbox` 整支归类（不重开已完成子项）与最近目标记录、软删除/同批次恢复与孤儿升根/彻底删除、缩进多行粘贴拆树解析、按 `rev` 检冲突的撤销与 `v1` JSON 快照导出/预览/恢复。
  - `apps/web`：基于 Svelte 5 + Vite 8 + `@m3e/web@2.14.1`（按组件子路径导入，离线内联 Material Symbols SVG 路径，零 CDN / 零原生 `<button>`）+ Dexie IndexedDB + `vite-plugin-pwa` 离线预缓存，交付极简待办首页双区（可选折叠「今日焦点」+ 无限嵌套树）、行内编辑与连续录入（含属性锁定与多行粘贴拆树弹窗）、尾项完成 Snackbar 一键「完成父项」、拖拽与全套行菜单替代、可显式进出的键盘大纲态、`Zoom-in View` 面包屑、收集箱双模式（列表原地建子项 + 逐条整理与最近常用目标芯片）、标签分组页、回收站、主题/整行优先级底纹/默认新建落点与带计数预览和版本校验的 JSON 备份恢复。
- 完成开源待办/日程/大纲项目调研（`docs/research/oss-candidates.md`）与 Web 端 MD3 / Material 3 Expressive 轻量栈调研（`docs/research/ui-stack.md`）。
- 完成 4 轮需求与架构 grilling，确立 `docs/SPEC.md`、`docs/ARCHITECTURE.md`、`GLOSSARY.md`、`AGENTS.md`、`docs/STATUS.md`、`.gitignore` 与 `.local/ACTIVE_HANDOFF.md`。
- 新增 `docs/adr/0001–0007` 记录核心架构决策（自建 `pnpm` Monorepo、单一递归 `Task` 树、优先级继承与显式 `none`、WebDAV 同步边界、Android 日历读多写单、多通道 LLM 与 `Proposal`、Svelte 5 + `@m3e/web` + Go `embed.FS` 单二进制）。
- 在 `docs/SPEC.md` 1.1 确立 MD3 / Material 3 Expressive 设计前提（标准件优先/不自绘基础控件、克制动效与 `prefers-reduced-motion`、零冗余说明、WYSIWYG、基本可达性底线与零自定义极简待办基准）。

### Changed
- 产品定位收敛为「本地优先、高自由度的极简个人待办（GTD）软件」，明确排除项目管理与重型日历复杂度；优先级与日期严格正交。
- 前端栈由初版未落地的 React 19 + Tailwind + Zustand 调整为 Svelte 5 + Vite + `@m3e/web`（`MIT`）+ 原生 MD3 令牌/CSS Grid·Flex；服务端可选 CORS 反代收编为 `apps/server`（Go `embed.FS` 单二进制）。
- 复核并精简此前一轮过度设计扩写：
  - **回退**：移除 Android 原生事务库桥接与嵌入式无 WebView JS 运行时要求（退回 Dexie + 后台原生 `AlarmManager` / 轻量分享与小组件队列待前台合并）；取消 WebDAV 双协议不可变批次日志提前锁定（推迟至 M3 敲定单一方案）；去掉界面暴露的复杂三态截止术语；Web 端 LLM API Key 恢复允许本机浏览器存储（首次明示风险）+ 可选「仅本次会话」。
  - **保留**：主树按可见行组合标准件而不强套 `<m3e-tree>`、`ACTION_SEND` 使用轻量 `Activity`、Go `embed.FS` 构建期复制产物、反代白名单须配访问鉴权与 `ETag` 暴露、隐藏已完成保留活跃后代父行、`Inbox` 整支归类不重开 `done` 子项、`Pin` 完成保留恢复、自动排序禁普通同层手挪、看板/软删占位边界、外部 MCP/CLI 显式开写后可执行（无浏览器实时 IDB 桥），以及 M1 前移 PWA 离线冷启动与版本化 `.json` 备份恢复。
  - 消除 `SPEC` / `ARCHITECTURE` / `ADR` / `GLOSSARY` 重复表述，净化 `GLOSSARY.md` 中的协议与实现细节。
- 明确极简时间默认值：填写 `Scheduled Time` 且未另设 `Due Time` 时默认将其当作截止时间（时段取结束时刻），点 `×` 清除时以内部 `clearDue` 静默屏蔽回退且不动计划时间；增补 7 项低摩擦输入 UX 规格（上下文新建自动带入、连续录入与「记住上一条属性」锁定、多行/缩进列表粘贴一键拆树、新建默认预设、收集箱整理最近目标芯片一键归类、行内零弹窗微调与尾项完成 Snackbar 一键完成父项、常用中文快捷日期词且默认写 `Scheduled Time`）。

### Removed
- 移除已过时且含冲突建议的 `docs/research/decision-stack-audit.md`（有效结论已吸收到对应权威文档）。
