# OmniGate 文档索引

> 最后更新：2026-11-22 · 维护：Technical Writer
> 目标：让新成员 10 分钟内知道「读什么、信什么、还缺什么」。

## 1. 文档地图

| 文档 | 用途 | 读者 | 状态 |
|---|---|---|---|
| [README.md](../README.md) | 产品定位、安装、三步接入、API/配置/安全 | 使用者、评审 | **v0.3 有效** |
| [docs/INSTALL.md](INSTALL.md) | 图文安装、静默参数、常见问题 | 首次安装者 | **v0.3 有效** |
| [DESIGN.md](../DESIGN.md) | 架构、数据流、协议翻译、选型、对齐矩阵草稿 | 架构/开发 | 设计基线，实现状态见 `ARCHITECTURE-V0.3.md` |
| [docs/ARCHITECTURE-V0.3.md](ARCHITECTURE-V0.3.md) | v0.3 架构落地、路由分层、迁移与风险 | 架构/开发 | 已核对代码，随实现更新 |
| [VERIFY.md](../VERIFY.md) | 自验证据（75+16+17 例、压测、真机联调、安装包） | 评审/测试 | **v0.3 全绿**，命令可复跑 |
| [docs/PRD-v0.3.md](PRD-v0.3.md) | 北极星 TTFSC、P0/P1/P2 范围、验收标准 | 产品/评审 | 已交付主路径 |
| [docs/FEATURE-MATRIX-v0.3.md](FEATURE-MATRIX-v0.3.md) | 原版 26 项能力三态（复刻/优化/放弃） | 产品/评审 | 对照表 |
| [docs/V0.3-REVERSE-DEEP-REPORT.md](V0.3-REVERSE-DEEP-REPORT.md) | 原版技术栈与安全缺陷（R-01…R-05） | 安全/架构 | FastAPI 结论为准 |
| [docs/UI-v0.3.md](UI-v0.3.md) | 七页 IA、向导与客户端流程、设计 token、a11y | 前端/设计 | 与 `ui/index.html` 同步 |
| [docs/V0.3-RESEARCH-BRIEF.md](V0.3-RESEARCH-BRIEF.md) | 原版交互逆向 + 竞品调研 + 改造建议 | 产品/架构/前端 | 历史调研；cheroot 说法已由深度报告修正 |
| [docs/CODE-REVIEW-v0.3.md](CODE-REVIEW-v0.3.md) | 独立代码审查：5 个阻断项、安全与原创性核对 | 安全/评审 | 报告快照，处置见下 |
| [docs/CODE-REVIEW-RESOLUTION.md](CODE-REVIEW-RESOLUTION.md) | 5 个阻断项的修复回执与未解决项 | 安全/评审 | **逐项可核** |
| [docs/PROVENANCE.md](PROVENANCE.md) | clean-room 独立实现声明与原创性边界 | 合规/评审 | v0.3 有效 |
| [LICENSE](../LICENSE) / [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES.md) | MIT 许可证、Node 运行时与数据来源声明 | 所有人 | 已补 |
| [docs/screenshots/](screenshots/) | 控制台实拍（v0.3 概览/向导/接入/额度/深色/窄屏） | 所有人 | 6 张，v0.3 |

## 2. 建议阅读顺序

- **新加入的工程师**：README §0–3 → INSTALL → DESIGN §2/§4 → V0.3-RESEARCH-BRIEF §3。
- **产品/评审**：README §1 → V0.3-RESEARCH-BRIEF §0/§2.3/§3.5 → DESIGN §6。
- **安全/合规**：README §6 → V0.3-RESEARCH-BRIEF §1.1/§5/附录 B。

## 3. 团队交付物 ①–⑧ 状态

以 [V0.3-RESEARCH-BRIEF.md §4](V0.3-RESEARCH-BRIEF.md) 为准；简表：

| # | 交付物 | 状态 |
|---|---|---|
| ① | 逆向分析报告 | ✅ `V0.3-REVERSE-DEEP-REPORT.md`（407 行，含 file:line 与安全缺陷） |
| ② | 架构提炼文档 | ✅ `ARCHITECTURE-V0.3.md` + `DESIGN.md` |
| ③ | PRD + 功能对齐矩阵 | ✅ `PRD-v0.3.md` + `FEATURE-MATRIX-v0.3.md` |
| ④ | 架构蓝图与技术选型 | ✅ `ARCHITECTURE-V0.3.md`（路由分层/降级/迁移） |
| ⑤ | 源码 + 构建说明 | ✅ v0.3 源码 + `packaging/build-installer.mjs` |
| ⑥ | 原创性与质量审查报告 | ✅ `CODE-REVIEW-v0.3.md`（不通过→5 项已处置见 `CODE-REVIEW-RESOLUTION.md`）+ `PROVENANCE.md` |
| ⑦ | 功能对齐/性能基准报告 | ✅ `VERIFY.md`：75+16+17 全绿，压测 418.6 req/s / p50 34ms（多次 204–418，受宿主争用） |
| ⑧ | README/使用与部署文档 | ✅ README v0.3 章节 + INSTALL + UI 文档 |

## 4. 证据约定

- **E1**：本机文件直接读取，必须给 `file:line` 或路径。
- **E2**：网络抓取成功（HTTP 200），给 URL + 原文行。
- **E3**：仅公开入口/记忆，未验证；不得作为验收依据。

## 5. 维护规则

1. 功能 PR 必须同 PR 更新 README 对应章节；破坏性变更必须加迁移说明。
2. 每个版本发布前跑一次链接检查（README 内 `docs/` 链接、截图路径）。
3. 新增长文档先在本索引登记，再写正文；状态列必须诚实（有/部分/缺）。
4. 文档中的命令必须可复制执行；不能执行的给“未验证”标记。
