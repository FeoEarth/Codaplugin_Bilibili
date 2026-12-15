<img src="assets/icon.png" width="72" alt="">

# Bilibili for Coda

在 Coda 里听 B 站音乐。插件直接从哔哩哔哩获取 DASH 独立音轨，交给原生播放器。播放时不加载视频，不开网页，也不需要自建服务。

## 安装

在「设置 → 插件 → 插件源」添加订阅地址。

```text
https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json
```

也可以[下载 1.0.0 安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.0.0/bilibili.codaplugin)手动导入。需要 Coda 插件宿主 0.1.7 或以上，并允许插件访问声明的 API 和媒体域名。

**能搜到却播放报 403？** 部分 CDN 要求固定请求头。Android 建议使用支持有界 Range 的新版宿主。Apple 和 Windows 在这类网络下需要[宿主补丁](compat/README.md)。四端尚未完成真机验收，详见[实测记录](VERIFICATION.md)。

## 用法

- 默认搜索音乐区，输入 `全站:关键词` 可搜全部分区。歌手页可以找 UP 主及其合集、系列。
- 粘贴 BV 号、AV 号、视频链接或 b23.tv 短链。多 P 稿件会按分 P 展开，链接带 `?p=2` 时只取第 2 个。歌单搜索也能打开 `fid:收藏夹编号`。
- 游客可以听公开投稿。扫码或通过宿主的登录窗口授权后，可读写自己的收藏夹。「喜欢」对应默认收藏夹，收藏和取消都作用于整个视频。
- 首页提供音乐区推荐和热歌榜。登录后以当前账号请求推荐。MV 收听独立音轨，评论属于原视频。
- 音质按实际可取的音轨显示。歌手不明确时标注 UP 主。歌词优先使用投稿附带的时间轴，缺少可靠歌词时交给 Coda 继续匹配。

登录过期请重新登录。遇到验证或限流请在官网完成验证、稍后再试。不要在反馈中附 Cookie、二维码或完整媒体地址。

## 开发

使用 Node.js 22 及以上。运行 `npm ci` 和 `npm test` 检查类型、构建插件并运行离线测试。安装 FFmpeg 后，运行 `npm run live` 进行真实游客验收。发布前用 `npm run stage-release` 更新根目录的包、索引和校验文件。

[AGPL-3.0-or-later](LICENSE) · [来源与许可](THIRD_PARTY.md) · [发布记录](https://github.com/FeoEarth/Codaplugin_Bilibili/releases)

本插件与哔哩哔哩、Coda 作者无隶属关系。请遵守平台条款与版权限制。非官方接口可能变动或触发账号验证。
