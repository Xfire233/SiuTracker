---
status: accepted
---

# Android 设备日历采用「读多写单」托管策略

在 Android 端接入系统 `CalendarContract` 时，应用允许用户多选设备日历**只读叠加**到日历视图（支持一键复制为 `Task`），而写入侧默认创建并维护独立本地 `Managed Calendar`（`SiuTracker`），按 `App → 系统日历` 单向增量推送带有 `Scheduled Time` 或显式开启同步的 `Task`。

## Considered Options

- **完整双向同步**：易在离线并发、重复规则差异与权限变化下造成循环覆盖或误删待办。
- **仅只读叠加 + 手动单条导出**：待办改期或删除后系统日历残留过期事件。
- **为第三方云日历引入跨机分布式发布者锁**：超出个人极简定位；若用户主动改选共享云账号日历，提示仅在单台设备开启写入即可。

## Consequences

- `taskId ↔ nativeEventId` 映射仅存设备本地，不同步、不导出，并排除出 Android Auto Backup。
- 在系统日历中手工修改托管事件会被下一次单向推送覆盖，设置页须简明提示。
- Web 端通过 `.ics` 导入导出互通。
