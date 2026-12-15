# Bilibili 1.1.0

[手动下载](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.1.0/bilibili.codaplugin) · [订阅源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [宿主补丁](https://github.com/FeoEarth/Codaplugin_Bilibili/tree/v1.1.0/compat)

安装包 SHA-256 为 `84d2f6cc220b4a4988eb7b22288a28d3fac29c9b48eb5c76b7182be59d9bf9e0`。插件未附作者签名。包、订阅索引和单插件更新描述可用 `sha256sum --check SHA256SUMS` 核对。

## 推荐歌单封面和短信登录

- 「专属精选推荐」中的热歌关联投稿、热歌 MV 和音乐区推荐已带上各自的封面。更新后若仍看到旧色块，请刷新「推荐」页。
- 在 Bilibili 账号页选「短信验证码」或「短信登录」。完成安全验证后回到 Coda 输入 6 位短信码。未注册的手机号登录成功后，B 站会自动创建账号。
- 本版增加了极验域名和交互登录页面权限。Android 和 Windows 用户使用短信登录时，请允许这些权限。iOS 和 macOS 的原生短信表单限中国大陆手机号。原有扫码和网页登录入口保留。

## 1.1.0 实测记录

在 Linux 云环境运行打包后的插件。

| 项目 | 结果 |
| --- | --- |
| 推荐歌单 | 真实接口返回 20 条音乐区投稿、20 条热门投稿和 3 张不同的封面。原图和带 Coda 尺寸参数的地址均返回 HTTP 200 和有效 JPEG。首页、探索、推荐歌单和榜单返回的对应封面一致 |
| 短信安全验证 | 使用 B 站真实验证接口和极验组件，在 Chromium 中加载验证页，另用 Android 宿主网页脚本显示验证题面。关闭页面后未发码。未向真实手机号发送短信，短信送达及最终登录尚未实测 |
| 登录与权限 | 11 项离线测试通过，覆盖号码绑定、重发限制、错误验证码、取消与会话确认。使用四端预加载脚本检查短信、扫码和网页登录入口。扫码生成和等待确认已在线复测 |
| 游客播放 | 多 P 导入、三档 AAC、请求头和 Range 通过。FFmpeg 解码整曲 269.769 秒，直接跳到第 152 秒后解码 8 秒。音乐区和全站搜索、短链、合集、评论、公开收藏夹读取通过 |

[首版播放和账号实测](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.0.0/VERIFICATION.md) · [1.0.1 图标更新](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/tag/v1.0.1)

## 宿主范围

- 以 Coda 0.1.7 的 PluginSDK 和原版预加载脚本为基准。使用 JavaScriptCore 和 QuickJS 运行 iOS、macOS、Android、Windows 四份配置，验证插件注册和无效曲目标识处理。三份补丁在对应源码快照通过应用检查。
- 未在四端 App 内逐一验证推荐页显示、短信登录、原生解码、手势拖动、网页授权或长时间后台播放。SDK v1 无通用播放请求头字段，部分网络需要重编译带补丁的宿主。Android 使用已有的有界 Range 和重新取流扩展。其他宿主需自行重新调用取流接口，插件无法替换播放器已打开的过期连接。
- 会员 FLAC、评论写入、重命名及授权过期后的重新登录未经线上验收。无独立音轨、受保护或仅有试看内容的稿件无法播放。SDK v1 暂无 MV 画面或动态封面调用入口。大收藏夹和系列可能超过宿主的单次调用时限。

## 复测

```sh
npm ci
npm test
npm run live
```

实时检查仅发起游客只读请求。可用 `node scripts/live.mjs --audio-only` 单独检查音频。四端入口测试另需设置 `CODA_ROOT`、`CODA_ANDROID_ROOT`、`CODA_WINDOWS_ROOT` 指向对应源码，以及 `JSC` 和 `QJS` 指向引擎命令，再运行 `npm run engines`。
