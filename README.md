# OCS AI 答题助手

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue.svg)](package.json)
[![DeepSeek](https://img.shields.io/badge/DeepSeek-deepseek--flash-4B6EF5.svg)](https://api-docs.deepseek.com/)
[![OpenAI Codex](https://img.shields.io/badge/OpenAI-Codex-10A37F.svg)](https://learn.chatgpt.com/docs/codex/cli.md)

用**大模型代替题库**，给 [OCS 网课助手](https://docs.ocsjs.com/) 提供自动答题能力的**本地中转服务 + Windows 桌面应用**。支持两种模型来源，可在界面中随时切换：

- **DeepSeek API**（API Key 接入，如 `deepseek-flash`）
- **OpenAI Codex**（使用你自己的 ChatGPT/Codex 订阅，通过官方 Codex CLI 登录）

不用买题库、不用配订阅链接，把题目交给大模型来答。

**核心特性：**

- 🪶 **零依赖（服务核心）**：中转服务只用 Node.js 内置模块，不需要 `npm install`
- 🖥️ **图形化桌面版**：Windows 便携 EXE，服务启停、模型切换、日志、缓存管理一目了然
- 🖼️ **支持图片题**：`deepseek-flash` 原生多模态，题干里的图片直接喂给模型（不需要自己装 OCR）
- 🛡️ **答案自检**：返回前用**从 OCS 源码移植的真实匹配算法**验算，不通过就自动重问，仍不通过就放弃——**宁可漏答，绝不填错**
- 💰 **省额度**：相同题目命中本地缓存，不重复请求模型
- 🔍 **可追溯**：每题问答都有结构化日志，低置信度的题单独记录，方便事后核对
- 🩺 **自带诊断**：`diagnose.cmd` 一键逐环排查"连不上"的问题

> 本项目与 OCS 官方无关，也不是题库。它只是一个把大模型包装成 OCS「题库接口」的本地代理。
>
> 🖥️ **桌面版（含 Codex 订阅登录）使用说明**见 [DESKTOP.md](DESKTOP.md)。

---

## 目录

1. [工作原理](#1-工作原理)
2. [文件说明](#2-文件说明)
3. [首次使用（五步）](#3-首次使用五步)
4. [OCS 里的填写位置](#4-ocs-里的填写位置)
5. [重要：答案格式为什么长这样](#5-重要答案格式为什么长这样)
6. [配置项说明](#6-配置项说明)
7. [日常使用](#7-日常使用)
8. [常见问题排查](#8-常见问题排查)
9. [已知限制](#9-已知限制)
10. [安全须知](#10-安全须知)
11. [免责声明与许可](#11-免责声明与许可)

---

## 1. 工作原理

```
┌─────────────┐   ① POST 题目    ┌──────────────────┐   ② 调用 API   ┌──────────────┐
│  OCS 脚本    │ ───────────────► │  本服务 (本地)     │ ────────────► │ DeepSeek API │
│ (桌面版浏览器)│                  │ 127.0.0.1:8788   │ ◄──────────── │deepseek-flash│
│             │ ◄─────────────── │                  │   ③ 返回答案    └──────────────┘
└─────────────┘  ④ [题目, 答案]   └──────────────────┘
                                        │
                                        ├─ 查缓存（命中直接返回，省额度）
                                        ├─ ⑥ 答案自检（用 OCS 真实算法验算）
                                        └─ 写日志（每题明细）
```

**为什么必须在本地中转，不能直接让 OCS 调 DeepSeek？**

1. DeepSeek 官方接口**不允许浏览器跨域直连**，OCS 里发请求会失败
2. 如果把 API Key 直接写进 OCS 题库配置，**Key 会暴露在浏览器里**
3. 中间这层还能顺手做缓存、答案自检、日志

---

## 2. 文件说明

| 文件 | 作用 | 你需要动它吗 |
|---|---|---|
| `server.js` | **主程序**，HTTP 服务 | 不用 |
| `answerer.js` | DeepSeek 调用 + 提示词 + 答案自检 | 想改答题风格时可以看 |
| `ocs-match.js` | OCS 官方答案匹配算法（移植） | 不用 |
| `store.js` | 配置加载、缓存、日志 | 不用 |
| `config.json` | **你的配置（含 API Key）** | ✅ **必须填 Key** |
| `config.example.json` | 配置模板 | 参考 |
| `start.cmd` | **一键启动服务** | 双击它 |
| `diagnose.cmd` | **一键诊断连接问题** | 连不上时双击它 |
| `test.cmd` | 一键自检 | 出问题时双击 |
| `verify-api.js` | 真机联网验证（消耗少量额度） | 填完 Key 后跑一次 |
| `gen-ocs-config.js` | 生成 OCS 题库配置 | 生成后复制粘贴 |
| `ocs-config.json` | 生成出来的题库配置 | 复制到 OCS |
| `test.js` / `selftest.js` | 离线自检脚本 | 不用 |

运行期会产生 `data/` 目录（缓存 `cache.json`、日志 `logs/`），可以随时删。

---

## 3. 首次使用（五步）

### 第 1 步：填 API Key

双击 `start.cmd`，如果还没有 `config.json`，它会自动从模板复制一份并用记事本打开。

在打开的 `config.json` 里找到这一行：

```json
"apiKey": "在这里填入你的 DeepSeek API Key",
```

改成你的真实 Key（在 <https://platform.deepseek.com/> 创建，形如 `sk-` 开头）：

```json
"apiKey": "sk-你的真实key",
```

> ⚠️ 只改引号**里面**的内容，不要动引号和逗号。

保存关闭，然后重新运行 `start.cmd`。

### 第 2 步：先做离线自检（可选但推荐）

双击 `test.cmd`，它会跑两套不联网的测试：

- **离线自检**（102 项）：验证算法移植、答案解析、缓存键等
- **端到端联调**（38 项）：真的启动服务并模拟 OCS 发请求

看到"两步自检全部通过"就说明程序本身没问题。

### 第 3 步：真机验证（会消耗极少额度）

```cmd
node verify-api.js
```

它会真的调 DeepSeek，测 8 道题（单选/多选/判断/填空）+ 1 道图片题，并告诉你：

- Key 是否有效
- 模型名对不对
- 四类题型的答案能不能被 OCS 正确回填
- 图片能力是否可用
- 大概花了多少钱（通常不到 1 分钱）

**这一步失败不要继续往下做**，把报错发我。

### 第 4 步：启动服务

双击 `start.cmd`，看到这样的输出就成功了：

```
 监听地址   : http://127.0.0.1:8788
 答题接口   : http://127.0.0.1:8788/ocs      <-- OCS 题库配置填这个
 ✅ API Key 已配置，服务就绪。
```

> **这个窗口要一直开着**，关了服务就停了。
> 可以打开 <http://127.0.0.1:8788/health> 随时查看状态。

### 第 5 步：生成并填写 OCS 题库配置

```cmd
node gen-ocs-config.js
```

复制输出的整段 JSON，填到 OCS 里（见下一节）。

---

## 4. OCS 里的填写位置

### 4.1 填题库配置

1. 打开 OCS 桌面版，启动浏览器，进入你的网课页面
2. 页面上会出现 OCS 的悬浮面板，点开它
3. 进入 **通用 → 全局设置 → 题库配置**
4. 把 `gen-ocs-config.js` 输出的整段 JSON 粘进去
5. 保存

生成的配置长这样：

```json
[
  {
    "name": "DeepSeek 本地答题",
    "homepage": "https://api-docs.deepseek.com/",
    "url": "http://127.0.0.1:8788/ocs",
    "method": "post",
    "type": "fetch",
    "contentType": "json",
    "responseType": "json",
    "headers": {},
    "data": {
      "title": "${title}",
      "options": "${options}",
      "type": "${type}",
      "images": {
        "handler": "return (env) => Array.isArray(env.images) ? env.images : []"
      }
    },
    "handler": "return (res) => (res && res.answer) ? [res.title, res.answer] : undefined"
  }
]
```

字段含义：

| 字段 | 说明 |
|---|---|
| `url` | 指向本地服务，**换端口后这里要同步改** |
| `method: "post"` | 必须是 POST。OCS 只在 POST 题库时才传图片 |
| `data.title/options/type` | 把题目信息按占位符传给服务 |
| `data.images` | 用 handler 取出图片题优化生成的 base64 图片 |
| `handler` | 拿到服务响应后，返回 `[题目, 答案]`；没答案返回 `undefined`（脚本就不填） |

> ### ⚠️ `handler` 只能有一个参数（踩过的坑）
>
> OCS 源码里调用 handler 的方式是：
>
> ```js
> const responseHandler = Function(handler)();
> const info = responseHandler(responseData);   // ← 只传 1 个参数！
> ```
>
> 所以 **handler 里拿不到 `env`**。如果写成 `(res, env) => [env.title, res.answer]`，
> `env` 就是 `undefined`，OCS 会报错：
>
> ```
> Cannot read properties of undefined (reading 'title')
> ```
>
> 正确做法是让**服务端把题目一起返回**（本服务响应里已带 `title` 字段），
> handler 用 `res.title` 即可。`selftest.js` 里有专门的回归测试（含"旧写法必须抛错"的反向断言）。
>
> 注意：`data.images` 里的那个 handler 是**另一个东西**（data 字段解析器），
> 它的参数确实是 `env` —— 源码 `handler2(env)`。两者不要混淆。

### 4.2 开启图片题优化（要答图片题必须做）

图片题默认**不会**把图片传给题库，必须手动开：

1. OCS 面板 → **通用 → 全局设置 → 高级设置**
2. 找到 **「图片题优化」**，打开
3. 回到作业/考试页面，**重新开始自动答题**

开启后，服务日志里会显示 `收到题目[single] (含1张图)`。

### 4.3 关于 @connect 白名单

好消息：官方脚本的 `@connect` 里**已经包含 `localhost` 和 `127.0.0.1`**，所以不需要任何额外配置。

（如果你改用了其他 IP 或域名，才需要按 [官方文档](https://docs.ocsjs.com/docs/other/api) 往 `@connect` 里加。）

---

## 5. 重要：答案格式为什么长这样

**这是整个项目最容易踩的坑，我做了实测，结论和 OCS 官方 FAQ 的说法相反。**

### 5.1 绝对不能让模型返回选项字母

OCS 的原始匹配函数 `answerNormalizedMatch` 是这样判断的（源码移植见 `ocs-match.js`）：

```js
// 选项先被扒掉 "A. " 前缀，变成 "苹果"
const _options = options.map(removeRedundant).map(normalizeString);
// 然后判断：答案里是否"包含"这个选项
if (ans === opt) { level = 2; }
else if (ans.includes(opt)) { level = 1; }
```

所以当模型返回字母 `C` 时：

- 选项被处理成 `苹果` / `香蕉` / `橘子`
- 判断 `"c".includes("橘子")` → **false**
- 结果：**匹配失败，脚本跳过不填**

实测结果（详见 [test-answer-format.js](../ocs-docs-reference/test-answer-format.js)）：

| 模型返回 | 单选（选项 `A. 苹果`…） | 多选 |
|---|---|---|
| `A` / `C` | ❌ 不匹配 | — |
| `A#C` | — | ❌ 不匹配 |
| `苹果` / `A. 苹果` | ✅ 命中 `A. 苹果` | — |
| `苹果#橘子` | — | ✅ 两个都选中 |

> OCS 官方 FAQ 说"答案 ABCD 的情况需要自行填写"——真实原因是**字母无法被匹配**。
> 正确解法是让模型返回**选项原文**，这样反而能自动填上。

### 5.2 本项目采用的答案协议

| 题型 | 返回格式 | 例子 |
|---|---|---|
| `single` 单选 | 选项原文（可带可不带前缀） | `橘子` |
| `multiple` 多选 | 选项原文用 `#` 连接 | `苹果#橘子` |
| `judgement` 判断 | 正确选项原文 | `正确` 或 `对` |
| `completion` 填空 | 各空答案用 `#` 连接 | `张三#李四#王五` |

判断题能用一堆同义词，OCS 内置了对照表：

- 正确类：`是 对 正确 确定 √ 对的 是的 正确的 true T yes 1`
- 错误类：`非 否 错 错误 × X 错的 不对 不正确 不是 false F no 0`

### 5.3 三层保障，防止填错

1. **提示词约束**：明确要求模型"逐字复制选项原文"、"不要写字母序号"
2. **答案自检**（`ocs-match.js`）：服务在返回前用 OCS 的真实算法验算一遍，不通过就带上失败原因重问（默认重问 1 次）
3. **兜底放弃**：重问后仍不通过 → 返回空答案 → OCS 判定"没搜到" → **这题留给人工**，绝不会乱填

第 3 条按你的要求：宁可放弃一部分题，也不填错。

---

## 6. 配置项说明

`config.json` 里可以调的项：

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 8788
  },
  "api": {
    "baseUrl": "https://api.deepseek.com",
    "apiKey": "sk-...",
    "model": "deepseek-flash",
    "thinking": false,
    "jsonOutput": true,
    "maxTokens": 1024,
    "timeoutMs": 50000,
    "imageDetail": "original"
  },
  "answer": {
    "maxAttempts": 2,
    "requireVerified": true
  },
  "cache": { "enabled": true, "file": "data/cache.json", "ttlHours": 72 },
  "logging": { "enabled": true, "dir": "data/logs", "logQuestions": true, "saveImages": false }
}
```

| 配置项 | 说明 | 建议 |
|---|---|---|
| `api.model` | 模型名。**必须是 `deepseek-flash`**（当前唯一支持图片的模型） | 别改 |
| `api.thinking` | 思考模式。`false` = 关闭 | 保持 `false`：更快更省，答题够用 |
| `api.jsonOutput` | 强制 JSON 输出，便于稳定解析 | 保持 `true` |
| `api.timeoutMs` | 单次 API 超时。**OCS 侧硬超时是 60 秒**，超过就不会等了 | 保持 50000 |
| `api.imageDetail` | 图片精度：`original` / `low` | `original` 更准；觉得慢可改 `low` |
| `answer.maxAttempts` | 自检不通过时最多试几次（含首次） | `2` 比较平衡，想更准可改 `3` |
| `answer.requireVerified` | `false` = 跳过自检直接返回（不推荐） | 保持 `true` |
| `cache.ttlHours` | 缓存有效期。`0` 附近的值相当于关闭 | `72` 够用 |
| `logging.saveImages` | 是否把题目图片存到 `data/logs/images/` | 要事后核对图片题就改 `true` |

> ⚠️ 改完 `config.json` **必须重启服务**才生效。

---

## 7. 日常使用

1. 双击 `start.cmd`（窗口保持开着）
2. 打开 OCS 桌面版 → 启动浏览器 → 进网课 → 正常自动答题
3. 想看服务在干什么，就看 `start.cmd` 那个窗口：

```
[11:07:16] 收到题目[single]: 中国首都是哪里？
[11:07:17]   ↳ 作答: "北京" → 将选中 "A. 北京"
```

### 查看运行状态

浏览器打开 <http://127.0.0.1:8788/health>，能看到：

- Key 是否配好
- 收到多少题、答了多少、放弃多少、缓存命中多少
- 累计消耗的 token

### 查看每题明细

`data/logs/questions.log`，每行一个 JSON，包含题干、选项、模型答案、自检结果、是否命中缓存、
以及 `blankJoinWarning`（多空答案可能被 OCS 挤进一个框的提示）。

**低置信度的题单独记在 `data/logs/low-confidence.log`**，包括：

- 第一次答错、重问后才通过的题（字段 `firstTryAnswer` / `firstTryFailReason`）
- 自检始终不通过、被放弃回填的题
- 多空答案可能挤进一个框的题

这个文件就是你要求的"事后核对清单"，建议偶尔翻一下。

### 清空缓存

如果某道题被缓存了错误答案，清掉缓存重来：

```cmd
curl -X POST http://127.0.0.1:8788/cache/clear
```

或者直接删掉 `data/cache.json`（先停服务）。

---

## 8. 常见问题排查

| 现象 | 原因 | 解决 |
|---|---|---|
| 服务窗口一闪就没了 | 端口被占用 | 看窗口提示；改 `config.json` 里的 `server.port`，**同时改 OCS 题库配置里的 url** |
| **OCS 报"题库连接失败"，服务窗口显示 `GET /ocs` 返回 404** | 服务是旧版代码（旧版只接受 POST） | 关掉服务窗口，重新双击 `start.cmd`。新版 GET/POST 都支持。用 `diagnose.cmd` 可直接确认 |
| 服务起来了，但 OCS 一直"搜不到题目" | 题库配置没填 / 填错 | 双击 `diagnose.cmd`，它会打印该填的完整配置 |
| OCS 显示"题库连接失败🔴" | 服务没启动，或端口不对 | 双击 `diagnose.cmd`；或浏览器打开 `/health` 确认 |
| 服务窗口显示"尚未填入有效的 API Key" | Key 没填或还是模板文字 | 编辑 `config.json` 的 `api.apiKey`，重启服务 |
| 日志里全是 `DeepSeek 接口返回 401` | Key 无效 | 去 platform.deepseek.com 检查 Key；注意别把引号也复制进去 |
| 日志里是 `402` / `Insufficient Balance` | 余额不足 | 充值 |
| 日志里是 `400` + 模型名相关报错 | 模型名不对 | 确认 `api.model` 是 `deepseek-flash` |
| 收到题目但"放弃回填" | 答案没通过自检 | 看 `data/logs/low-confidence.log` 里的 `firstTryFailReason`；偶发正常 |
| 图片题不传图（日志没有"含N张图"） | 没开图片题优化 | OCS 高级设置里开启「图片题优化」，**重新开始自动答题** |
| 图片题传了图但仍不填 | 图片下载/转换失败 | 看 OCS 是否提示"题目图片下载或转换失败"；可能是图片跨域受限 |
| 答题很慢（每题好几秒） | 正常，DeepSeek 响应需要时间 | 缓存能显著加速重复题；含图片的题会更慢 |
| **填空题答案被挤进第一个框**（如 `3V#1.5A` 变成 `3V 1.5A`） | **OCS 客户端限制**，见下方第 9 节 | 服务日志会打 ⚠️ 提示，这类题需人工核对 |
| 想确认程序没坏 | — | 双击 `test.cmd` 跑自检 |
| **不确定哪里出错** | — | **双击 `diagnose.cmd`**，它会逐环检查并给出结论 |

---

## 9. 已知限制

### 9.1 填空题：空数由 OCS 页面上的输入框个数决定（重要）

OCS 源码里的判定逻辑是：

```js
// 题型判定：只要有 1 个及以上 textarea 就算填空题
count("textarea") >= 1 ? "completion" : undefined

// 填空题的空数 = 页面上实际找到的输入框个数
resolveCompletion(answerGroups, options.length, ...)

// 而且当 empty 数被判定为 1 时，会把答案用「空格」拼成一个字符串
else if (blankCount === 1) return { finish: true, answers: [ans.join(" ")] };
```

同时 OCS **对填空题不传任何选项**（源码里明确 `if (ctx.type === "completion") return "";`），
所以服务端无法从请求里得知页面到底有几个输入框，只能从题干的 `____` 数量推断。

**后果**：如果题目有 4 个空，但 OCS 在页面上只识别到 1 个输入框，
你填的 `3V#1.5A#1.5A#0A` 会被 OCS 拼成 `3V 1.5A 1.5A 0A` 塞进那一个框。

**服务端会怎么做**：识别到这种多空答案时，在服务窗口和日志里打 ⚠️ 提示，
并把该题记入 `data/logs/low-confidence.log`，提醒你人工核对。

**为什么不能自动修**：空数取决于 OCS 对页面的解析结果，服务端看不到页面。
强行让服务端"只返回一个空"会在另一种情况下（OCS 正常识别到 4 个框）把另外 3 个空丢掉，反而更糟。

> 这是 OCS 客户端的既有行为，与其官方 FAQ 中"填空题有多个填空必须满足一定格式"的说明一致。

### 9.2 其他 OCS 客户端限制

这些同样是 **OCS 自身**的行为，服务端修不了，遇到只能手动填：

1. **选项用中文顿号**：如 `A、对` / `B、错`
   OCS 的前缀剥离正则只认 `A.` `A）` 这类，**不认 `A、`**，导致判断题匹配失败。
2. **选项是符号**：如 `A. √` / `B. ×`
   OCS 的 `clearString` 会把 `√` 当特殊字符处理，两边都被剥掉，无法比对。

### 9.3 模型与成本方面

- **DeepSeek 老模型名已停用**：`deepseek-chat` / `deepseek-reasoner` 已于 2026-07-24 停止服务，`deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` 也已下线。**只用 `deepseek-flash`**。
- **图片题成本**：每张图最多 1024 token，约 0.002 元/张（空闲时段更便宜）。
- **OCS 侧硬超时 60 秒**：本服务强制 50 秒超时留余量，极慢的响应会放弃该题。
- **`deepseek-v4-pro` 不支持图片**：换成它图片题会瘸。
- **主观题**（如"请给出解题过程截图"）模型会返回空答案，脚本跳过，属正常行为。

---

## 10. 安全须知

- `config.json` 里有你的 API Key，**不要提交到 Git、不要发给别人、不要截图**
  （项目的 `.gitignore` 已经忽略了它）
- Key 只会发往 `api.deepseek.com` 这一个地址，服务不连接任何其他地方
- 服务只监听 `127.0.0.1`（本机回环），局域网内其他设备访问不到
- 日志会在本地明文记录题目与答案，介意的话可以把 `logging.enabled` 改成 `false`

---

## 11. 免责声明与许可

### 11.1 免责声明

本项目是**技术学习与交流**用途的开源工具，请在使用前仔细阅读：

1. **使用风险自负**。自动答题可能违反你所使用网课平台（如智慧树、超星学习通、中国大学 MOOC 等）的
   **用户协议/学习规范**。由此导致的**账号异常、成绩作废、平台处罚等一切后果，由使用者自行承担**，
   本项目作者不承担任何责任。
2. **不鼓励学术不端**。请把自动答题当作**节省机械操作时间**的效率工具，
   而不是替代完成学业的手段。真正的知识仍需自己掌握。
3. **答案不保证正确**。大模型会出错，本项目虽然做了答案自检与"宁可放弃也不乱填"的策略，
   但**仍可能给出错误答案**。重要考试请勿依赖。
4. **与 OCS 官方无关**。本项目未获得 [OCS](https://docs.ocsjs.com/) 作者的任何授权或背书，
   也不属于任何题库服务。OCS 是免费开源的，任何以 OCS 名义收费的行为都与之无关。
5. **API 费用自付**。调用 DeepSeek 会产生费用（很便宜，但需要你自己的账号与额度）。
6. **不要公开你的 API Key**。仓库中的 `.gitignore` 已排除 `config.json`，请勿手动提交它。

### 11.2 许可

本项目基于 [MIT License](LICENSE) 开源，可自由使用、修改、分发，包括商业用途，
但需保留版权声明与许可声明。

```
MIT License

Copyright (c) 2026 ocs-ai-answerer contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
```

### 11.3 贡献

欢迎提 Issue 与 Pull Request。提交前请：

1. 运行 `npm test`（或双击 `test.cmd`）确保两套自检全部通过
2. 确认没有把 `config.json`、`data/` 目录或个人路径提交进来

---

## 附：技术依据与致谢

- [OCS 官方文档](https://docs.ocsjs.com/docs/work)
- [OCS 答案配置(AnswererWrapper)文档](https://docs.ocsjs.com/docs/other/api)
- [OCS 官方脚本源码](https://cdn.ocsjs.com/ocs.user.js)（v5.1.0，`ocs-match.js` 的答案匹配算法移植自此处，感谢原作者 [enncy](https://github.com/enncy)）
- [DeepSeek 图像理解](https://api-docs.deepseek.com/zh-cn/guides/vision)
- [DeepSeek 模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)
- [DeepSeek 思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode)
- [DeepSeek JSON Output](https://api-docs.deepseek.com/zh-cn/guides/json_mode)
