---
status: accepted
---

# M3 WebDAV 同步采用每设备独立状态文件与字段组 HLC 合并

SiuTracker 以 **Android 本地优先**为主力形态，目标兼容通用标准 WebDAV（优先覆盖坚果云、自建 Caddy/Nginx/Synology 与 Alist/OpenList，不在代码中按厂商名硬编码能力）。由于上述端点与反代普遍存在弱 `ETag`、`If-Match` 被剥离或限流严格的问题，本决策正式取代 [ADR-0004](./0004-generic-webdav-sync-with-etag-fallback.md) 的待决状态，锁定**方案 B：每设备独立状态文件（`per-device-v1`）**为唯一同步协议，不再并行维护单快照条件写分支。

## 远端目录与信封格式

```text
<baseUrl>/
├── vault.json                  # 仓库根元信息（无凭据与密钥）
└── devices/
    └── device-<deviceId>.json  # 各设备仅覆盖写入自身文件（当前完整收敛状态）
```

- **`vault.json`**：
  - `{ formatVersion: 1, vaultId, protocol: "per-device-v1", createdAt, encryption }`。
  - `encryption` 为 `{ mode: "none" }` 或 `{ mode: "aes-gcm-v1", kdf: "pbkdf2-sha256", iterations: 600000, saltB64, keyCheck }`；`keyCheck` 为用派生 256 位密钥加密固定串 `siutracker-vault-v1:<vaultId>` 的 `AES-256-GCM` 密文（96 位随机 `iv`，`AAD = "keycheck|1|<vaultId>"`），不存放密钥哈希。
  - 首次绑定时对 `<baseUrl>/` 发 `PROPFIND Depth: 1`：空目录则创建 `vault.json`（附 `If-None-Match: *` 作尽力互斥）、`MKCOL devices/`（`201`/`405` 均视为成功，歧义状态再用 `PROPFIND Depth: 0` 确认）并上传本机快照，随后复读校验 `vaultId` 一致；非空目录若缺少 `vault.json`，**立即拒绝写入（fail-closed）**。
- **`devices/device-<deviceId>.json`**：
  - 直接 `PUT` 覆盖本机文件，**不采用 `PUT tmp + MOVE`**（避免坚果云请求翻倍与聚合网盘改名不兼容）。
  - 明文信封：`{ envelopeVersion: 1, vaultId, deviceId, exportedAt, sha256, payload }`。
  - 密文信封：`{ envelopeVersion: 1, vaultId, deviceId, exportedAt, cipher: "aes-256-gcm", ivB64, ciphertextB64 }`（`AAD = "device|1|<vaultId>|<deviceId>"`）；`deviceLabel` 一律放在 `payload` 内部，启用加密时不向远端暴露可读设备名。
  - 明文 UTF-8 编码，不额外手写应用层压缩包装（交由传输层协商），便于排障与手动恢复。
  - `payload` 包含：`schemaVersion`、`deviceId`、`deviceLabel`、`hlc`、`vectorClock`、`syncedAt`、`tasks`、`tags`、`viewConfig`、`tombstones`（`tasks` / `tags` / `customPages` 三个 `Record<id, hlc>` 映射）。

## 因果时钟、合并收敛与冲突记录

- **单调 HLC**：固定定长字符串 `<ms13>-<counter4>-<deviceId>`，按字典序全序可比，消除 Android 与桌面时钟漂移及跨时区问题。每次本地写入字段组 `g` 时推进本机 `hlc` 写入 `fieldClocks[g]` 并更新 `vectorClock[self] = hlc`；迁移历史无时钟实体时以 `<updatedAtMs>-0000-<self>` 初始化基线。
- **合并粒度（CvRDT LWW-Element-Register）**：
  - `Task`（15 个字段组）：`title`、`note`、`status`（`status` + `completedAt`）、`parent`（`parentId` + `order`）、`priority`、`pin`（`isPinned` + `pinnedOrder`）、`focus`（`isFocused` + `focusedDate` + `focusOrder`）、`schedule`（`scheduledAt` + `scheduledEndAt` + `scheduledHasTime`）、`due`（`dueAt` + `dueHasTime` + `clearDue`）、`recurrence`、`reminder`（`reminderTime`）、`tags`（`tagIds` 整体 LWW）、`childSort`（`childSortOverride`）、`deleted`（`deletedAt`）、`calendar`（`syncToDeviceCalendar` + `externalIcsUid` + `externalIcsRecurrenceId`）。`createdAt` 取较早值，`updatedAt` 取较晚值；`rev` 保持本机单调计数，合入远端变更时递增，继续复用现有本地 `Undo` 冲突拦截。
  - `Tag`（4 个字段组）：`name`、`color`、`order`、`deleted`（`deletedAt`）。若并发新建了不同 UUID 但归一化 `name` 相同的 `Tag`，较晚者附加冲突后缀并记录本机 `Conflict Record`，不静默改写引用 ID。
  - `ViewConfig`：按顶层槽位（`rowDisplay`、`theme`、`defaultSort`、`defaultHomeTarget`、`showCompleted`、`createDefaults`、`navDesktop`、`navMobile`、`menu`、`recentTargets`）与 `customPages[pageId]` 分别合并；桌面侧栏与移动底栏互不覆盖，各端本机 `localThemeOverride` 仍优先生效。
- **决胜与真冲突判定**：
  - 任意字段组 `g` 始终以字典序较大的 HLC 胜出（交换律、结合律、幂等律，多端按任意顺序同步结果 bit 一致）。
  - 仅用于抑制顺序覆盖的误报：设 `bSawA = (vcB[author(cA)] ?? '') >= cA`、`aSawB = (vcA[author(cB)] ?? '') >= cB`。仅当值不等且 `!bSawA && !aSawB` 时判定为真并发编辑，将败方字段值与上下文快照写入本地 `Conflict Record`。
  - 合并后 `vectorClock` 逐键取 `max`；不再被任何 `fieldClock` 引用的已移除旧设备键可自动裁剪。
- **移树断环**：在所有字段组合并收敛后运行统一断环 pass；对发现的每个环，选择 `fieldClocks.parent` 最旧的边（平局取 `task.id` 字典序较大者），将其 `parentId` 置为 `null`（升根），赋予确定性派生时钟（不带单机随机 `deviceId`，避免二次冲突上传），并写一条本地 `Conflict Record`。
- **墓碑与旧设备清理**：
  - 软删除走 `deleted` 字段组正常竞争；仅清空回收站或彻底删除写入 `tombstones[id] = hlc`，**墓碑永久压制任意旧/并发写操作**，杜绝已清除条目复活。
  - 仅当 `devices/` 下**全部未移除设备**的 `syncedAt` 均晚于某墓碑时间且该墓碑已满 90 天时，才允许安全回收；若存在超过 30 天未同步的旧设备文件，在设置页提示用户先完成合并再手动删除该远端快照。

## Fail-Closed、首次绑定与加密变更

- **严格 fail-closed**：未知 `formatVersion`/`protocol`/`envelopeVersion`/`schemaVersion`、未知加密模式、缺口令、错口令、`vaultId` 不匹配、明密文混排，以及**任一他端设备快照校验失败（JSON 残缺或 `sha256`/GCM 标签不匹配）**时，一律中止整次同步，不改本地与远端数据，并明示具体问题设备与原因；报废设备损坏文件仅允许用户手动移除。
- **首次绑定**：两端均非空时弹窗三选一（默认选中「双向合并」；另提供「以远端覆盖本机（先提示导出 `.json`）」与「取消」）；仅一端非空时简短确认后直接同步。
- **切换加密或轮换口令**：必须先拉取合并全部健康他端快照，随后生成新 `vaultId` 重写 `vault.json`、上传本机新快照并删除旧 `device-*.json`；他端下次同步因 `vaultId` 变化自动 fail-closed 提示重新绑定，避免多密钥混存与明文残留。
- **旧备份恢复**：恢复本地 `.json` 快照自动断开现有 WebDAV 绑定。

## Android 触发时机、限流与凭据边界

- **维持 Dexie + 前台事件驱动**：本机写入始终离线即时落盘；Android 经 Capacitor 原生 HTTP 插件直连 WebDAV（无 CORS 限制），保持**后台零 WebView**（不做 `WorkManager` 后台静默同步，分享 `Activity` 与小组件仍写原生待合并队列，待下次打开前台合入并同步）。
- **省电与抗限流**：绑定后缓存 `vault.json`，空闲同步仅发 1 次 `PROPFIND Depth: 1`，按 `ETag` + `getlastmodified` + `getcontentlength` 跳过未变更他端文件；本地写入 `8s` 防抖合并推送，切后台尽力执行一次 flush；前台恢复拉取冷却 `60s`（手动同步跳过冷却）；遇 `429` / `503` 遵守 `Retry-After` 或按 `30s → 60s → 120s → 300s` 指数退避并展示倒计时提示。
- **网络与凭据**：Android 默认 Wi-Fi 与移动数据均允许自动同步，并提供「仅 Wi-Fi 自动同步」开关。Android WebDAV 凭据与 `PBKDF2` 派生密钥存入 Keystore 加密安全存储（Auto Backup 排除 `deviceId` 与凭据）；Web 伴侣端沿用本机浏览器存储（首次明示风险）+ 可选「仅本次会话记住」。

## Considered Options

- **候选 A（单快照 `state.json` + 强 `ETag` / `If-Match`）**：虽可省去 `PROPFIND` 与墓碑，但在坚果云、Alist/OpenList 与 gzip 反代上容易因弱 `ETag` 退化为纯手动备份，且单文件在弱网非原子 `PUT` 下缺乏隔离，不符合 Android 主力多端离线使用场景，故放弃。
- **损坏他端时跳过并继续合并**：虽可提高部分可用性，但容易造成用户误以为已完整同步或隐藏静默损坏；改为整次暂停 + 明确指名问题设备 + 支持手动清理报废快照，风险更可控。
- **Android 后台 `WorkManager` 同步**：需迁出 Dexie 至 SQLite 并在 Kotlin 重写同步/合并/E2EE（或引入后台 JS 引擎），违背单核心极简边界，本阶段不引入。

## Consequences

- `apps/server` 可选 Web CORS 反代须透传 `PROPFIND`（含 `Depth` 头）、`MKCOL`、`GET`、`PUT`、`DELETE`、条件头与 `ETag` 响应头，且继续严禁记录认证头与正文。
- M4 的 `apps/mcp` 与 `apps/cli` 若接入 WebDAV 仓，复用 `packages/core` 同一协议实现并持有各自独立的只读/显式可写 `deviceId`。
- [ADR-0004](./0004-generic-webdav-sync-with-etag-fallback.md) 标记为 `superseded by ADR-0008`。
