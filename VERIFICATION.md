# Bilibili 1.2.0

[下载通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.0/bilibili.codaplugin) · [订阅源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [宿主兼容说明](https://github.com/FeoEarth/Codaplugin_Bilibili/tree/v1.2.0/compat)

- 更新后刷新一次音乐库。收藏夹优先使用 B 站封面，缺图时从有效投稿补图。空收藏夹保留默认图。
- 搜索结果批量读取 CID，合并重复查询，输入联想等停顿后再请求。限流会提示等待时间，人机验证会提示搜索 `B站验证`。原版宿主和带补丁宿主的操作见[搜索遇到验证](https://github.com/FeoEarth/Codaplugin_Bilibili/tree/v1.2.0#搜索遇到验证)。
- 传给 Coda 的歌名会去掉画质和宣传语，保留翻唱、现场、混音等版本。多 P 仍按 BV 和 CID 区分。支持歌词多时间标签、偏移量和明确标为歌词翻译的时间轴。

## 实测

| 项目 | 结果 |
| --- | --- |
| iOS | iPhone 17 Pro 模拟器（iOS 26.2）已验证原版 Coda 的插件加载、登录入口注册、封面解码、多 P 导入和录音匹配。测试 CDN 在没有播放请求头时返回 403。带音频请求头和验证补丁的宿主首轮遇到 CDN 证书错误。保留系统证书校验，在另一台运行器上[三项测试全部通过](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49648282605)，包括整条音轨、从中点请求的内容逐字节比对和 AVFoundation 从第 152 秒开始解码。未做真机手势测试。 |
| 游客播放 | Linux 从 `BV1q4FTeBEMj` 读出 100 个分 P，第二首为周杰伦《晴天》。三档 AAC、带请求头的非零 Range 和开放区间请求均通过。FFmpeg 解码 269.769 秒，从第 152 秒直跳后又解码 8 秒 |
| 收藏夹 | 对公开收藏夹 `44233921` 发起无登录凭证的读取。简表无封面，分页接口返回了图片。Coda 尺寸参数下返回 HTTP 200，221 个收藏展开为 235 个分 P 曲目。未使用私人账号复测 |
| 搜索 | 已取得游客标识后，音乐区搜索「夜曲」返回 20 条，共 2 次请求。全站返回 19 条，共 4 次请求。立即重复查询均未再访问网络。短链、建议、推荐封面、合集、相关音乐和评论读取通过 |
| 验证 | 使用真实搜索接口返回的验证凭据注册挑战，在 Chromium 中显示极验题面并取消。未代答，服务器放行和自动接续仅做离线分支测试。浏览器会话不会自动同步到插件 |
| 歌词 | 用整理后的曲名与歌手，通过原版网易云插件 1.1.0 游客接口查询，按同名、同演唱者及时长筛选。《云烟成雨》返回 46 行定时歌词，《水星记》返回 49 行和 YRC。未验证逐句同步。周杰伦《晴天》《夜曲》本次前十条候选中没有合适版本 |
| 登录 | 复测了二维码生成、首次轮询和取消。未重发短信或重新扫码确认。[首版账号和临时收藏夹实测](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.0.0/VERIFICATION.md)与[短信验证记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.1.0/VERIFICATION.md)单独保留 |

16 项离线测试通过。用 JavaScriptCore 和 QuickJS 加载了四端宿主的预加载脚本。可选补丁在对应源码快照通过应用检查。Windows 宿主副本通过 Kotlin 编译，构建时在临时副本补充了三项通过 Maven Central 核对的依赖元数据校验值。Android 读取器用真实 CDN 验证了起播、跳转和回退，未编译含验证补丁的 Android App。

## 限制

未在四端真机上逐一验证界面、长时间后台播放或登录。部分 CDN 需要宿主传递播放请求头。SDK v1 无通用音频请求头、MV 画面和动态封面接口。已打开的过期连接需宿主重新取流。会员 FLAC、短信送达、评论写入及登录过期后的恢复未做在线验收。

## 复测

```sh
npm ci
npm test
npm run live
sha256sum --check SHA256SUMS
```

`npm run live` 需要 FFmpeg，只使用游客接口。GitHub Actions 的 Coda iOS simulator 可在 macOS 运行器上复测。插件未附作者签名，安装包 SHA-256 为 `3c77667130d24c50521ca730bcf04271b17884ffbd8f5dc991c6107dfac58019`。
