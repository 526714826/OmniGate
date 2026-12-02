# 安装与首次使用（Windows）

> 目标读者：只想把 OmniGate 装到电脑上、把几个平台的免费额度用起来的人。全程不需要管理员权限，不需要自己装 Node.js，不需要 Git。

## 一、系统要求

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11（64 位） |
| 权限 | 普通用户即可，**不需要管理员** |
| 依赖 | 无。安装包内置 Node 运行时（v25，87 MB），占用磁盘约 130 MB |
| 网络 | 首次要能访问 127.0.0.1:8787；上游平台按需联网 |
| 端口 | 默认 8787，只监听 127.0.0.1，不对外网开放 |

## 二、方式 A：用安装包（推荐）

1. 双击 `dist/OmniGate-Setup-0.3.2.exe`。
2. 如果弹出 Windows SmartScreen 的「Windows 已保护你的电脑」，点 **更多信息 → 仍要运行**（安装包没有代码签名证书，这是正常提示）。
3. 确认安装位置（默认 `%LOCALAPPDATA%\Programs\OmniGate`），勾选「创建桌面快捷方式」「安装完成后立即启动」。
4. 点 **开始安装**，等进度条走到 100%（约 5–15 秒）。
5. 首次启动会自动拉起本地网关并打开控制台窗口（Edge/Chrome 的应用窗口）。

安装完成后：

| 位置 | 内容 |
| --- | --- |
| `%LOCALAPPDATA%\Programs\OmniGate` | 程序本体：`OmniGate.exe`（启动器）、`app\`（网关 + 内置 node）、`uninstall.exe` |
| `%LOCALAPPDATA%\OmniGate` | 你的数据：`providers.json`（供应商与 Key）、`omnigate.db`（调用记录）、`server.log`、浏览器配置 |
| 桌面 / 开始菜单 | `OmniGate` 快捷方式 |
| 设置 → 应用 | 「OmniGate」条目，可直接卸载 |

如果所在环境不允许写 `%LOCALAPPDATA%`（极少数受管控的机器），安装器会自动把数据目录回退到 `<安装目录>\data`，并在安装目录留下 `install-warnings.log` 说明跳过了哪一步，功能不受影响。

## 三、方式 B：便携版（解压即用）

1. 把 `dist/OmniGate-0.3.2-portable.zip` 解压到任意目录（U 盘也行）。
2. 双击 `OmniGate.exe`（或 `start.cmd`）。
3. 数据就落在解压目录的 `data\` 下，随文件夹一起搬走。

便携版不写注册表、不建快捷方式、不进「设置 → 应用」；不用了就整个目录删掉。

## 四、首次使用四步

1. **打开控制台**：启动后浏览器会打开 `http://127.0.0.1:8787`（没自动打开就手动访问）。
2. **跟着首启向导走**：选平台 → 按卡片步骤拿 Key → 粘贴后点「测试并保存」（会真的打一次上游，失败会给出中文原因）。没有 Key 就点「跳过，直接接客户端」。
3. **接客户端**：向导第 3 步或「快速接入 → 客户端」里复制 Base URL 与 Key；ChatBox / Cherry Studio / LobeChat / Open WebUI / Cline / Claude Code 都有现成片段，复制后点「测试连接」看是否真的通。
4. **开始用**：进「对话台」直接发一句话验证；或者把客户端指向本地接口（见下）。

## 五、把第三方客户端接到本地

网关同时提供三种协议的入口，同一个端口：

| 协议 | Base URL | 说明 |
| --- | --- | --- |
| OpenAI 兼容 | `http://127.0.0.1:8787/v1` | Chat Completions / Embeddings，绝大多数客户端默认支持 |
| Anthropic | `http://127.0.0.1:8787` | /v1/messages |
| Gemini | `http://127.0.0.1:8787/v1beta` | /v1beta/models/{model}:generateContent |

API Key 填什么：默认没有开启鉴权，随便填一个非空字符串（例如 `123`）即可；想要多设备/多人隔离时，在「虚拟 Key」页签发带预算和限速的真 Key，再在配置里把 `auth.enabled` 打开。

模型名：用 `free/auto`（免费池全自动）、`auto`（全部供应商按优先级自动挑）、`free/smart`、`free/fast`，或者直接写某个平台的具体模型名。

## 六、启动 / 停止 / 开机自启

| 操作 | 做法 |
| --- | --- |
| 启动 | 双击桌面 `OmniGate`（已在跑就只打开控制台窗口） |
| 停止 | 任务管理器结束 `node.exe`，或命令行执行 `"%LOCALAPPDATA%\Programs\OmniGate\OmniGate.exe" --stop` |
| 查状态 | `OmniGate.exe --status`（在跑返回 0，没跑返回 3） |
| 开机自启 | 把桌面快捷方式复制到 `shell:startup` 目录（当前用户启动项） |

## 七、卸载

- 常规：设置 → 应用 → OmniGate → 卸载。
- 或者运行 `%LOCALAPPDATA%\Programs\OmniGate\uninstall.exe`。
- 卸载时会问「保留配置与调用记录」：勾着就只删程序，重装后 Key 和记录还在；去掉勾就一起清掉。

## 八、命令行参数（给批量部署用）

| 参数 | 作用 |
| --- | --- |
| `/S`、`--silent` | 静默安装：不弹窗、默认建桌面和开始菜单快捷方式、装完不启动 |
| `--dir=<路径>` | 指定安装目录（也可以用环境变量 `OMNIGATE_INSTALL_DIR`） |
| `uninstall.exe /S` | 静默卸载，默认保留数据 |
| `uninstall.exe /S /keepdata` | 静默卸载并保留数据（与默认一致，写出来更明确） |
| 环境变量 `OMNIGATE_PORT` | 换端口，例如 `OMNIGATE_PORT=9000` |

静默安装示例：

```bat
set OMNIGATE_INSTALL_DIR=D:\Apps\OmniGate
OmniGate-Setup-0.3.2.exe /S
```

## 九、常见问题

| 现象 | 处理 |
| --- | --- |
| 双击没反应 | 看 `%LOCALAPPDATA%\OmniGate\server.log`；若是端口被占，用 `OMNIGATE_PORT` 换一个 |
| 安装时报 UnauthorizedAccessException（路径在 AppData/Programs） | 旧 0.3.0 包可能被 Windows 标记为低完整性；直接用 0.3.2，或对旧包执行 `icacls "OmniGate-Setup-0.3.0.exe" /setintegritylevel Medium` 后再运行 |
| 接入平台后想改 Key / 地址 / 模型 | 「提供商」页对应行点「编辑」，自动回填；Key 留空=保留原 Key，填新值=替换；「快速接入」已接入卡片也有「改地址 / 模型」直达 |
| 控制台打不开 | 手动访问 `http://127.0.0.1:8787`；确认没杀毒软件拦住 `node.exe` |
| 保存 Key 后仍报 missing api key | 检查 Key 是否带平台前缀、是否多了空格；「额度与用量」里该平台应显示已配置 |
| 调用返回 429 / 冷却 | 免费额度被限流，网关会自动换下一家；「额度与用量」里能看到每家的冷却倒计时，日志详情里有被排除的候选与原因 |
| 想彻底重来 | 退出程序，删掉 `%LOCALAPPDATA%\OmniGate`，重新启动即可 |

## 十、边界（请先读这一段）

- OmniGate 只做**本机协议转换 + 调度**，所有模型调用都是你自己账号的官方额度，不破解任何客户端、不共享他人账号、不绕过平台限流。
- 免费额度是平台给的试用额度，随时可能调整；本程序不承诺「无限量」，也不做多账号刷额度。
- 网关默认只监听 127.0.0.1；要给别人用请自行加反代、鉴权和网络隔离，并承担相应责任。
