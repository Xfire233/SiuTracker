# 变更与重要决策记录（CHANGELOG）

记录 SiuTracker 的重要需求变更、架构决策与阶段性交付。格式参考 Keep a Changelog，按倒序维护。

## [Unreleased]

## [1.4] - 2026-12-14

Android 侧载版 `1.4`（`versionCode = 5`）沿用 `1.3` 的签名轮换方案。[下载 APK](https://github.com/Xfire233/SiuTracker/releases/tag/v1.4)。

### 修复与体验改进
- 平铺时，符合筛选条件的焦点待办带星标，排在普通待办前。两组分别按选定方式排序，不重复显示焦点。
- 「树状 / 平铺」切换、排序和筛选放在清单标题右侧，不再单独占一行。筛选收起后仍能看到生效的条件和数量，可一键清除。

## [1.3] - 2026-12-14

Android 侧载版 `1.3`（`versionCode = 4`）首次通过 [GitHub Releases](https://github.com/Xfire233/SiuTracker/releases/tag/v1.3) 分发。升级前建议先导出 JSON 备份。

### 新增
- 清单可一键「平铺」，直接查看所有分支的末级待办和来源路径。各清单独立记住平铺筛选与排序，切回原来的层级时不改变展开状态和焦点。
- 自定义页面可先看模板效果，再按区块调整来源、条件和展示方式。实时预览列出匹配数量和实际待办，保存前可取消。

### 修复
- 四象限默认分别归类父项和子项。明天截止、优先级为中的待办即使带子项也进入「紧急不重要」。已有四象限可一键改为包含父项，不必替换区块。

## [1.2] - 2026-12-12

Android 侧载版 `1.2`（`versionCode = 3`）沿用 `1.1` 的包名和签名，可直接覆盖安装。

### 修复与体验改进
- 录入与整理：快录沿用当前清单、收集箱或标签，确认拆分后保留原有草稿；返回、取消与中文输入不再误提交。筛选下只整理符合条件的收集箱待办、只移除符合条件的焦点。批量移动保留子树和目标范围。
- 数据保护：修复连续撤销、重复推进、跨批次恢复和过期清理。恢复默认布局不会重置回收站清理周期、快录或自定义时段。存储失败提示重试或备份，其他窗口已更新时不覆盖其修改。
- 同步与互通：修复同步中继续编辑、断开后旧请求回写、彻底删除后旧数据复活等问题。Android 快捷记录与通知操作先保存再确认；文件导出使用系统保存窗口。改进设备日历写入与撤销权限后的恢复反馈。
- 日常操作：长列表只写入变更的待办和标签，减少后台重算。保留列表阅读位置，改善窄屏、长标题、键盘操作与滑动手势；页面、展开与筛选反馈遵循减少动态效果偏好。

## [1.1] - 2026-12-11

### Added
- Android 侧载版本更新为 `1.1`（`versionCode = 2`），保持原应用标识进行覆盖升级。
- 移动端交互与辨识度改进：待办/清单独立图标颜色、Material 主题色预设与自定义；标签/截止日期/有效优先级组合筛选；导航切换动效。溢出菜单恢复清单化并去除滑动操作重复项，约束屏幕边界；完成按钮区域可左右滑动；详情统一滚动区域、导航编辑三分按钮完整显示；快录日期直接打开选择器，优先级改为带选中标识的上拉菜单；焦点与优先级分色。
- 快录自然语言模糊时段自定义：支持总开关、7 个默认时段（凌晨默认留空、早上 `09:00`、上午 `10:00`、中午 `12:00`、下午 `14:00`、傍晚 `18:00`、晚上 `20:00`）与最多 30 条自定义关键词时间词条（如「下班后」「睡前」），随 `ViewConfig` 持久化/同步并在「设置 → 快捷新建与提醒」中编辑。
- 日常效率增强（自然语言裸词识别、多阶段提醒与推迟、高级重复/农历/中国节假日、放弃状态、任务模板、日历只读订阅与批量顺延）：
  - `packages/core`：新增裸中文日期/时段/重复自然语言识别（`parseQuickCapture` 支持「这周五/下周三/每周一/每月底/明天下午3点半」并保留点击退回原文选项）；提醒系统支持多偏移提前提醒（`reminderOffsets`）与推迟（`snoozedUntil`）；重复规则新增每年（`yearly`）、每月第 N 个星期（`monthDayNth`）、结束日期/最大次数（`endDate`/`maxCount`）、基于 `Intl` 的农历重复及内置 2026–2027 年中国法定节假日/调休工作日表（`CN_HOLIDAY_YEARS`）；新增已放弃/不再做状态（`abandoned`）、任务子树模板（`TaskTemplate`）、批量顺延（`deferTasks`）、回收站自动清理期限（`trashRetentionDays`），并增强 `.ics` 时区（含 Windows 别名）、`EXDATE`、`RRULE` 展开与只读日历叠加模式（`mode: 'overlay'`）。
  - `apps/web` & `apps/web/android`：快录条支持可点击退回原文的识别胶囊；详情页补充提前提醒多选、推迟快捷动作、农历/节假日/结束条件重复编辑器、存为模板与不再做切换；主界面新增桌面/移动统一浮动到期提醒动作卡片（支持推迟 15 分/1 小时/明天 9:00 与完成），Android 通知栏补充直接推迟与完成动作；看板支持列内手动拖拽排序、排序下拉选择与持久化隐藏空列；新增模板管理弹窗、批量顺延菜单与回收站倒计时清理设置；设置与日历视图接入只读 `.ics` 订阅模式、配色与 Web/Android 通用日历叠加显示。
- 看板重塑、自定义页与订阅增强、设置文案通俗化及移动端触控体验打磨：
  - `packages/core`：`createDefaultCreateDefaults` 将默认快录落点调整为收集箱优先（`defaultDestination: 'inbox'`）；新增 `.ics` URL 订阅模型（`IcsSubscription`，自动将 `webcal://` 规范化为 `https://`）与自定义页 7 套模板元信息及构造器（`CUSTOM_PAGE_TEMPLATES`、`buildCustomPageFromTemplate`），并补充 `BOARD_TEMPLATES`（流程进度 / 项目推进 / 学习阅读看板）。
  - `apps/web`：设置页全面改写为通俗中文日常表达并新增 `.ics` URL 订阅管理（Android 原生绕过 CORS 拉取、去重增量刷新与日历快捷跳转）；`BoardView` 重塑为滴答清单风格看板，默认按日期分列，提供引导与 3 套模板卡片、列快速跳转条、隐藏空列与条件式 AI 设计按钮、独立待办卡片、列内/列尾原地建列及触控拖动手柄跨列移动；`CustomPageView` 补充 7 套自定义页模板画廊与创建引导；恢复移动端全局 `+` 悬浮按钮，支持 `QuickAdd` 占位文本滚动跑马灯与长按日期/时间、优先级选择器，并完善 `TaskRow` 全行右滑回退与双向吸附手感。
- 重复跳过规则、显式清单分层、行尾快捷槽位自定义、低饱和语义配色与触控手势修复：
  - `packages/core`：`RecurrenceRule` 新增可选 `skipWeekdays` 与 `skipDates`（`normalizeRecurrenceExclusions` / `isDateSkippedByRecurrence` / `advanceDateByRule` 限步 732 次防死循环，按月规则撞跳过日时顺延至下一有效日，`formatRecurrenceLabel` 格式化工作日/周末及跳过天数，`getTaskReminderMs` 跳过被排除日期提醒）；`Task` / `CreateTaskInput` / `TaskPatch` 新增可选 `isList` 显式清单标记（与 `nonCompletable` 分层联动，有活子项时禁止取消 `isList`，新增子项或移入自动标记父项，`backup.ts` 导入旧快照自动为已有子项或持久清单补齐 `isList: true`）；`RowDisplayConfig` 新增 `rowActions: [RowQuickAction, RowQuickAction]`（默认 `['add-child', 'none']`）与 `addChildInSwipe`（默认 `false`）；`aiContext.ts` / `aiTools.ts` 同步校验并透传 `isList`、`skipWeekdays` 与 `skipDates`。
  - `apps/web`：`TaskDetailDialog` 重复编辑区新增跳过星期（含「跳过周末 / 跳过工作日 / 清空」预设并禁止全选 7 天）与跳过指定日期增删，并将「设为清单」与嵌套的「持久清单（不允许完成）」分层展示（含活子项时禁用取消）；移动/看板/自定义页/收集箱最近目标/导航编辑器父项选择列表均收敛为仅列已声明清单；任务行仅对已声明清单显示 `+` 与拖入子项落区，默认行尾仅保留槽位 1（`+`，仅清单）+ 空槽位 2（可在设置页分别配置，并可开启「滑动菜单显示添加子项」把 `+` 移入右滑菜单），移除任务行默认态与 `⋮` 菜单中的「今日焦点」重复项（`设为持久清单` 亦收回详情页单一入口）；参考 Mindwtr 为滑动操作托盘与 `⋮` 菜单图标胶囊补充亮/暗色低饱和 `data-tone` 语义配色；重构 `TaskRow` 触控手势——接入共享 `.scroll-body` 滚动取消与 180ms 冷却、收紧长按前位移阈值为 6px、长按到达 450ms 时**立刻**进入多选并呼出 `BatchActionBar`（无需松手）、按住继续拖动无缝转为排序并通过非 passive `touchmove` 锁住垂直滚动，多选态同时提供 `touch-action: none` 拖拽手柄 `dragIndicator`。
- 交互减负、持久清单、手势批量管理与 AI 看板设计：
  - `packages/core`：`Task` / `CreateTaskInput` / `TaskPatch` 新增可选 `nonCompletable` 持久清单标记（`createTask`/`updateTask` 自动清除完成态、重复与焦点，`toggleTaskDone` 无操作且不计入父项全完提示，`completeAllChildren` 自动跳过，`makeTaskRow` 进度分母排除不可完成直属子项，`leavesOnly` 过滤自动排除，`backup`/`syncMerge` 完整透传）；`viewConfig.ts` 新增 `reorderNavEntry`；`undo.ts` 在 `viewConfig` 变更时记录并支持撤销恢复；AI 场景新增 `board-design` 与 `create_custom_page` 校验/构造/预览/原子提交（返回 `createdPageIds`，可与 `create_tag`/`create_task` 联合建列）。
  - `apps/web`：底栏与桌面侧栏支持 Pointer Events 长按拖拽调整顺序；顶层固定清单（如底栏「工作」）隐藏左上角返回箭头与「待办」面包屑，仅钻取子清单时返回上一层；顶栏右侧移除移动端无用的键盘图标与相似双三横图标，合并为单一「视图与排序」菜单（含排序、已完成显示开关、当前清单设置与桌面端键盘整理）；各列表尾部与已展开父列表末行固定内联 `+ 添加…` 按钮；任务行改为点击进入详情，行尾 `⋮` 左侧常驻最多 2 枚按钮（`+` 添加子项，以及「进入清单」或「今日焦点」）；`⋮` 下拉菜单精简并改为可原地展开/折叠的分组（「整理位置」「子项排序」「固定到导航」）；任务行新增触摸左滑（日期/优先级/删除）、右滑（归类/置顶/焦点）、长按不动进入多选并弹出 `BatchActionBar`（支持系统返回键退出，自动隐藏对持久清单无效的操作）、长按拖动排序或移入子项；`TaskDetailDialog` 按条目类型与状态裁剪并折叠低频时刻/提醒/日历与重复配置；全局约束 `m3e-dialog`/`m3e-menu`/`.native-input` 宽度与视口高度以修复窄屏截止日期弹窗超界；看板与自定义页编辑弹窗及 `AiAssistantDialog` 接入「设计看板」入口与确认后直达新页面。
- 体验打磨与日常化改造（移动端交互、通俗文案、默认底栏与四象限支持）：
  - `packages/core`：`createDefaultNav()` 改为默认放入 `新建`（`action: 'quick-add'`）并将 `标签` 移入 `createDefaultMenu()` 二级菜单；`collectSourceTasks` 的 `parent` 来源改为经 `isDescendant` 递归收集后代并在 `projectFilteredTasks` 中为深层子项显示上下文面包屑；`DueFilterState` 新增 `due-soon`（已逾期或 7 天内）与 `later-or-none`（7 天后或无截止），`TaskFilterSpec` 新增 `leavesOnly`；`CustomPageConfig` 新增可选 `layout: 'stack' | 'grid-2'` 及零重叠 `createEisenhowerSections` 模板辅助；`formatRecurrenceLabel` 将周一至周五/周六日分别显示为「每个工作日」/「每周末」；补充 `workflow.test.ts` 复合场景测试（工作日循环周五→周一跳过双休、四象限零重叠划分、无日期购物清单勾选、底栏固定与软删恢复隔离）。
  - `apps/web`：`PersistentMenuDialog` 改为分组紧凑多列按钮网格并新增「使用引导」入口；全站用户可见文案去术语化（替换「主树 / 父级 / 根层 / 大纲态 / 显式无 / 提案 / 延续」等技术词）；新增首次空库自动弹出、可跳过且可在菜单与设置重看的 `OnboardingDialog`；注册 `@m3e/web/fab`，将收集箱「开始整理 (N)」移至右下角 Extended FAB（开启 AI 时附带小号 AI 整理 FAB），并在移动端移除底栏「新建」时于列表页补位右下角 `+` FAB；以底部浮窗 `QuickAddSheet`（自动承接当前清单 / 收集箱 / 固定标签上下文，监听 `visualViewport` 避让软键盘）取代居中快录弹窗并在移动端隐藏顶部悬空输入框；`TaskDetailDialog` 每周重复新增「工作日 / 周末」快捷预设；`CustomPageView` 接入单列 / 双列宫格排版切换、优先级组合与 `due-soon` / `later-or-none` / `leavesOnly` 筛选及一键套用四象限模板。
- 交付 **M3c（`apps/server` Go `embed.FS` 单二进制静态宿主与可选鉴权白名单 WebDAV 反代，`ADR-0007` / `ADR-0008`）**：
  - `apps/server`（零外部 Go 依赖，`go 1.24`，`CGO_ENABLED=0`）：`webassets/embed.go` 嵌入构建期复制进 `apps/server/webassets/static/` 的 `apps/web/dist` 产物（`.gitignore` 仅跟踪 `.gitkeep`）；`handler.go` 提供 `GET /healthz`、安全响应头（`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`）、`/assets/*` 长期不可变缓存、`index.html` / `sw.js` / `workbox-*.js` / `manifest.webmanifest` `no-cache`、无后缀路径 SPA 回退与带后缀缺失资源 `404`；`config.go` 与 `proxy.go` 实现默认关闭（`--proxy-enabled=false`）的 `/_webdav/<scheme>/<host>/<path>` 反代——强制校验 `http(s)` 前缀白名单（路径段边界匹配、禁嵌凭据、防 `..`/`%2e%2e`/`%2f`/`\` 穿越）、非 loopback 监听未配 `--proxy-token`（独立请求头 `X-SiuTracker-Proxy-Token`，恒定时间比对，避免占走上游 WebDAV `Authorization`）且未显式确认 `--proxy-trust-external-auth` 时启动 fail-closed、默认不输出 `Access-Control-Allow-Origin` 且拒绝 `*`、限制 `OPTIONS/GET/HEAD/PUT/DELETE/MKCOL/PROPFIND` 与 32 MiB 请求体上限（`413`）、拦截跳出白名单的重定向并跨源剥离 `Authorization`、透传 `Depth`/`If-Match`/`If-None-Match`/`207`/`412`/`429`/`Retry-After` 并通过 `Access-Control-Expose-Headers` 暴露 `ETag`、对 `PROPFIND` `207 Multi-Status` XML 内 `<href>` 重写回反代前缀以匹配 `packages/core/src/webdavXml.ts` 自身目录过滤语义，且结构化日志绝不记录认证头、代理令牌、`Cookie`、查询串与正文；补充 `internal/server/server_test.go` 单测。
  - 新增 `scripts/build-server.mjs`（同步 `apps/web/dist` 至 `apps/server/webassets/static` 并支持 `--os`/`--arch`/`--out` 交叉编译 `CGO_ENABLED=0` 静态二进制至 `apps/server/dist/`），根 `package.json` 新增 `build:server` 与 `test:server`。
- 交付 **M4（多通道自定义 LLM 辅助，`ADR-0006`）**：
  - `packages/core`：新增 `aiTools.ts`（`AI_TOOL_DEFINITIONS` 与统一分发器 `executeAiTool`，覆盖 `list_tasks` / `get_task` / `list_tags` / `search_tasks` / `get_focus_and_inbox` / `get_overdue_and_upcoming` / `propose_changes` / `apply_changes`；内置严格参数校验、禁止不可逆彻底删除、单次上限 50 步、`tempId`/`parentTempId` 跨步建树、经核心 reducer 防环校验、`Proposal` 中文差异预览、`checkProposalStaleness` / `commitProposal` / `recomputeProposal` 乐观 `rev` 过期阻断与重算）、`aiContext.ts`（`inbox-triage`、`capture-breakdown`、`qa-focus` 三场景最小上下文构造，排除回收站/同步元数据/密钥并保留无日期高优项）、`aiClient.ts`（OpenAI-compatible、Anthropic 与 Gemini 协议适配，Gemini 通过 `x-goog-api-key` 请求头鉴权不入 URL，经 `HttpPort` 发起并对错误文本脱敏 API Key）；在 `webdavSync.ts` 新增严格只读 `readRemoteVaultSnapshot`（零 `MKCOL`/`PUT`/`DELETE`）并补充 `m4.test.ts` 单测。
  - `apps/web/android`：扩展 `KeystoreCredentialStore` 与 `SiuTrackerNativePlugin` 支持 `slot` 参数（`sync` / `ai`，默认 `sync` 保持兼容），将应用内 LLM API Key 隔离保存于独立 Keystore `AES-256-GCM` 键位（已排除 Auto Backup）。
  - `apps/web`：新增 `aiStorage.ts`（非敏感配置存 `siutracker.ai.config.v1` 默认关闭；Web 密钥默认仅驻留内存，切换本机浏览器 `localStorage` 明文存储须显式勾选风险确认；Android 原生走 Keystore `slot: 'ai'`，均严格隔离于 IndexedDB `AppState`、导出与 WebDAV 同步）、`aiController.svelte.ts`（经 `webHttpPort` 调用，Android 原生自动走 OkHttp 绕 CORS）、`store.svelte.ts` `applyAiProposal`（单事务提交并接入撤销 Snackbar 与同步/提醒/小组件刷新）、`AiSettingsSection.svelte`（默认关闭开关、三协议端点与默认地址联动、存储模式选择、测试连接、仅清 `ai` 槽位清除密钥）与懒加载 `AiAssistantDialog.svelte`（三场景切换、发送前实时上下文计数透明披露、会话态临时解锁输入框、结构化中文差异预览、并发变更 `rev` 过期阻断与一键「重新计算差异」）；启用 AI 后才在收集箱顶栏（「AI 整理」）、常驻二级菜单（「AI 助手」）与任务详情弹窗（「AI 拆解子项」）显示条件入口。
  - `apps/cli` 与 `apps/mcp`：新增共享外部数据源适配 `datasource.ts`（仅接收显式 `--file` / `SIUTRACKER_FILE` JSON 副本原子替换或显式 WebDAV 参数，绝不探测浏览器 IndexedDB；只读模式零写请求，WebDAV 显式写入经最大时钟收敛 + `recordStateDelta` + `syncOnce` 落盘且脱敏凭据）、`apps/cli`（JSON 输出 CLI，默认只读，支持 `--dry-run`、`--allow-write`、`--base-file` 乐观校验，以及 `serve` 可选本地 HTTP API——强制 loopback 绑定、`timingSafeEqual` Bearer token 鉴权、默认关闭 CORS 且拒绝 `*`、1 MiB 请求上限与写串行队列）、`apps/mcp`（零依赖 stdio JSON-RPC 2.0 MCP Server，兼容 NDJSON 与 UTF-8 字节口径 `Content-Length` 帧）、`scripts/build-node-apps.mjs`（复用 Vite 8 既有 `rolldown` 打包 `apps/{cli,mcp}/dist/*.mjs`）与 `apps/cli/src/__tests__/external.test.ts` 端到端集成测试。
- 交付 **M3b（Capacitor `9.1.1` Android 原生宿主与离线 APK）**：
  - `packages/core`：在 `reminders.ts` 新增 `listUpcomingReminders`（供 Android 批量调度未来最多 64 条本地提醒）；`tree.ts`/`types.ts` 支持 `updateTask` 维护 `syncToDeviceCalendar`；`interop.ts` 导出 `formatRrule` 复用；新增 `calendarPush.ts`（`projectCalendarPushItems` 按计划或显式勾选投影单向推送条目与增量指纹，仅对 `scheduled` 口径重复规则输出 `RRULE`；`projectWidgetSummary` 投影桌面小组件焦点/收集箱计数与前 5 条条目）及 `m3b.test.ts` 单测。
  - `apps/web/android`：接入 Capacitor `9.1.1`（`app.siutracker.android`，`minSdk 26`、`compileSdk/targetSdk 37`，`https://localhost` 安全上下文，离线直载内嵌资产），配置 `network_security_config.xml`（兼容自托管局域网 HTTP WebDAV）、`data_extraction_rules.xml` 与 `backup_rules.xml`（排除 Keystore 凭据、日历映射、提醒存储、采集队列、小组件快照与 WebView `Local Storage`）、矢量自适应图标与 ProGuard 插件保留规则；以 Kotlin 单一插件 `SiuTrackerNativePlugin` 实现 OkHttp 5.5.1 原生 HTTP（完整支持 `PROPFIND`/`MKCOL` 且不记录凭据与正文）、`AndroidKeyStore` `AES/GCM/NoPadding` 凭据库（`session` 模式仅驻留内存并清盘）、Wi-Fi / 非计费网络检测、`AlarmManager` + `ReminderReceiver` + `BootReceiver`（后台零 WebView，按权限诚实回落近似提醒并支持通知点击直达任务详情）、`CalendarContract` 读多写单托管日历 `DeviceCalendarManager`（`ADR-0005`，`Instances` 展开、全天 UTC 口径、重复事件 `DURATION`、指纹增量更新与本地映射隔离）、零后台 WebView 透明弹窗 `ShareCaptureActivity`（承载 `ACTION_SEND` 文本分享与小组件 `+` 快录，保留原始链接不误拆 token）、事件驱动 `SiuTrackerWidgetProvider`（`updatePeriodMillis=0`）与原子 JSON 文件队列 `CaptureQueueStore`；`MainActivity.kt` 启用 Edge-to-Edge 并桥接 `appResumed`/`appPaused`/`openTask`/`hardwareBack`。
  - `apps/web`：新增 `androidBridge.ts`、`androidController.svelte.ts` 与 `AndroidNativeSettingsSection.svelte`；`main.ts` 在 Android 原生环境挂载 HTTP/Keystore/Wi-Fi 覆盖并跳过 PWA Service Worker 注册避免升级缓存错乱；`store.svelte.ts` 接入两阶段幂等队列排空（先写入 Dexie 落盘再 `ack`）、系统返回键逐层关闭浮层、小组件与托管日历增量刷新及外部日程一键复制为 `Task`；`CalendarView.svelte` 叠加显示已选只读设备日历，`TaskDetailDialog.svelte` 增加 Android「推送到设备日历」开关，`index.html` 与 `app.css` 补充 `viewport-fit=cover` 与 `env(safe-area-inset-*)` 安全区适配；根 `package.json` 新增 `android:sync` 脚本。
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
