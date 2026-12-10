---
status: accepted
---

# 前端采用 Svelte 5 + `@m3e/web`，服务端单二进制采用 Go `embed.FS`

为兼顾「MD3 / Material 3 Expressive 标准件优先、不自绘基础控件」「全栈轻量与低常驻消耗」以及「Web 端单静态二进制自托管」，我们确定以下平台选型：

1. **前端与本地存储**：`apps/web` 采用 **Svelte 5 + Vite + `@m3e/web`（`MIT`，按子路径 ESM 导入）+ 原生 MD3 语义令牌与少量 CSS Grid/Flex**，不引入 Tailwind CSS 与独立状态库（用 Svelte 5 runes）；持久化使用 **Dexie**（IndexedDB 异步事务）。主待办树为避免挂载已折叠子树 DOM 不强套 `<m3e-tree>`，改按可见行组合标准基础控件；`./calendar` 仅作日期选择输入。
2. **服务端单二进制（M3）**：`apps/server` 使用 **Go + `embed.FS`** 将构建期复制进包内目录的 `apps/web/dist` 编为 `CGO_ENABLED=0` 单静态可执行文件；默认纯静态/SPA 服务，通过显式参数与目标白名单可选开启同源 CORS 反代（公网部署须另配访问鉴权，并透传必要条件头与 `Access-Control-Expose-Headers: ETag`）。
3. **Android 宿主（M3）**：采用 **Capacitor 单套 UI + 后台轻量原生（零 WebView）**——沿用 Dexie 前台存储；到期提醒由原生 `AlarmManager` 承担，桌面小组件与 `ACTION_SEND` 轻量原生 `Activity` 仅追加写入待合并队列，待下次打开前台合入。

## Considered Options

- **React 19 + `@m3e/react` + Tailwind + Zustand**：多背负 VDOM 运行时与两层间接依赖，且 Tailwind 易诱发偏离 MD3 标准件的手搓样式。
- **`@material/web` / `@mui/material` / `@angular/material`**：分别为 maintenance mode 且缺核心件、仍以 MD2 为基线、无 Expressive 里程碑且框架偏重。
- **Svelte 5 + `m3-svelte` / `beercss` / `mdui` v2**：分别缺部分复合件且 peerDep 指向 nightly 色彩库、缺日期选择器与完整 ARIA 状态机、尚未发布 Expressive。
- **Rust 单二进制（本机已装 `rustc 1.92.0`）**：同样轻量，但 Go 跨平台静态交叉编译更省心。
- **Android 拆为原生 Kotlin/Compose 或在 Capacitor 内另建原生事务库 + 嵌入式无 WebView JS 运行时**：前者双端 UI 工作量翻倍；后者引入全量存储桥接与 NDK/JS 引擎复杂度（若 M3 后确有关前台自动同步强需求，届时再另立 ADR 评估）。

## Consequences

- `@m3e/web` 为单主维护者主导的 Shadow DOM 组件库，需锁定精确版本、安装 peerDep（`lit ^3.3.0`、`tslib ^2.8.1`），并在 M1 尽早验证拖拽与焦点行为。
- 实际首页体积与性能以同一 Vite 生产构建实测为准；调研快照见 [`docs/research/ui-stack.md`](../research/ui-stack.md)。
- 本机当前未安装 `go`，仅构建 `apps/server` 前需安装，不阻塞 M1 / M2。
