# 宿主兼容补丁

四端共用同一个插件包。这里的补丁供宿主维护者使用，安装插件不会改动 App。

## 音频请求头

SDK v1 只把音频 URL 交给播放器。插件会用 4 KiB 的 Range 请求检查主备地址，优先选无需额外请求头的 CDN。Apple 和 Windows 路径再用 1 KiB 的尾段检查开放区间请求。部分 CDN 只接受带固定 Referer、Origin 和浏览器 User-Agent 的请求，这时需要宿主补丁。

补丁适用于下表中的源码版本。没有修改原仓库或发布宿主安装包。Android 和 Windows 补丁只包含新增代码，依赖准确行号。请用脚本核对版本，避免把补丁应用到其他位置。

| 目标 | 仓库 | 提交 |
| --- | --- | --- |
| android | FeoEarth/Coda_Android | `e4502bc` |
| windows | FeoEarth/Coda_Windows | `b484893` |
| apple | Wow-CaiCai/Coda 0.1.7 | `1e8deb6` |

在本插件仓库选择对应平台的命令。先检查版本，再用 `--apply` 修改本地宿主工作树。

iOS 从 1.2.1 起、macOS 从 1.2.3 起优先使用移动端 DASH 地址。macOS 会跳过仅在附带网页请求头时才能访问的地址。若 iOS 只能取得需要额外请求头的网页地址，宿主维护者可应用 [apple.patch](apple.patch)，然后用 Xcode 重新构建 Coda。

```sh
node compat/apply.mjs apple /path/to/Coda
node compat/apply.mjs apple /path/to/Coda --apply
```

Android 仅在现有宿主无法播放时按需应用。

```sh
node compat/apply.mjs android /path/to/Coda_Android
node compat/apply.mjs android /path/to/Coda_Android --apply
```

补丁按 HTTPS 目标域名决定固定头，不读取插件提供的任意头或账号 Cookie。Android 和 Windows 逐跳重新检查，并识别 URL 的 `deadline`。Apple 覆盖探测、预取、缓存读取和流式播放。起播和预取没有指定范围时，默认从第一个字节读取（`Range: bytes=0-`），保留播放器指定的探测和跳转范围。Android 现有的 `boundedRanges` 和 `refreshAudio` 扩展只在该平台使用。

## 短信登录区号

Apple 版 Coda 0.1.7 的原生表单固定为 +86，插件收到号码前宿主已完成校验。其他区号可以直接从「网页登录」进入 B 站的国家和地区列表，无需修改宿主。

[可选的入口补丁](apple-sms.patch)给同时提供短信和网页登录的平台加一条跳转提示。用户仍需点「打开登录网页」。补丁只改登录界面，不转交已填写的手机号或验证码。在插件仓库里可单独检查和应用到上表的 Apple 版本。

```sh
git -C /path/to/Coda apply --check "$PWD/compat/apple-sms.patch"
git -C /path/to/Coda apply "$PWD/compat/apple-sms.patch"
```

## 搜索人机验证

原版宿主限制交互网页出现的位置。要让用户直接在搜索里答题，在上面的命令中加上 `--verification`，会一起检查或应用音频头和验证补丁。以 Apple 宿主为例。

```sh
node compat/apply.mjs apple /path/to/Coda --verification
node compat/apply.mjs apple /path/to/Coda --verification --apply
```

只有 Bilibili 单曲搜索第一页的 `B站验证` 指令会启用验证窗口，最长 210 秒。使用隔离的网页环境，保留原有权限检查。Android 和 Windows 还要允许交互登录页面。账号 Cookie 和验证凭据留在插件网络层，极验页面仅接收出题参数。关闭窗口会取消当前验证。

Android 的读取器和音频请求头函数已独立编译并用真实 CDN 测过。验证范围详见[发布记录](../VERIFICATION.md)。补丁与宿主使用同一 AGPL 许可，Apple 补丁的上下文来自 Coda 贡献者。
