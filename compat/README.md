# 宿主的音频请求头

SDK v1 只把音频 URL 交给播放器。插件会用 4 KiB 的 Range 请求检查主备地址，优先选无需额外请求头的 CDN。Apple 和 Windows 路径再用 1 KiB 的尾段检查开放区间请求。部分 CDN 只接受带固定 Referer、Origin 和浏览器 User-Agent 的请求，这时需要宿主补丁。

补丁适用于下表中的源码版本。没有修改原仓库或发布宿主安装包。Android 和 Windows 补丁只包含新增代码，依赖准确行号。请用脚本核对版本，避免把补丁应用到其他位置。

| 目标 | 仓库 | 提交 |
| --- | --- | --- |
| android | FeoEarth/Coda_Android | `e4502bc` |
| windows | FeoEarth/Coda_Windows | `b484893` |
| apple | Wow-CaiCai/Coda 0.1.7 | `1e8deb6` |

在本插件仓库运行以下命令。第二条会修改指定的本地宿主工作树，之后按该宿主的说明重新构建。

```sh
node compat/apply.mjs android /path/to/Coda_Android
node compat/apply.mjs android /path/to/Coda_Android --apply
```

补丁按 HTTPS 目标域名决定固定头，不读取插件提供的任意头或账号 Cookie。Android 和 Windows 逐跳重新检查，并识别 URL 的 `deadline`。Apple 覆盖探测、预取、缓存读取和流式播放。Android 现有的 `boundedRanges` 和 `refreshAudio` 扩展只在该平台使用。

三份补丁已在对应提交检查并在源码副本应用。Android 的读取器和补丁中的 Kotlin 请求头函数已独立编译，用真实 CDN 测过。未编译整套宿主，未做真机测试。补丁与宿主使用同一 AGPL 许可，Apple 补丁的上下文来自 Coda 贡献者。
