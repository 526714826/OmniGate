# PROVENANCE — 独立实现声明

OmniGate 是围绕公开协议（OpenAI Chat Completions、Anthropic Messages、Google Gemini generateContent）编写的独立网关实现。

## 边界
- 不反编译、不修改、不分发原「AI 模型网关」客户端的二进制或资源。
- 不读取、不复用原版的 license/激活、云端编排、UI 模板、图片与文案。
- 对原版的分析仅限**可观察的外部行为与公开静态文本**（安装目录内明文可读的模板/示例配置/模型元数据），用于理解产品需求；实现为 clean-room 重写。
- 不提供多账号薅额度、绕过限流、转卖额度或规避平台条款的能力。免费池只聚合各平台**官方公开的免费额度**，并把额度耗尽翻译成可读的冷却原因。

## 原创性核对
v0.3 代码审查对原版 UI 提取件与本项目 ui/index.html 做了标识符、中文串与字符三元组比对：id 交集 2/81，≥4 字中文串交集 2 条，三元组 containment 0.0513、Jaccard 0.0243；未发现逐字节复制。审查报告：docs/CODE-REVIEW-v0.3.md。

## 许可证
本项目代码 MIT；随包分发的 Node.js 运行时遵循其自身许可证，见 THIRD_PARTY_NOTICES.md。
