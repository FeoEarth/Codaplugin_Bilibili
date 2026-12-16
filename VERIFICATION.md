# Bilibili 1.2.2 实测记录

[通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.2/bilibili.codaplugin) · [插件源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [上一版记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.2.1/VERIFICATION.md)

## 歌单曲目数

在 Coda 的歌单搜索中输入 `fid:44233921`，然后打开详情。以下是本轮游客实测，公开歌单的内容会随时间变化。

| 项目 | 1.2.1 | 1.2.2 |
| --- | ---: | ---: |
| 封面显示 | 221 首 | 235 首 |
| 详情列表 | 235 首 | 235 首 |
| 首次获取封面信息和完整列表的接口请求次数 | 24 | 6 |

- 核对了全部 235 个 BV 号和 CID 的组合，曲目和顺序都没变。216 个有效投稿中有 11 个多 P 视频，展开后多出 19 首。新版通过 B 站播放列表接口批量读取分 P。上表包含首次游客初始化，未计入图片下载。紧接着打开详情无需再次请求列表。
- 从收藏夹选取 `BV1it411R7xW` 的第 2 个分 P，对照直接导入结果，CID 和时长一致。用插件的 iOS 播放地址读取整轨，FFmpeg 解码得到 140.821 秒。
- 热歌榜、热歌 MV、音乐区推荐的封面与列表分别为 20、6、20 首。另核对了一份 100 P 的投稿和一个 21 首的合集，两者的封面数字均与详情相符。

## 回归

- [原版 Coda 0.1.7 模拟器测试](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49720278341)在 iPhone 17 Pro（iOS 26.2）上通过全部 4 项。宿主读取的歌单封面曲目数、详情中的曲目数和列表长度一致，封面图片解码正常。原生播放引擎起播《海阔天空》并跳转到第 152 秒后继续播放。另用原生读取器比对《晴天》的整轨和中点读取结果，AVFoundation 从第 152 秒解码成功。测试静音，未应用宿主补丁。
- 用真实游客请求检查了 BV、AV、短链接、100 个分 P、三档 AAC、搜索、建议、推荐、评论、二维码生成和首次轮询。按 Android 和 iOS 的请求方式分别读取《晴天》整轨和中间片段，整轨解码得到 269.769 秒。
- 18 项离线测试通过，覆盖默认收藏夹、订阅、空列表、失效投稿、跨页重复、批量接口异常回退，以及取消收藏后重新计数。JavaScriptCore 和 QuickJS 分别加载了四端宿主预加载脚本。
- 本轮未使用私人账号复测收藏写入，也未做 iPhone 真机听音。详见[首版扫码与收藏验证](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.0.0/VERIFICATION.md)和[短信验证记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.1.0/VERIFICATION.md)。

## 复测

```sh
npm ci
npm test
npm run live
sha256sum --check SHA256SUMS
```

在 GitHub Actions 运行 Coda iOS simulator，关闭 compatibility 选项即可验证原版宿主。插件包未附作者签名，SHA-256 为 `64ba9dbd9615f53647dad880efa6a1dc5a5ad375428c336f60a763cc764ab1d3`。
