# Bangumi Watchlist

Track anime in local Markdown notes, compare your progress with Bangumi's airing data, and browse the weekly schedule.

在 Obsidian 中管理 Bangumi 看番进度。每部番剧是一篇独立 Markdown 笔记，播放属性可随仓库一起同步，正文可自由书写。

## 使用

1. 打开 **设置 → 社区插件 → Bangumi Watchlist**。可以设置笔记目录、文件名模板和属性名称。
2. 如需双向同步，在 [Bangumi 开发者设置](https://next.bgm.tv/demo/access-token) 获取个人 Access Token，在插件设置里选择密钥，再点「保存并验证」。在其他设备上分别选择密钥。
3. 点击功能区的场记板图标打开面板。「同步收藏」导入动画收藏，「搜索添加」可直接建立笔记，「刷新放送」更新放送表及关联番剧的已播集数。
4. 点「+1」把进度写进笔记。账号同步开启时，插件随后提交到 Bangumi。掉线时可在恢复连接后重试「同步收藏」。
5. 点击番剧的「观看时间」，填写日期、年月或任意文本，或留空。同步时保留该属性及笔记正文。

默认目录是 `Bangumi/`，默认属性包括 `bgm_id`、`title`、`cover`、`status`、`watched_eps`、`total_eps`、`aired_eps`、`air_weekday`、`rating` 和 `watched_date`。调整目录或字段映射前，可以在 Obsidian 中移动笔记、重命名属性。旧笔记通过条目 ID 匹配。同一 ID 有多份笔记时，面板会标出重复项。

「落后 N 集」按已播与已看本篇的数量估算。Bangumi 提供的是放送日期，今日排播等待跨日确认。地区、平台和临时调整可能影响实际可观看时间。公开接口数据缺失时，面板会标出待确认或缓存状态。收藏同步遇到双方的不同修改时，会列出待处理的差异。

## 网络与数据

- 插件启动时无 Bangumi 请求。搜索、放送刷新、账号验证和同步由用户操作触发。
- 插件向 `api.bgm.tv` 发送搜索关键词、条目 ID 和需要同步的收藏状态或章节 ID。个人接口需要 Bearer Token，由 Obsidian 密钥库保存。
- 观看时间、笔记正文和其他自定义属性留在仓库。缓存与同步记录存于当前设备的仓库本地存储。无遥测。
- 需要 Obsidian 1.11.4 或更新版本。桌面与移动端共用原生 Obsidian API。

## 安装与构建

从 [GitHub Releases](https://github.com/NineteenReincarnation/obsidian-bangumi-watchlist/releases) 下载 `main.js`、`manifest.json` 和 `styles.css`，放入仓库的 `.obsidian/plugins/bangumi-watchlist/`，重新加载 Obsidian 后启用。

```sh
npm ci
npm test
npm run build
```

使用 [MIT 许可证](LICENSE)。
