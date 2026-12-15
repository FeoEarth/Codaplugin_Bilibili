# Bilibili 1.0.1

[手动下载](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.0.1/bilibili.codaplugin) · [订阅源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [宿主补丁](https://github.com/FeoEarth/Codaplugin_Bilibili/tree/v1.0.1/compat)

安装包 SHA-256 为 `c6743fcbaad43e6171828e4d1db63f23c285ff41861652ff70f42329086dc7f7`。插件未附作者签名。包、订阅索引和单插件更新描述可用 `sha256sum --check SHA256SUMS` 核对。

## 图标更新

去掉粉色方底，换成与 Coda 其他音源一致的单色小电视。插件只声明 24 × 24 矢量路径，颜色由宿主控制。发布页的透明 PNG 仅供预览。

使用 Linux 上的 Compose Desktop 和 Skia 渲染安装包中的路径，检查了浅色、深色和 16 像素下的效果。Android 与 Windows 宿主的路径解析代码读出了相同的 45 条绘图指令。8 项离线测试和四端 JS 入口检查通过，未在四端真机界面逐一核对。

本次更新没有改动播放或账号逻辑。与 1.0.0 相比，包内 JS 仅更新了源码链接中的版本号。

## 1.0.0 真实接口与音频实测

在 Linux 云环境运行打包后的 JS。网络使用真实 HTTPS 请求，原生解码使用 FFmpeg。以下结果只反映测试时的账号权限、网络和 CDN 调度。

| 项目 | 结果 |
| --- | --- |
| 游客导入 | BV1q4FTeBEMj 读到 100 个分 P。AV 导入的第 2 个分 P 同样得到 `BV1q4FTeBEMj:28139390958`。b23.tv 短链接导入通过 |
| 音质与整曲 | 同一分 P 切换约 41、79、169 kbps 三档 AAC。高码率文件 5,699,587 字节，解码出 269.769 秒非静音 PCM |
| 有界 Range | Android 默认 User-Agent 无 Cookie 读取备用 CDN，另从字节 2,878,815 起取回后半段，比对原文件一致，解码 134.769 秒 |
| 开放区间与请求头 | 一条备用地址支持指定终点，却对 `bytes=0-` 返回 403。增加尾段检查后，使用主 CDN 和固定 Referer、Origin、User-Agent，FFmpeg 直接跳到 152 秒，发出两次非零偏移请求，解码 8 秒 |
| Android 读取器 | 以 JVM、OkHttp 4.12.0、宿主的 BoundedAudioRangeReader 和补丁的请求头函数分别读取真实主备 CDN，首段、中间分段和回读通过 |
| 搜索与目录 | 音乐区、全站、联想、音乐推荐、热歌榜、UP 主搜索、21 条合集、13 条系列、相关音乐、MV 音轨及评论读取通过。UP 主完整投稿接口曾返回 412，此时仅显示公开搜索卡片内的预览 |
| 收藏夹 | 公开示例读取 221 条收藏，按分 P 展开后返回 235 条可用曲目。开发期间用真实账号扫码确认、恢复会话、读取列表，新建私密临时夹、收藏、取消、删除并逐步回读确认。最终包以游客身份复测生成二维码和等待扫码 |
| 歌词 | 无可靠歌词的真实样例返回空结果。带歌词标注与普通字幕的区分、时间戳保留通过离线测试。尚未找到带明确歌词标注的线上正例 |

## 宿主范围

- 以 Coda 0.1.7 的 PluginSDK 和原版预加载脚本为基准。使用 JavaScriptCore 和 QuickJS 运行 iOS、macOS、Android、Windows 四份配置，验证插件注册和无效曲目标识处理。三份补丁在对应源码快照通过应用检查。
- 未在四端 App 内验证原生解码、手势拖动、网页授权或长时间后台播放。SDK v1 无通用播放请求头字段，部分网络需要重编译带补丁的宿主。Android 使用已有的有界 Range 和重新取流扩展。其他宿主需自行重新调用取流接口，插件无法替换播放器已打开的过期连接。
- 会员 FLAC、评论写入、重命名及授权过期后的重新登录未经线上验收。无独立音轨、受保护或仅有试看内容的稿件无法播放。SDK v1 暂无 MV 画面或动态封面调用入口。大收藏夹和系列可能超过宿主的单次调用时限。

## 复测

```sh
npm ci
npm test
npm run live
```

实时检查仅发起游客只读请求。可用 `node scripts/live.mjs --audio-only` 单独检查音频。四端入口测试另需设置 `CODA_ROOT`、`CODA_ANDROID_ROOT`、`CODA_WINDOWS_ROOT` 指向对应源码，以及 `JSC` 和 `QJS` 指向引擎命令，再运行 `npm run engines`。
