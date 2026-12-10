# 变更与重要决策记录（CHANGELOG）

记录 SiuTracker 的重要需求变更、架构决策与阶段性交付。格式参考 Keep a Changelog，按倒序维护。

## [Unreleased]

### Added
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
