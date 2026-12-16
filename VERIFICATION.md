# Bilibili 1.2.1 实测记录

[通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.1/bilibili.codaplugin) · [插件源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [上一版记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/a9937987d35e7a54dc0b5b4d7fdb9a529863ee0b/VERIFICATION.md)

## iOS 播放

iOS 先通过 WBI 确认播放权限、分 P 和可选音质。移动端接口按 AV 和 CID 取得同一音轨的主备地址。插件核对时长、音轨编号、文件路径和字节数，检查音频初始化信息和开放区间读取。只向 Coda 传递原始 CDN 地址和音频信息。移动端接口使用游客请求，不接收账号 Cookie。

| 测试 | 结果 |
| --- | --- |
| [原版 Coda 0.1.7 模拟器](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49678413726) | iPhone 17 Pro（iOS 26.2），未应用宿主补丁，4 项测试通过。插件激活和收藏夹封面解码正常。Coda 播放引擎用移动端地址起播《海阔天空》，跳到第 152 秒后进度继续前进。《晴天》通过原生读取器整轨和中点读取比对，AVFoundation 从第 152 秒解码成功。测试静音。 |
| 《海阔天空》 `BV1WKg3z5Ehi` | 在 Linux 测试程序中模拟首个 CDN 连接失败，随后从真实备用 CDN 读取音频。三档 AAC 共用一次移动端请求，整轨和中点读取均返回 206，后半段字节一致。三档在第 152 秒均解码出 2 秒音频。 |
| 《晴天》 `BV1q4FTeBEMj?p=2` | 用 JavaScriptCore 加载原版预加载脚本，通过测试程序联网。播放器不传 Referer 时，起始两字节请求返回 206，无 Range 的整轨请求返回 200，从第 2,878,815 字节开始读取返回 206。另用 FFmpeg 解码整轨 269.769 秒。 |

## 回归

- Android 仍按指定范围读取。《晴天》整轨解码 269.769 秒，从中间分片继续解码 134.769 秒。
- 两种搜索模式、搜索建议、短链接、推荐封面、合集、相关推荐、评论、公开收藏夹和登录二维码首次轮询均通过游客实测。
- 17 项离线测试通过。JavaScriptCore 和 QuickJS 分别加载了四端预加载脚本。另见[首版扫码与收藏验证](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.0.0/VERIFICATION.md)和[短信验证记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.1.0/VERIFICATION.md)。

## 范围

本轮未做 iPhone 真机听音和手势测试，未使用私人账号复测登录、收藏写入或会员 FLAC。移动端未提供相同的可用音轨时，会继续检查网页端地址。若所有可用地址都需要播放器额外设置请求头，SDK v1 仍有局限。若原版播放器无法读取已授权的 FLAC 地址，插件会尝试同一分 P 的 AAC 并报告实际音质。

## 复测

```sh
npm ci
npm test
npm run live
sha256sum --check SHA256SUMS
```

在 GitHub Actions 运行 Coda iOS simulator，关闭 compatibility 选项即可验证原版宿主。插件包未附作者签名，SHA-256 为 `6e93283d1193b25100238fd1c647dedb8d2d2c4ba21c9f8fd33c3ba2b7300eba`。
