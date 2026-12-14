# SiuTracker

本地优先的个人待办与日程管理工具，支持 Android 和 Web。无需注册，离线也能用。每条待办都可以变成清单，继续拆成任意层级的子项。

[下载 Android APK](https://github.com/Xfire233/SiuTracker/releases/latest) · [查看更新记录](docs/CHANGELOG.md)

- **快速记录**：先把想法放进收集箱，再补日期、标签和优先级，或直接拆成子项。
- **树形与平铺**：在同一页展开清单，或只看各分支的末级待办，按优先级、截止日期排序。
- **自定义视图**：用列表、看板、日历和四象限安排工作。编辑页面时可实时预览分类结果。
- **数据自管**：可选 WebDAV 同步和端到端加密，支持 JSON 备份及 ICS、CSV、Markdown 导入导出。

## 本地运行 Web 版

准备 Node.js 22.12+ 和 pnpm 10.26.1，在项目根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的本地地址。Web 数据保存在当前浏览器中，清除站点数据前请先导出备份。

[产品规格](docs/SPEC.md) · [架构说明](docs/ARCHITECTURE.md) · [MIT 许可](LICENSE)
