# 来源与许可

本插件采用 AGPL-3.0-or-later，见 LICENSE。图标为本项目绘制，商标和媒体内容归各自权利人所有。

- [Coda PluginSDK](https://github.com/Wow-CaiCai/Coda/tree/1e8deb626ff2b2d270bd967a2a9e1c8f674b8c4c/PluginSDK) 的 coda.d.ts 原样收录用于类型检查。版权归 Coda 贡献者所有，AGPL-3.0-or-later。SDK 注明接口参考 folia-major 的 Folium 2。
- [Codaplugin_YTMusic](https://github.com/FeoEarth/Codaplugin_YTMusic/tree/f2d39c5c6866fb8dcd0e128cff8b618815ba7649)，FeoEarth 和贡献者，AGPL-3.0-or-later。沿用 TypeScript 配置、构建、分发和工作流设计，已改为 Bilibili 包。
- TypeScript、esbuild 和 fflate 仅供开发及打包。插件包内没有第三方运行时库。
- 短信登录按照[哔哩哔哩登录页](https://passport.bilibili.com/login)的流程，在隔离的登录窗口加载[极验](https://www.geetest.com/)官方验证组件。组件由服务商在线提供，未打入插件包。

接口调研仅核对请求及数据含义。未复制下列实现或资源。

- [AprDeci/bili-music](https://github.com/AprDeci/bili-music/tree/487df711430272649cd6126d6069a4f83334c623)，MIT。WBI、DASH、空间和收藏夹。
- [NaivG/bilimusic](https://github.com/NaivG/bilimusic/tree/4ba71bda3f131ebb75b7afc9483ded8b6ad89f54)，AGPL-3.0。音乐分区、榜单、收藏和登录。
- [HanversionOvO/BiliMusic](https://github.com/HanversionOvO/BiliMusic/tree/071a485cc50ae9012ae5cfad246270fa55396dae)，该版本未找到明确许可。仅核对 Web 扫码与请求头。
- [nilaoda/BBDown 1.6.3](https://github.com/nilaoda/BBDown/tree/45622f79cd766e0fc6f5cbd49fcf4960340f35c3)，MIT。当前主分支已归档，核对标签中的 Web 取流参数和移动端 DASH 消息字段。PlayViewUnite 使用本项目编写的 TypeScript 编解码器。
- [coda-plugins](https://github.com/GJY1026/coda-plugins/tree/8e36b101598de5239e98bd51ac2504b84bbb78e5) 的网易云、QQ、酷狗、汽水和波点插件用于对照格式及音质返回值。仓库根目录无统一许可，未分发其中的代码。
