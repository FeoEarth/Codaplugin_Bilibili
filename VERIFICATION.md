# Bilibili 1.2.4 验证记录

[通用安装包](https://github.com/FeoEarth/Codaplugin_Bilibili/releases/download/v1.2.4/bilibili.codaplugin) · [插件源](https://raw.githubusercontent.com/FeoEarth/Codaplugin_Bilibili/main/index.json) · [上一版记录](https://github.com/FeoEarth/Codaplugin_Bilibili/blob/v1.2.3/VERIFICATION.md)

使用游客身份打开 [《都是你》第 9 P](https://www.bilibili.com/video/BV1914y1r7uk?p=9)。[原版 Coda 0.1.7 和插件 1.2.3](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49838413814) 播放这首歌时，超高和高音质在 4.992 秒结束，标准音质在 2.496 秒结束。

## 原版播放器验证

[在 iOS 26.2 模拟器测试 ADTS](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49873005440) 时，超高音质自然播放到 190.25 秒结束。三档都在播放 11 秒后跳到 152 秒，再跳回 36 秒。两次跳转后各播放约 6 秒，实际输出的音频与整曲对应位置吻合。[macOS 对照测试](https://github.com/FeoEarth/Codaplugin_Bilibili/actions/runs/49870993522) 中，ADTS 超高音质能起播并向前跳转，普通 M4A 的 Data URL 拖动后未恢复播放。

以上播放器测试使用实验插件。未使用 iPhone 真机，未完成 macOS 整曲复测。

## 发布包

1.2.4 根据音轨结构选择播放方式。用 Node.js 加载发布包，分别传入 iOS 和 macOS 平台标识，实取上述分 P 的三档音轨。插件生成的 Data URL 与模拟器实验所用代码的输出逐字节一致。FFmpeg 对照原始 DASH 音轨和转换后的音频，三档的 AAC 负载和解码 PCM 哈希均一致。

另测 BV1WKg3z5Ehi 和 BV1q4FTeBEMj 第 2 P，两个 Apple 平台均返回直连地址。Android 和 Windows 配置下《都是你》也保持直连。未在这些设备上重新安装发布包。

本地通过 TypeScript 检查和 18 项离线测试。下载发布页的安装包、两个 JSON 文件及 SHA256SUMS 后，可用 `shasum -a 256 -c SHA256SUMS` 核对。
