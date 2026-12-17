# OCS AI 桌面版（Windows x64 便携版）

> 交付文件：[OCS-AI-Desktop-1.0.0-portable.exe](dist/OCS-AI-Desktop-1.0.0-portable.exe)（约 231 MiB）
> SHA-256：`B4093A4587E995EE97325EF8013DB5227865093D57A0CCFF403374324D68D646`（含自定义图标）
> 已另外复制到纯英文目录：`E:\OCS-AI\OCS-AI-Desktop-1.0.0-portable.exe`（推荐直接双击这一份）。
>
> ⚠️ **必须放在纯英文（ASCII）路径下运行**。本机实测：EXE 位于 `E:\工程文档\...` 这类含中文的路径时，
> Electron/Chromium 会在启动沙箱时直接崩溃（退出码 2147483651，窗口一闪都不出）；同一份 EXE 复制到
> `E:\OCS-AI\` 后双击可正常打开。数据目录（`OCS-Data`）放在中文路径下没有问题。
>
> 若本机已有命令行版服务占用 8788 端口（旧 `server.js` / `start.cmd`），请先在它的窗口按 Ctrl+C，
> 或用任务管理器结束那个 node 进程；桌面版不会强制结束外部服务，会显示为「外部服务 · 当前仅查看」。

## 第一次运行

1. 将 `OCS-AI-Desktop-1.0.0-portable.exe` 放到有写入权限的文件夹，再双击。
2. **DeepSeek**：填写接口地址、自己的 API Key 和模型 ID，点击保存，再测试连接。
3. **ChatGPT/Codex 订阅**：选择 OpenAI Codex，点击「登录 Codex」。界面会出现醒目的“设备码登录”面板并自动打开登录网页：在网页中输入面板里的一次性验证码（可点“复制验证码”），用自己的 ChatGPT 账户完成验证；登录最长等待 10 分钟。模型可手动输入，例如账户中实际可用的 GPT 模型 ID；建议列表并不证明账户已开通该模型。
4. 保存配置，启动服务，点击「复制 OCS 配置」，粘到 OCS 的自定义题库配置中。
5. 图片题在 OCS 高级设置中开启「图片题优化」。

程序不会替你开始作业或提交答案；需自行在 OCS 面板操作。

## 六项界面功能

- 服务启动/停止、健康与端口状态；关闭窗口会停止本应用启动的服务。
- DeepSeek API / OpenAI Codex 订阅提供商切换，独立模型设置。
- API Key、接口地址、服务端口和缓存开关配置；现存 Key 不回显，输入框留空保留原 Key。
- 连接测试、实时进程日志；日志会遮盖常见密钥格式。
- OCS 题库配置一键复制（单参数 `handler`）。
- 缓存搜索、查看、清空；查看的是约每 30 秒写盘的快照，不中断服务。

切换模型会使用独立缓存键，避免把另一模型的旧答案误当成新结果。

## Codex 与 DSH 的关系

桌面版调用固定版本的 **OpenAI 官方 Codex CLI 0.178.0**，使用你自己的 ChatGPT/Codex 订阅。

- 不读取或复制 DSH 凭据，不依赖 DSH 常驻。
- 登录由官方 CLI 自己管理；认证目录为 `%LOCALAPPDATA%\OCSAI\Codex`，不随便携 EXE 分发。
- 订阅登录与 OpenAI API Key 计费不同；可用模型、图片支持和额度受账户套餐及服务端限制。
- 模型建议仅供填写；请用「测试连接」确认实际账户可用性。
- 本版使用独立临时工作目录、只读沙箱，并关闭 CLI 中已公开的 shell / 搜索 / hooks / MCP 等相关功能；按 JSON Schema 提取答题结果。不是通用编程代理界面。
- OCS 通常等待约 60 秒；单次 Codex 调用限制约 50 秒。复杂推理可能超时，应降低推理强度。
- 未替用户完成账户登录，最终订阅实机验证须在应用中登录后执行。

## 配置与隐私

便携版在 EXE 同目录创建 `OCS-Data`，保存自己的配置、缓存和日志。源码开发版默认在 Electron 用户数据目录创建同名目录。

发行包**不包含**项目现有的 `config.json`、API Key、题目日志、缓存或任何账号登录状态。现有命令行版保持独立，若占用同一个端口，请先在其启动窗口停止它；桌面版不会结束外部服务。

API Key 保存于本地配置文件中（非加密保险库），不要分享 `OCS-Data`。题目和图片会发送至所选模型服务；「本地服务」不代表离线推理。官方登录设备码仅用于你自己的当前登录，请勿分享。

## 构建

```powershell
npm install
npm run desktop
npm run build:portable
```

构建会把 npm 中的官方 Windows x64 Codex 发布目录复制为 sidecar，并保留 Apache-2.0 许可证及 NOTICE。应用代码仍按项目 MIT 协议分发，Electron/Chromium 和 Codex 各自适用上游许可。

不需要在目标机器安装 Node.js 或 Python。EXE 未进行商业代码签名，Windows 可能提示发行者未知。

## 开发验证

```powershell
node test.js
node selftest.js
node codex-provider.test.js
node desktop/smoke-runner.cjs
node desktop/smoke-runner.cjs "dist/OCS-AI-Desktop-1.0.0-portable.exe"
```

smoke runner 使用隔离测试目录及离线固定回答，验证 GUI 加载、子进程服务、响应契约、模型切换、剪贴板和停服，不消耗模型额度。加 `--native-sandbox` 可模拟正常启动（不附加 `--no-sandbox`）；该参数只在测试时使用，发行版默认启用沙箱。

### 已验证结果（2026-12-18）

- 基础回归 102 项、中转端到端 57 项、Codex adapter mock 9 项全部通过。
- 源码 GUI smoke、打包后 `win-unpacked` 与最终便携 EXE 的 smoke 均返回：

```json
{ "ok": true, "ui": true, "provider": "deepseek", "modelSwitch": true, "relay": true, "clipboard": true }
```

- 更新后的 DeepSeek 调用链真机测试返回 `B. 2`（`deepseek-flash`）。
- 发行 ASAR 仅含 15 个源码/许可条目，无 `config.json`、`data/`、缓存、日志或账户数据。
- **已修复启动崩溃**：Electron/Chromium 启用沙箱时，如果 EXE 所在路径包含中文（非 ASCII）字符，会在启动阶段直接崩溃（退出码 `2147483651`）。把同一份 EXE 放到纯英文路径（`E:\OCS-AI\`）后，`--native-sandbox` smoke 通过，正常启动（不带任何测试参数）可看到主窗口“OCS 智能答题助手”。当前构建使用 Electron 39.8.10。
- **仍未完成**：用户本人完成 Codex 登录后的真实 GPT 文字题/图片题调用验证。

## 上游资料

- Codex 官方仓库：https://github.com/openai/codex
- 官方 CLI 与订阅登录：https://learn.chatgpt.com/docs/codex/cli.md
- 认证管理：https://learn.chatgpt.com/docs/auth.md
- 非交互调用：https://learn.chatgpt.com/docs/non-interactive-mode.md
