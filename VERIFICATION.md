# Bilibili 1.2.6 验证记录

[通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.6/bilibili.codaplugin) · [插件源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [上版记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.2.5/VERIFICATION.md)

## 收藏夹与登录

- 公开收藏夹 `44233921` 的封面可读取，卡片和详情均为 235 首。单个收藏夹缺页、备用播放列表不完整、空收藏夹、登录切换、限流和验证提示用模拟响应检查。未取得反馈用户的私有收藏夹响应。
- 用 Chromium 按四端的网页登录配置访问 B 站官方页面，切换中国香港 +852、日本 +81、加拿大 +1，均能返回短信表单并切换到密码登录。测试阻止了发码请求。
- 真实二维码生成后首次轮询为等待扫码。未用私人账号扫码确认、接收验证码、修改收藏或完成真实人机验证。

## 游客播放与搜索

运行 `node --use-env-proxy scripts/live.mjs`，通过真实 CDN 检查三档音质、请求头、非零起点 Range 读取和拖动。FFmpeg 完整解码了《都是你》第 9 P 的三档 AAC 音频，时长均约 190 秒。多 P 样本展开为 100 首，BV 和 AV 导入结果一致。

音乐区和全站搜索各返回 20 首。短链接、搜索建议、推荐封面、榜单、合集、相关音乐和评论可读取。歌词样本没有可用歌词。

## 构建与兼容性

`npm ci` 后运行 `npm run stage-release`，TypeScript 检查和 36 项离线测试通过。QuickJS 加载 Android 和 Windows 宿主脚本，JavaScriptCore 加载 iOS 和 macOS 宿主脚本，均通过注册与调用检查。Apple 短信入口补丁通过 `git apply --check`，未编译该补丁。未在四端真机安装本版。
