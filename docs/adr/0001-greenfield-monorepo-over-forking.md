---
status: accepted
---

# 自建精简 pnpm Monorepo 而非 Fork 重型开源待办仓

SiuTracker 需要本地优先、无必选服务端同步、单页无限统一递归待办树、完全自定义界面、极简轻量定位以及单套 UI 覆盖 Web 与 Android。我们决定在 `MIT` 协议下干净自建 `pnpm` workspace Monorepo（纯 TS `packages/core` + 轻量 Web/PWA + M3 Capacitor Android，具体前端与服务端单二进制选型见 [ADR-0007](./0007-svelte5-m3e-and-go-single-binary.md)），仅借鉴 `Mindwtr` 与 `OpenTodo` 的公开产品交互思路，不直接 Fork 其代码。

## Considered Options

- **Fork `dongdongbh/Mindwtr`（`AGPL-3.0`）**：需把多实体模型与扁平 checklist 重构为统一树，且原生移动端与 Web UI 分离，改动与 `AGPL-3.0` 约束高。
- **Fork `super-productivity/super-productivity`（`MIT`）**：核心模型耦合 1 层子任务限制与大量工时/Issue 集成模块。
- **Fork `OpenTodoApp/OpenTodo`（`AGPL-3.0`）**：实时同步强依赖自托管 Go 服务端（WebDAV 仅作备份），体量远超极简待办。
- **Fork `200ok-ch/organice`（`AGPL-3.0`）**：绑定 Org 语法且缺看板、日历网格、Android 工程与自定义能力，改造成本接近重写。
- **改用 `bun` workspace**：为降低 M3 Capacitor / Android Gradle 生态兼容摩擦，选择 `pnpm`。

## Consequences

- 同步、ICS 与 Android 原生插件需自行实现，但核心模型与 UI 零历史包袱。
- 为维持项目自有源码的 `MIT`-only 策略，不复制 `GPL` / `AGPL` 仓库源码；公开发布仍须保留第三方依赖、字体与图标许可声明。
- 调研快照与对比链接归档于 [`docs/research/oss-candidates.md`](../research/oss-candidates.md)。
