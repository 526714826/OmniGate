# Third-Party Notices

OmniGate 自身以 MIT 许可证发布（见仓库根目录 LICENSE）。

## 运行时
- **Node.js**（随 Windows 安装包分发 node.exe）：MIT 等多项许可证，版权归 Node.js contributors / OpenJS Foundation。
  安装包只做原样分发，未修改二进制。许可证全文见 https://nodejs.org/en/about/website 与 Node 发行包内 LICENSE。

## 依赖
- 运行时**零第三方 npm 依赖**，仅使用 Node 内置模块（http / fs / sqlite 等）。
- 安装器使用 Windows 自带的 .NET Framework C# 编译器构建，不分发第三方二进制。

## 数据与灵感来源
- 免费平台目录（config/catalog.json）中的平台名称、注册地址、模型名来自各平台公开文档，仅用于互操作与导航；商标归各自所有者。
- 路由/免费池设计参考了公开的网关实践与 dsh-model（MIT）等项目思路，代码为独立实现，未逐字复制。
- 本项目为 clean-room 独立实现：不包含原「AI 模型网关」客户端的代码、模板、图片或其它资产，也不包含其 license/激活逻辑。详见 docs/PROVENANCE.md。
