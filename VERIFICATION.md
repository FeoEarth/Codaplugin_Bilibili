# Bilibili 1.2.5 验证记录

[通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.5/bilibili.codaplugin) · [插件源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [1.2.4 播放器测试记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.2.4/VERIFICATION.md)

## 网络与账号

运行 `npm run stage-release`，TypeScript 检查和 27 项离线测试通过。用模拟响应检查了登录失效、请求校验失败、限流、明确验证、未知风控及宿主拒绝显示验证页。重点检查了出错后的下一次操作，包括打开收藏夹、切换账号、继续搜索和重复提交收藏。

## 游客实测

用 Node.js 加载打包后的插件，运行 `node --use-env-proxy scripts/live.mjs`。音乐区和全站搜索各返回 20 首。短链接、搜索建议、推荐、榜单、合集、相关音乐和评论可读取。歌词样本没有可用歌词。公开收藏夹 44233921 的卡片和详情都显示 235 首。二维码生成后首次轮询为等待扫码。

通过真实 CDN 请求检查了三档音质、请求头、非零起点的 Range 读取和拖动。FFmpeg 完整解码了《都是你》第 9 P 的三档 AAC 音频，时长均约 190 秒。

## 覆盖范围

QuickJS 加载 Android 和 Windows 宿主脚本，JavaScriptCore 加载 iOS 和 macOS 宿主脚本，均通过插件注册与调用检查。未在四端真机安装本版。未用私人账号扫码确认、发送短信、修改收藏或触发真实人机验证。
