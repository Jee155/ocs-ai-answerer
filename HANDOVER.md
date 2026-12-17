# 工程交接：OCS AI 桌面版

> 交接时间：2026-12-18 01:35 左右（Asia/Shanghai）。本文记录当前工作区事实，不代表桌面版已正式发布。

## 1. 目标与用户已确认的选择

将现有 OCS ↔ DeepSeek 本地中转项目改为 Windows 图形应用，并交付可执行文件。

用户已明确选择：

- **Windows x64 免安装便携版 EXE**，不是安装器。
- GPT 接入使用**用户现有 ChatGPT/Codex 订阅**，不是 OpenAI API Key。
- 六项功能：服务启动/停止与状态；DeepSeek/GPT 提供商及模型切换；API Key 和接口地址配置；连接测试与实时日志；OCS 配置一键复制；缓存查看与清理。
- 本轮没有要求托盘、开机自启或发布新 GitHub Release。
- 用户先前要求重要选择先确认，不擅自决定；当前请求是制作 handover。

**交接结论：源码主体已实现，首个便携 EXE 已构建，但发行版还未完成最终验收。最新源码需重新打包，再测实际 EXE。**

## 2. 位置与仓库

工程已从旧桌面位置迁移至：

```text
E:\工程文档\ocs-deepseek-answerer
```

- GitHub：<https://github.com/Jee155/ocs-ai-answerer>（原名 ocs-deepseek-answerer，已更名）
- 公共仓库，MIT 协议。
- 当前分支 `main`，基线提交 `f3c942e`。
- **本轮修改未提交、未推送**。不要根据以前发布请求推定本轮也允许提交。
- 旧路径 `E:\desktop\ocs-deepseek-answerer` 已不存在。

接手先运行：

```powershell
Set-Location 'E:\工程文档\ocs-deepseek-answerer'
git status --short
```

## 3. 当前进度和产物

| 项目 | 状态 |
|---|---|
| 原 CLI 服务回归 | 最近执行：102 项基础测试、57 项端到端测试通过 |
| 图形界面 | 已实现；实际 Electron 启动并捕获界面截图 |
| DeepSeek/Codex 路由 | 已实现；切换模型使用不同缓存键 |
| Codex 登录接入 | 已封装官方 CLI 的独立设备码登录，尚未由用户完成真实登录 |
| Codex 官方运行时 | 已准备，版本 0.178.0；状态检查返回 installed=true、loggedIn=false |
| Codex adapter 离线测试 | 9 项通过；后续小改动后应重跑 |
| 图形版源码 smoke | 最近通过：UI、模型切换、服务子进程、响应、剪贴板、停服 |
| 首个 Windows 便携 EXE | 构建成功，约 193 MiB；**尚未对该 EXE 验收** |
| 正常桌面双击启动 | 待验证；自动化宿主下默认 Chromium 沙箱启动曾失败 |
| 用户订阅 GPT 实机调用 | 待用户在应用内完成独立登录后验证 |
| GitHub 新版发布 | 未执行 |

### 首个构建产物

[OCS-AI-Desktop-1.0.0-portable.exe](<dist/OCS-AI-Desktop-1.0.0-portable.exe>)

- 构建任务已结束，退出码 0；不再有正在运行的构建任务。
- 文件大小：202,322,492 字节。
- 构建完成时间约 01:34:41。
- **该构建启动于部分最新源码修改之前**，不能仅凭完成时间认为已包含所有改动。重新构建是后续必做项。
- 未签名，Windows 可能提示发行者未知。
- [dist/win-unpacked](<dist/win-unpacked/>) 是解包目录，便于先测打包版而非每次重压缩 EXE。

### 已有测试证据

- [源码 GUI 截图](<.smoke-data/development/smoke-ui.png>)：已人工查看，中文正常、布局可用。
- [源码 GUI smoke 结果](<.smoke-data/development/smoke-result.json>)：最近返回：

```json
{
  "ok": true,
  "ui": true,
  "provider": "deepseek",
  "modelSwitch": true,
  "relay": true,
  "clipboard": true
}
```

- [基础测试输出](<.smoke-data/source-test.txt>)。
- [中转端到端测试输出](<.smoke-data/relay-test.txt>)。

这些是离线模拟与程序链路证据，**不是 GPT 账户授权、答案正确率或 OCS 网页实际回填的证明**。

## 4. 代码地图

### 新增桌面层

| 文件 | 职责 |
|---|---|
| [desktop/main.cjs](<desktop/main.cjs>) | Electron 主进程：窗口、配置、私有 IPC、服务子进程、模型列表、登录、缓存、剪贴板、关闭清理 |
| [desktop/preload.cjs](<desktop/preload.cjs>) | `window.desktop.invoke(action,payload)`，白名单 action；contextIsolation 开启，renderer 不启用 Node |
| [desktop/index.html](<desktop/index.html>) | 中文界面、CSP、模型表单、服务状态、日志、缓存面板 |
| [desktop/style.css](<desktop/style.css>) | 浅色蓝灰界面、侧栏、状态卡、响应式布局 |
| [desktop/renderer.js](<desktop/renderer.js>) | 表单、提供商切换、2 秒状态轮询、异步错误提示；编辑时不覆盖表单 |
| [desktop/prepare-runtime.cjs](<desktop/prepare-runtime.cjs>) | 将 npm 官方 Codex vendor 完整目录复制为发行 sidecar，并复制许可证与 NOTICE |
| [desktop/smoke-runner.cjs](<desktop/smoke-runner.cjs>) | 运行源码版或 EXE 的隔离离线 GUI smoke；90 秒超时及子进程树清理 |
| [codex-provider.js](<codex-provider.js>) | Codex CLI adapter：定位、独立登录、状态、提示词、图片临时文件、JSONL/Schema、超时与进程树回收 |
| [codex-provider.test.js](<codex-provider.test.js>) | mock CLI 子进程的 9 项离线测试 |
| [DESKTOP.md](<DESKTOP.md>) | 初版使用、目录、模型、订阅区别、构建和测试说明；发布前需复核最终行为 |
| [licenses/Codex-APACHE-2.0.txt](<licenses/Codex-APACHE-2.0.txt>) | 固定版本上游许可 |
| [licenses/Codex-NOTICE.txt](<licenses/Codex-NOTICE.txt>) | 固定版本上游通知 |

### 已修改原文件

- [store.js](<store.js>)：数据根目录支持 `OCS_DATA_DIR`，源码 CLI 保持旧行为。
- [answerer.js](<answerer.js>)：按 `api.provider` 选择 Codex 或 DeepSeek；所有重试共享约 54 秒预算；HTTP 改为硬截止并限制响应体 4 MiB。
- [server.js](<server.js>)：Codex 不需要 DeepSeek Key；缓存键加入提供商和模型；支持 Electron `process.parentPort` 的 `shutdown` 消息以保存缓存后退出。
- [diagnose.js](<diagnose.js>)：删除函数内部重复且先使用后声明的 `HANDLER`、重复局部计数器，修复 TDZ 异常。此改动在桌面开发前已有，保留。
- [package.json](<package.json>)：新增 Electron 构建、脚本、明确打包文件白名单及 Codex sidecar。
- [package-lock.json](<package-lock.json>)：新增，固定开发依赖。
- [.gitignore](<.gitignore>)：排除构建、运行时及测试数据目录。

## 5. 关键架构与契约

```text
Electron renderer（无 Node、CSP）
  → preload 白名单 IPC
    → main.cjs
      → utilityProcess.fork(server.js)
        → answerer.js
          ├─ DeepSeek Chat Completions API
          └─ Codex 官方 CLI（订阅独立登录）

OCS 浏览器 → http://127.0.0.1:8788/ocs → [题目, 答案]
```

### 配置字段

- `api.provider`：`deepseek` 或 `codex`。
- `api.model`：**服务实际使用的模型**。
- `deepseekModel`：桌面层保留的独立 DeepSeek 模型，避免切换 Codex 后覆盖。
- `codex.model`：独立 GPT 模型。
- `codex.reasoningEffort`：目前接受 low/medium/high/xhigh。
- `publicConfig()` 不回传现存 API Key；只给 `hasApiKey`。UI Key 留空保留已有 Key。
- GUI 显示的 `config.api.model` 在 Codex 模式下映射为保存的 DeepSeek 模型，GPT 输入框读取 `config.codex.model`，与磁盘“当前活动模型”有所区分。

### IPC actions

```text
state / save / start / stop / test / models
codexLogin / codexStatus / copyConfig
cache / clearCache / openData
```

- `state` 返回服务状态、是否本应用拥有、health、日志、配置、数据目录、Codex 状态。
- `save` 会重启本应用拥有的服务，使配置生效。
- 检测到外部服务时只显示，不结束它。
- 缓存查看读取约 30 秒写盘一次的快照，不停服。
- `stop` 先请求子服务保存退出，约 2.2 秒后兜底终止。
- 正常退出窗口会等待停服，并终止本应用的 Codex 登录子进程。

### OCS 最容易踩的坑

响应解析器只收到一个参数：

```js
const info = responseHandler(responseData);
```

正确配置：

```js
return (res) => (res && res.answer) ? [res.title, res.answer] : undefined
```

不要再次写 `(res, env) => [env.title, ...]`。但 `data.images.handler` 是不同接口，确实接收 `env`。

模型返回应适配选项全文；服务的匹配预检不是事实正确性校验。填空的真实输入框数由 OCS 页面解析决定，服务只能按题干推测；不要把预检的 `filled` 当作浏览器已回填结果。

## 6. Codex 集成与验证边界

### 使用方式

调用**官方 CLI 0.178.0**，不依赖或复制 DSH 的登录态。

```text
资源目录/codex/
  bin/codex.exe
  bin/codex-code-mode-host.exe
  codex-path/...
  codex-resources/...
  licenses/...
```

- 主进程通过 `OCS_CODEX_BINARY` 将打包后的绝对路径传给服务。
- `CODEX_HOME` 使用 `%LOCALAPPDATA%\OCSAI\Codex`，由官方 CLI 管理认证。
- GUI 与服务不解析认证文件；本轮没有读取 DSH 的任何账户缓存。
- 登录：`codex login --device-auth`，最多等待 10 分钟，由用户在浏览器完成。
- `status()`：CLI `--version`、`login status`。已在真实 sidecar 上得到 installed=true、loggedIn=false。
- `models()` 当前返回**未按账户验证的建议模型**（`verified:false`），UI 明示且允许手输；**不是动态账户模型列表**。
- 未测试已登录用户的 GPT 模型调用、订阅额度或图片真实能力。交付时应明确这一点。

### 答题子进程

通过 stdin 传提示词；临时独立工作目录保存 Schema 和经校验的图片，完成后清理。使用 JSONL 提取 `agent_message`，验证最终 JSON Schema。

使用已从当前 CLI `--help` 验证的：

```text
exec --json --ephemeral --skip-git-repo-check --ignore-user-config
--sandbox read-only --color never --output-schema ... --model ... -
```

配置中关闭已记录的 shell/view_image/hooks/apps/multi_agent/web_search，空 MCP 配置，强制 ChatGPT 登录；看到 command/file/mcp/websearch 事件会丢弃结果。

**不要宣称已证明所有工具注册都不存在**：本轮只核实相关配置文档和参数帮助，尚未检查真实账户会话完整工具清单。read-only 也不等于禁止读取所有本机文件。

### 后续建议补查

- adapter `binary()` 的直接 fallback 仍指旧布局 `runtime/codex/codex.exe`；桌面主进程通过环境变量已经正确指向 `runtime/codex/bin/codex.exe`。若要让 CLI 源码直接使用 Codex，建议补兼容新路径。
- `callCodex` 当前最多 8 张图、单图 10 MiB、总 20 MiB；不同模型的实际图像支持仍需测试。
- 主进程 `stop` 终止服务时，服务内正在运行的 Codex 子进程可能需要进一步验证是否总能回收；已加入 adapter 的 `cancelAll()`，GUI 退出时用于 GUI 自己创建的登录进程。

官方参考：

- <https://github.com/openai/codex>
- <https://learn.chatgpt.com/docs/auth.md>
- <https://learn.chatgpt.com/docs/non-interactive-mode.md>
- <https://learn.chatgpt.com/docs/config-file/config-reference.md>

## 7. 数据和隐私：发布前必须核查

### 数据目录

- 原 CLI：工程目录的本地配置和数据。
- 便携 EXE：EXE 同目录的 `OCS-Data`。
- 源码 GUI：Electron 用户数据目录下的 `OCS-Data`。
- 支持测试覆盖 `OCS_DESKTOP_DATA_DIR`。
- Chromium profile 已改为桌面数据目录下 `browser-profile`，避免同名 Electron 旧 profile 冲突。

### 严禁带入发行包或 Git 的内容

```text
config.json
ocs-config.json
ocs-config.simple.json
data/
OCS-Data/
.smoke-data/
.release-test/
node_modules/
runtime/
dist/
```

项目原配置有真实 DeepSeek Key。**本文件不记录 Key，后续也不要输出。**

- 发行包采取明确源码白名单，官方 Codex 通过 `extraResources` 复制。
- 仍需对最终 ASAR 和发行目录做实际内容清点，确认无真实 Key/缓存/题目/登录目录。
- Key 当前保存在用户本地 JSON，不是加密凭据保险库。
- 登录设备码可能显示在应用内存日志中；不要外发当前登录码。
- 应用 MIT 与 Codex Apache-2.0 是不同组件许可；上游 LICENSE/NOTICE 已加入。

## 8. 环境、构建与测试命令

固定开发依赖：

```text
Node（当前 PATH）24.20.0
Electron 40.10.6
electron-builder 26.18.0
@openai/codex 0.178.0
```

Electron 初次选 45.8.1，后因运行验证降至 40.10.6；不要把旧依赖版本写成当前版本。

```powershell
Set-Location 'E:\工程文档\ocs-deepseek-answerer'

node --check desktop/main.cjs
node --check desktop/renderer.js
node test.js
node selftest.js
node codex-provider.test.js

# 图形源码 smoke：隔离目录、离线固定回答、不会触发用户登录
node desktop/smoke-runner.cjs

# 用户正常桌面模式的沙箱启动验证（自动化宿主下曾失败）
node desktop/smoke-runner.cjs --native-sandbox

# 构建：复制官方 sidecar + 保留许可 + electron-builder portable
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
npm run build:portable

# 对实际 EXE 做 smoke，别只测试源文件
node desktop/smoke-runner.cjs 'dist/OCS-AI-Desktop-1.0.0-portable.exe'
```

注意：`selftest.js` 读取已生成但被 Git 忽略的 OCS 配置。在新克隆的目录，应先运行 `node gen-ocs-config.js`；当前 `npm test` 还没有自动生成这一步。

### Electron 下载问题

- 直连首次下载以 `TypeError: terminated` 失败。
- 设置上述 Electron 镜像后成功。
- npm 此环境没有自动执行 Electron postinstall；已显式运行：

```powershell
node node_modules/electron/install.js
```

- electron-winstaller 的脚本有 npm 提示，但 portable 构建实际成功，不要为了消警告盲目开放无关安装脚本。

## 9. GUI 启动问题的真实证据

以下区别非常重要，不能把测试结果夸大成“普通双击已验证”：

1. 宿主中直接启动 Electron 曾退出 `2147483651`（0x80000003）。
2. 用 `--no-sandbox` 可使 `--version` 启动；默认用户 profile 下创建窗口仍出现过访问冲突。
3. 指定独立 `--user-data-dir`，并使用测试专属 `--no-sandbox --disable-gpu` 后，源码 GUI 和服务子进程 smoke **通过**。
4. 主进程也已改为独立 `browser-profile`。
5. 保留 Chromium 沙箱的 `--native-sandbox` 测试在当前自动化宿主下仍退出 `2147483651`。
6. **普通发行版没有内置 `--no-sandbox`**；这个参数只由 smoke runner 测试启动加入。
7. 曾观察到 Chromium 缓存/网络目录的访问提示；已加载 Windows ACL 诊断技能，但**未执行任何权限修复脚本、未修改 Windows 权限**。不应把加载技能误写成修复成功。
8. 截图和 smoke 返回值已证明受控测试模式能工作。下一步应在用户正常桌面上下文中双击验证打包版，区分宿主限制与应用问题。

不要为“看起来能运行”而默认永久关闭发行版 Chromium 沙箱。若确需改变发行模式，向用户说明并确认。

## 10. 接手后优先顺序

### P0：完成真实发行物验收

1. 先看 `git diff`，确认最新 main/server/provider 都已包含。
2. 重跑三套回归与 GUI smoke，保存结果。
3. **重新打包**最新源码。7z 默认 `-mx=9` 对 Codex 大二进制压缩较慢；若只为开发迭代可临时设置 `ELECTRON_BUILDER_COMPRESSION_LEVEL=3`，不要在旧构建仍运行时同时覆盖同目录。
4. 先测 `dist/win-unpacked`，再测最终 portable EXE；检查模型配置、启动/停止、clipboard、缓存写盘。
5. 扫描 ASAR 和 sidecar，确认无用户真实配置/Key/账户数据。
6. 正常桌面双击启动验证，处理当前宿主 Chromium 沙箱限制的差异。

### P1：Codex 用户验收

1. 让用户在应用内完成独立设备码登录。
2. 使用账户实际可用模型 ID（不要把建议列表当作授权证明）。
3. 一次普通文字题、一次图片题、一次超时/取消验证。
4. 确认关闭应用后没有残留登录/推理子进程。
5. 检查模型建议选项和推理强度是否对应当前账户；必要时实现真正的 `app-server model/list`。

### P2：收尾交付

1. 更新 [DESKTOP.md](<DESKTOP.md>) 的最终验证结论。
2. 给 EXE 计算 SHA-256，保留可重建版本及许可。
3. 向用户交付 EXE 和简短使用步骤。
4. **未获得本轮明确请求前，不创建 Git commit，不推送，不上传 Release**。

## 11. 停止/启动注意事项

交接快照检查时，8788 和 18789 **没有观察到监听者**。不要相信以前消息里的 PID（如 24832）仍有效。

重新确认：

```powershell
Get-NetTCPConnection -LocalPort 8788,18789 -State Listen -ErrorAction SilentlyContinue
```

不要 `Stop-Process` 全部 node 进程：当前机器另有 DSH/REA 的 Node 服务，必须精确识别本工程进程。之前对话中有这种过度结束行为，后续不要沿用。

当前没有仍需等待的本轮构建或测试后台任务。主 GUI 两个子代理任务均已结束，改动已集成；核心剩余工作是上面 P0/P1。

## 12. 收尾更新（交接后继续完成的验证）

在交接文档生成后继续完成了以下工作：

- 修复 `codex-provider.js` 的 sidecar 回退路径，新增 `runtime/codex/bin/codex.exe` 与打包资源新布局优先；模型解析优先取 `config.codex.model`；建议模型列表加入 `gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6.2-sol`。
- `desktop/main.cjs`：OCS 复制配置改回已验证的 `type: fetch`；Codex 状态缓存从 12 秒延长到 60 秒，减少 CLI 探测。
- `server.js`：调整启动横幅，Codex 模式不再打印 DeepSeek 思考模式/JSON 输出等无关项。
- `package.json`：`npm test` 先执行 `gen-ocs-config.js`，保证新克隆目录可直接通过测试。
- 全量回归：基础 102 项、端到端 57 项、Codex adapter 9 项通过；源码 GUI、`dist/win-unpacked/OCS AI Desktop.exe` 与最终 `dist/OCS-AI-Desktop-1.0.0-portable.exe` 三者 smoke 全部返回：

```json
{ "ok": true, "ui": true, "provider": "deepseek", "modelSwitch": true, "relay": true, "clipboard": true }
```

- 更新后的 DeepSeek 调用链真实请求返回 `{"ok":true,"answer":"B. 2","filled":"B. 2","model":"deepseek-flash"}`。
- 发行包 ASAR 清点：15 个条目，无 `config.json`、`data/`、缓存、日志、Key；`resources/codex` 47 个文件约 480 MB（含 400 MB codex.exe）。
- 最终便携 EXE：`dist/OCS-AI-Desktop-1.0.0-portable.exe`，243,615,554 字节，SHA-256 `6EC0D8E71E60BAA86D45D3B683DE5587E88441E10EF1E4381DA14BA631728FE2`。
- 仍待完成：
  1. 普通桌面上下文双击验证（自动化宿主下不附加 `--no-sandbox` 的打包版仍以 `2147483651` 退出；源码版同样的现象，提示为宿主进程环境限制而非打包路径问题）。
  2. 用户本人完成 Codex 设备码登录后的真实 GPT 文字/图片题验证。
  3. 这些改动仍未提交 Git，也未发布新 GitHub Release。
- 交接后的收尾中已停止原先占用的命令行中转服务（`node server.js`，PID 24832），**8788 端口现已释放**，可直接用桌面版默认端口启动。`npm test` 已通过（脚本已自动生成 OCS 配置）。

## 13. 双击打不开的根因与修复（用户反馈后追加）

用户双击 `E:\工程文档\ocs-deepseek-answerer\dist\OCS-AI-Desktop-1.0.0-portable.exe` 后没有窗口。排查结论：

- **根因：Electron/Chromium 启用沙箱时，如果 EXE 所在路径含中文（非 ASCII）字符，会在启动阶段崩溃（退出码 `2147483651` = `0x80000003`），不产生任何窗口或日志。**
  - 证据：同一份 `node_modules/electron`（40.10.6）放在 `E:\工程文档\...` 下运行最小脚本崩溃；复制到 `E:\...` 纯英文目录即可运行。
  - 同样测试 Electron 39.8.10：英文路径正常，中文路径崩溃 → 与 Electron 版本无关。
  - 数据目录（`OCS-Data`）放在中文路径下没有问题；只有**程序二进制所在路径**不能含中文。
- 处理：
  1. 将最终 EXE 复制到纯英文目录 `E:\OCS-AI\OCS-AI-Desktop-1.0.0-portable.exe`，并用不带任何参数的正常启动验证：主窗口“OCS 智能答题助手”正常出现（`MainWindowHandle` 非 0、Responding）。
  2. 用当前依赖（Electron 39.8.10）重新打包最终 EXE：`dist\OCS-AI-Desktop-1.0.0-portable.exe`，242,649,715 字节，SHA-256 `F6C114343807AAC4DA08C643A63467A845B5C0CA0FF4725F8E722790FDA988B4`；在 `E:\OCS-AI\` 下 `--native-sandbox` 全链路 smoke 通过。
  3. `package.json` 的 Electron 版本改为 `39.8.10`（`package-lock.json` 同步）；注意换版本后必须删除旧的 `node_modules\electron\dist` 再运行 `node node_modules/electron/install.js`，否则可能仍在使用旧二进制。
- 仍需注意：发行版没有绕过沙箱（未内置 `--no-sandbox`）；不要把 EXE 放回中文目录。Windows 未签名提示属正常。
- Codex 真实 GPT 调用仍需用户本人在应用内完成设备码登录后验证；Git 提交/推送/GitHub Release 均未执行。

## 14. 「点登录 Codex 没反应」的修复

- 现象：用户点击“登录 Codex”后看似无反应。排查发现 `codex login --device-auth` 进程其实已启动并在等待，但设备码/登录链接只被塞进页面下方的“运行日志”，不易发现。
- 修复：
  - `codex-provider.js` 的 `login(onLog, onAuth)` 现在会剥离 ANSI 颜色码并从 CLI 输出中解析登录 URL 与一次性设备码（`auth.openai.com`；验证码形如 `XXXX-XXXXX`，10 字符）。
  - `desktop/main.cjs`：新增 `loginInfo`（`running/url/code/ok/error`），`state` 增加 `codexLogin` 字段；解析到 URL 时用 `shell.openExternal` 自动打开浏览器；新增 IPC `codexOpenLogin` 与 `copyText`；日志中剥离 ANSI 控制符。
  - `desktop/preload.cjs`：白名单加入 `codexOpenLogin`、`copyText`。
  - `desktop/index.html` / `renderer.js` / `style.css`：新增醒目的“设备码登录”面板，显示验证码与“复制验证码 / 打开登录页面 / 复制登录链接”，登录完成后状态自动刷新。
- 验证：用真实 CLI 验证了解析（host=auth.openai.com，codePattern OK）；重新构建后用 `--native-sandbox` 对 `E:\OCS-AI\OCS-AI-Desktop-1.0.0-portable.exe` 全链路 smoke 通过。
- 新 EXE：242,649,833 字节，SHA-256 `5A92DD8DC0F4F69CE04189ADD9C7A36E2662E01DCD26CC144749ABEF6ADEBD7B`；`E:\OCS-AI\OCS-Data\config.json` 已从项目配置复制（含 DeepSeek Key，未进入仓库）。
- 注意：设备码是临时登录凭据，不要在截图或聊天中分享；未登录完成前不要关闭应用（关闭会终止登录进程）。

## 15. 自定义应用图标

- 新增 `build/make-icon.py`（Python + Pillow，需 Pillow），运行后生成 `build/icon.png`、`build/icon-256.png`、`build/icon.ico`（16–256 多尺寸）。
- 图标设计：蓝色渐变圆角方块 + 白色对勾圆环，与界面风格一致。
- `package.json` 的 `build.win` 增加 `"icon": "build/icon.ico"`，并把 `"signAndEditExecutable": false` 改为 `"signExecutable": false`（保留图标/版本资源写入，仅跳过代码签名）。
- `desktop/main.cjs` 的 BrowserWindow 增加开发环境图标 `build/icon.png`（打包后使用 EXE 内嵌图标）。
- 已用 `System.Drawing.Icon.ExtractAssociatedIcon` 验证 `win-unpacked\OCS AI Desktop.exe` 与便携 EXE 的图标均为自定义图标。
- 重新打包并部署到 `E:\OCS-AI\`：242,759,938 字节，SHA-256 `B4093A4587E995EE97325EF8013DB5227865093D57A0CCFF403374324D68D646`；`--native-sandbox` 全链路 smoke 通过。
