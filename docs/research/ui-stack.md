# Web 端 MD3 / Material 3 Expressive 与轻量栈调研

- **调研日期**：2026-12-10（数据为当时 GitHub API、npm registry / downloads API 与 jsDelivr 快照；最终体积以生产构建实测为准）
- **选型结论**：前端采用 **Svelte 5 + Vite + `@m3e/web`（`MIT`）+ 原生 MD3 语义令牌与轻量 CSS Grid/Flex（不引入 Tailwind / Zustand）+ Dexie（IndexedDB）**；服务端 Web 单二进制采用 **Go `embed.FS`**（`apps/server`）；Android 保持 **Capacitor 单套 UI + 后台轻量原生（零 WebView）**（见 [`ADR-0007`](../adr/0007-svelte5-m3e-and-go-single-binary.md)）。

## 1. 已排除的常见官方 / 大厂库

| 库 | 版本 / Stars / 30d npm / 协议 | 排除原因 |
| --- | --- | --- |
| [`@mui/material`](https://github.com/mui/material-ui) | `9.6.0` · 99,474★ · — · `MIT` | 文档仍以 **MD2** 为基线（MD3 issue `#29345` 为 on hold），无官方 M3 / Expressive |
| [`@material/web`](https://github.com/material-components/material-web) | `2.5.0` · 11,525★ · 723,935 · `Apache-2.0` | 自 2024-06 起处于 maintenance mode（仅少量 `labs` Expressive）；roadmap 缺 `datepicker`、`nav-bar`、`nav-rail`、`bottom-sheet`、`snackbar`、`tooltip` |
| [`@angular/material`](https://github.com/angular/components) | `22.3.2` · 25,049★ · 14,326,645 · `MIT` | 支持 MD3，但 Expressive 请求 `#31206` 尚无里程碑；Angular 整体偏重 |

## 2. 轻量 MD3 / Expressive 候选对比

| 候选库 | 版本 / Stars / 30d npm / 协议 / 推送 | Expressive | 关键待办标准件 | 依赖与体积快照 |
| --- | --- | --- | --- | --- |
| **[`@m3e/web`](https://github.com/matraic/m3e)**（**已选**） | `2.14.1` · 359★ · 35,872 · `MIT` · 2026-12-10 | 高（原生 M3E） | 最全（83 个按需 ESM 入口）：含 button / checkbox / chips / dialog / form-field / list / menu / nav-bar / nav-menu / nav-rail / bottom-sheet / drawer-container / expansion-panel / fab-menu / split-button / search / select / snackbar / switch / tabs / toolbar / tooltip / datepicker / timepicker / calendar / tree / breadcrumb / swipe-reveal | peerDep：`lit ^3.3.0`、`tslib ^2.8.1`；`@m3e/core` jsDelivr raw `107.4 KB` / gzip `25.9 KB`（按子路径导入）；含 Shadow DOM |
| [`m3-svelte`](https://github.com/KTibow/m3-svelte) | `7.3.0` · 480★ · 8,203 · `Apache-2.0 OR GPL-3.0-only` · 2026-12-05 | 高（原生 M3E） | 齐备；缺内置 `tree`、`calendar` 月网格、`tooltip`、`breadcrumb` | Svelte 5 源码编译，无 Shadow DOM；peerDep 含 `svelte ^5.40.0`、`@ktibow/material-color-utilities-nightly`、`vite-plugin-functions-mixins` |
| [`beercss`](https://github.com/beercss/beercss) | `5.0.3` · 2,660★ · 135,652 · `MIT` · 2026-12-03 | 高（含 M3E 形状） | 语义 HTML 样式全；缺内置 datepicker / timepicker 弹窗与完整 ARIA 键盘状态机 | 全量 `beer.min.css` gzip `16.8 KB` + `beer.min.js` gzip `5.8 KB`（官方徽标 `14.5 KB` brotli），无 Shadow DOM |
| [`mdui`](https://github.com/zdhxiong/mdui) v2 | `2.1.5` · 4,550★ · 28,293 · `MIT` · 2026-07-21 | 无（规划在 v3） | 较全；缺 `datepicker`、`timepicker`、`bottom-sheet`、`tree` | 全量 `mdui.css` gzip `3.4 KB` + `mdui.global.js` gzip `82.8 KB`（支持单组件导入） |

- 其余早期候选（未入短名单）：`floor/material`（30★）、`henkpb/micl`（34★）、`Language-Lit/material3-expressive`（11★）、`bczak/m3you`（7★）、`actifyjs/actify`（191★，2025-10 停更）。

### 2.1 `@m3e/web` 实查组件使用边界
- **主待办树**：已发布 `tree.js` 依赖已挂载子节点结构；为满足「折叠不挂子树 DOM + 行内编辑 + 拖拽」，主树由领域数据渲染可见行并组合标准展开按钮、复选框、菜单与 `@m3e/web/form-field` + 原生 `<input>`/`<textarea>`。
- **日历**：`./calendar` / `./datepicker` 仅承担日期选择输入；月/周/日/议程排期网格由视图层基于标准基础件编排。
- **单主维护者集中度**：上述 4 个库均为单主维护者主导（如 `matraic` 在 `m3e` 占绝对多数提交）；通过锁定精确版本、`MIT` 许可及将核心逻辑隔离在零 UI 依赖的 `packages/core` 中降低耦合风险。

## 3. 框架、存储与原生宿主备注
- **Svelte 5**（`5.60.2`）：编译期响应式 runes（无 VDOM，无需额外引入状态管理库），原生兼容 Web Components 属性与事件。
- **Dexie**（`4.4.7`）：jsDelivr `modern/dexie.min.mjs` gzip `29.3 KB`，直接封装异步 IndexedDB。实际首页传输量须在 M1 从 Vite 生产构建实测（含 `lit`、`tslib`、`dexie` 与实际图标），不以 npm 解包体积代替。
- **Go 单二进制**：本机检测 `rustc/cargo 1.92.0` 已装、`go` 未装；因 Go `CGO_ENABLED=0` 跨平台交叉编译简便仍选 Go `embed.FS`（构建期需先把 `apps/web/dist` 复制入 `apps/server/` 包内目录，不可使用 `../`）。
- **Android 宿主**：Capacitor 接收系统 `ACTION_SEND` 分享须声明轻量原生 `Activity`（非 Broadcast Receiver）；若 M3 采用 Capacitor Android 9.x，需确认 JDK 21 环境。
