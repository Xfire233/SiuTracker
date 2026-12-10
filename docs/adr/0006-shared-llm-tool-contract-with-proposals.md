---
status: accepted
---

# 多通道自定义 LLM 共用 Core 工具契约与本机密钥隔离

应用内直连自定义端点（OpenAI-compatible / Anthropic / Gemini）、外部 `MCP` Server 与 `CLI` / 可选本地 HTTP API 默认全部关闭，并共用 `packages/core` 的统一工具契约与校验逻辑。应用内所有 AI 写操作须先生成结构化 `Proposal` 展示差异、经用户确认后单事务落库并支持撤销；外部 `MCP` / `CLI` 默认只读，经用户显式开启写权限后可执行（保留 `--dry-run` 预演）。API Key 仅留本机，严禁进入同步载荷、普通导出或日志。

## Considered Options

- **各通道分别编写变更逻辑**：容易绕过防环、`Effective Priority` 与不可删 `Persistent Menu` 等不变量。
- **应用内 AI 直接写入 / 外部 Agent 逐条弹窗确认**：前者批量整理时误改风险高；后者会阻断终端/IDE 自动化流程。
- **提供穿透浏览器的实时 IndexedDB 桥**：引入额外复杂度与安全边界问题；外部通道改为仅连显式指定的本地数据文件副本或已配置 WebDAV 仓。
- **Web 端强制 API Key 仅会话（刷新即清）**：对个人主力自托管工具过于繁琐；改为允许保存本机浏览器存储（首次明示风险）+ 可选「仅本次会话」开关。

## Consequences

- 应用内提交 `Proposal` 时须核对受影响目标未被预览期间的编辑或同步改动，过期则阻断并重算。
- Android 端 API Key 存于系统安全存储并排除出 Auto Backup；换设备需重新录入密钥以换取远端零密钥暴露面。
