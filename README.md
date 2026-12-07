# TurnFold

为 DeepSeek Harness（DSH）提供按请求的历史轮次折叠。TurnFold 把已完成的旧对话链转为可读的原文归档片段，并保留近期回合的原始协议结构。

TurnFold reduces replayed model-turn structure without creating summaries or rewriting stored conversations.

## 功能与边界

- 按轮次阈值触发，独立设置需要原样保留的近期轮数。
- 支持 DSH 请求消息、Responses `input` 和 Anthropic `messages` 的适配。
- 自动选择处理位置：没有外部压缩器时使用 `stream`；检测到 billion-context 时使用其 `egressTransforms` 出口。
- 保护首尾用户指令、系统消息、未完成工具链、媒体和无法安全表达的协议内容。
- 可选归档已完成的旧推理回合；必须显式指定允许的上游来源。
- 保存开关、停用插件、卸载 bundle 会同步外部出口。运行状态与已保存设置分别显示。

**轮次折叠不等于 token 压缩。** 归档仍携带原文，可能略微增加请求体积；它不解决所有上下文窗口错误，也不保证任意上游都会采用相同的轮次计数。TurnFold 不生成摘要，不改写本地聊天、压缩检查点或供应商响应。

## 运行要求

| 项目 | 要求或范围 |
|---|---|
| DSH | 包声明的兼容范围为 `^0.2.2-rc.5` |
| Node.js | 包声明 `>=22`；开发和完整测试建议使用 Node.js 24 |
| 配置界面 | DSH 的插件管理器及共享配置表单服务 |
| 外部出口 | 可选的 billion-context，须支持 `egressTransforms` 和 `POST /__bili/config/reload` |
| 外部开关控制 | 当前实现限定为原生 DSH 桌面宿主的 `desktop` profile |

不安装 billion-context 也能使用 `stream` 路径。CLI、临时 profile 和诊断进程不会自动接管桌面 profile 的外部出口。其他宿主或压缩器需要相应适配，不能仅凭配置文件存在就认定已经生效。

## 安装与升级

1. 从 [GitHub Releases](https://github.com/zzc775/dsh-turn-fold/releases) 下载对应版本的 `dsh-turn-fold-<版本>.tgz`。
2. 打开 DSH 的插件管理器，使用其本地插件包安装入口选择该文件或填写本地包路径。入口名称以所用 DSH 版本为准。不要解压后把整个开发工作区当作插件目录。
3. 启用 `dsh-turn-fold` bundle 及其 `turn-fold` 组件，打开 TurnFold 设置。
4. 设置需要的阈值，点击 **保存**，查看运行状态。使用外部出口时，应确认注册及运行时同步成功。

升级时通过插件管理器安装新包，保留现有参数。宿主若仍显示旧版本，应使用宿主支持的插件重载方式或正常重启一次；新版本加载完成后，普通设置保存会自动同步出口，无须每次重启。

### 从旧版本升级到 2.7.0

本版不预置任何供应商或上游来源。若需要继续使用旧推理回合归档，请同时开启 `foldCompletedReplay` 并填写 `replayUpstreamOrigins`。空列表不会启用此归档能力，已有普通轮次折叠不受该列表影响。

## 快速开始

通常保留以下默认值即可：

- `foldAtUnits: 60`：历史达到 60 个本地估算模型轮次后才主动折叠。
- `keepRecentUnits: 12`：近期 12 轮保留原始结构，只考虑更早的可折叠链。
- `placement: ''`：自动选择位点。
- `foldCompletedReplay: false`：默认保护加密推理和回放状态。

修改设置后须点击 **保存**。未保存的草稿不会改变实际行为。`keepRecentUnits` 大于当前历史轮数时，没有足够旧的内容可供折叠，这是正常情况。

### 可选：归档已完成的旧推理回合

此功能只用于 `egress`。开启后，符合条件的旧 Responses 回合会保留可见摘要、消息、工具参数和结果的文本投影，同时停止回放这些旧回合的加密推理状态；近期保留部分继续携带原始协议。它保留可见内容，不保留已归档回合的隐藏推理状态，也不会把密文写入普通文本。

必须同时满足以下条件：

1. `foldCompletedReplay` 为 `true`。
2. 实际请求的上游 origin 位于 `replayUpstreamOrigins`。
3. 请求协议、轮次、完整工具链和体积守卫允许折叠。

例如，上游地址为 `https://api.example.com/v1/responses` 时，列表填写 `https://api.example.com`。每行只接受一个 HTTP(S) origin，包含协议、主机和有效端口，不带路径、查询或片段，不支持通配符。不要填写 API 密钥或带凭据的 URL。空值、无效来源和未匹配来源保持保守处理。

以下是配置字段示例，可用于理解设置含义，不是完整 profile 文件：

~~~yaml
enabled: true
providers: []
placement: ''
foldAtUnits: 60
keepRecentUnits: 12
foldCompletedReplay: true
replayUpstreamOrigins:
  - https://api.example.com
overhead: 0.02
retryOnLimitError: true
maxLimitRetries: 2
autoRegister: true
diagnostics: true
~~~

示例域名仅用于说明配置，不会自动成为可用的模型服务。

## 设置参考

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 启用折叠。保存为关闭后停止折叠后续请求。 |
| `providers` | `[]` | DSH provider ID 列表；空列表表示全部。用于 DSH 请求路径的选择，不能作为全局 egress 的供应商隔离边界。 |
| `placement` | `''` | 自动；也可设置 `stream`、`egress`、`off`。billion-context 活跃时，强制 `stream` 会被安全策略覆盖为 `egress`。 |
| `foldAtUnits` | `60` | 主动折叠阈值，整数，范围 8–95。轮次是本地估算，不等于消息条数。 |
| `keepRecentUnits` | `12` | 原样保留的近期轮数，整数，范围 0–500。工具链不会被从中间拆开。 |
| `foldCompletedReplay` | `false` | 允许归档已完成的旧推理回合；仅 egress，且受 origin 列表限制。 |
| `replayUpstreamOrigins` | `[]` | 允许旧推理回合归档的明确上游来源列表。默认不允许任何来源。 |
| `overhead` | `0.02` | 允许的体积增长比例，范围 0–1；超过后放弃本次折叠。 |
| `retryOnLimitError` | `true` | 仅 stream：在尚无可见输出的轮次限制失败后尝试加深折叠。 |
| `maxLimitRetries` | `2` | 同一逻辑请求的额外轮次限制重试次数，整数，范围 0–5。 |
| `autoRegister` | `true` | 检测到适配的外部压缩器时自动注册出口；关闭不等于关闭已有出口，停止折叠请使用 `enabled` 或管理器开关。 |
| `diagnostics` | `true` | 最多保留 40 条内存诊断，记录计数、布尔值和短枚举，不记录聊天正文、工具参数或密钥。 |

`providers` 是 DSH 的 provider ID，不是模型名称或 URL。billion-context 的 egress hook 是全局出口，拿不到 DSH 的 provider ID；普通出口折叠可能覆盖该代理上的其他匹配请求。`replayUpstreamOrigins` 只限制可选的旧推理回合归档，不是整个出口的通用流量白名单。

## 开关与实际运行状态

设置页的 `enabled`、插件管理器中的组件开关和 bundle 开关共同约束运行。任一层关闭时都不应继续由 TurnFold 折叠后续请求；重新启用 bundle 时仍会尊重已保存的 `enabled`。

外部出口同步按以下顺序执行：

1. 先关闭共享运行时 gate，阻止已加载模块继续处理后续请求。
2. 更新本插件拥有的配置与模块。
3. 调用本机代理的配置重载接口。
4. 只有重载明确成功，且设置要求开启时，才打开 gate。

运行中的桌面 owner 每 10 秒续期，ON 租约为 45 秒；owner 意外消失或 gate 无法读取、格式无效、租约过期时，托管模块停止折叠。旧实例退出不能关闭已经由新实例接管的 gate。重载失败会保持 gate 关闭，并在插件仍运行时重试。

“已保存”只表示配置提交成功。使用外部压缩器时，还需查看 **实际出口开关**、注册状态及错误代码。关闭 TurnFold 不保证下一条消息马上触发上游轮次限制，已在途请求也不会被倒回重做。

## 与压缩器协作

| 运行环境 | 自动位点 | 顺序 |
|---|---|---|
| 没有压缩器 | `stream` | TurnFold → 上游 |
| DSH 内置压缩器 | `stream` | 内置压缩 → TurnFold → 上游 |
| 检测到 billion-context | `egress` | 代理会话处理 → TurnFold → 传输 |
| TurnFold 关闭 | `off` | 原请求按现有管线继续处理 |

外部压缩器根据原始消息身份和内容识别覆盖关系，因此 TurnFold 不会先在 stream 中改写它的输入。egress 尚未可用时，插件不会冒险在前置路径折叠同一份历史。

请求包含服务端会话状态（如 `previous_response_id` 或 `conversation`）时，出口不会把增量请求当作完整历史折叠。未知协议或受保护内容可能让部分链或整个请求保持原样。

守卫拒绝、协议无法安全表达或出口 gate 不可用时，TurnFold 放弃本次变换，让原请求继续现有管线；不会为了强行降低轮次而删除受保护内容。

## 外部配置与诊断

适配器查找现有 billion-context 配置：优先 `BILI_CONFIG_FILE`，否则使用 `XDG_CONFIG_HOME` 下的 `billion-context/billion-context.json`；未设置时回退到用户主目录的 `.config`。重载使用本机 `127.0.0.1`，端口来自 `BILI_PORT`，默认 `18787`。

托管文件位于该配置旁：

- `.turnfold/turnfold-<sha256>.mjs`：带设置快照和来源校验的独立出口模块。
- `.turnfold-runtime.json`：当前 owner、开关与租约，不含聊天正文。
- `billion-context.json.turnfold.lock/`：协作配置写入锁的票据目录。

配置写入只更新托管出口条目，保留其他配置区域。来源、路径或内容哈希冲突会报错，不会静默覆盖同名的外来模块。锁只能协调采用相同协议的写入者，其他编辑器同时改文件仍可能触发冲突。

插件提供以下宿主内接口，访问仍受 DSH 的连接认证约束：

| 接口 | 用途 |
|---|---|
| `GET /api/dsh-turn-fold/status` | 设置、位点、运行时控制状态及有限诊断。 |
| `GET /api/dsh-turn-fold/adapters/billion-context` | 检查注册与模块来源。 |
| `POST /api/dsh-turn-fold/adapters/billion-context` | JSON 请求 `{"action":"configure"}` 或 `{"action":"remove"}`。 |
| 工具 `turnfold_compressor` | `status`、`configure`、`remove`，与适配器接口使用同一服务。 |

写操作使用已保存设置，不接收调用者任意传入的新参数。这个工具只管理外部出口注册，本身不会调用模型生成摘要。

## 常见问题

**没有发生折叠。** 检查是否保存、组件和 bundle 是否开启、历史是否达到阈值、近期保留预算是否过大，以及是否存在未完成工具链或不支持的协议内容。体积增长超过 `overhead` 时会主动放弃。

**旧推理回合仍保留原始结构。** 确认使用 egress、`foldCompletedReplay` 已保存为开启，并且实际上游 origin 精确匹配列表。默认空列表不会启用这项能力。

**显示“同步失败”或 `reload-failed`。** 检查代理是否运行、端口是否一致、配置是否可读，及版本是否提供重载接口。失败时不要把磁盘上的 `enabled: true` 当作运行时已开启。

**显示 `profile-not-owner`。** 当前进程不满足桌面出口所有权条件；临时 profile、CLI 和诊断脚本不会控制正式桌面出口。

**显示 `registration-conflict`、`module-conflict` 或 `companion-conflict`。** 先保留现有文件并检查来源，不要删除校验代码或强行覆盖。`owner-superseded` 则表示另一个实例已接管，应检查是否存在重复宿主。

**仍然出现上下文窗口或轮次限制。** 轮次守卫和 token 预算是不同问题。受保护历史、近期预算、上游计数差异都可能使请求仍然超限；egress 也没有响应通道来执行 stream 的失败重试阶梯。

## 停用与卸载

先在 DSH 插件管理器关闭组件或 bundle，再卸载插件。正常生命周期会关闭 gate、禁用本插件的外部出口并请求代理重载；如界面报告同步失败，应先检查代理状态。

移除注册会保留生成的模块文件。已有且经过校验的 `turnfold-legacy-coverage-recovery` companion 会随总开关停用；本包不会为新安装创建会话专属恢复数据，也不会删除旧摘要、恢复清单或数据库。不要手工清空整个代理配置目录。

## 开发

~~~sh
npm install --ignore-scripts
npm run build
npm run check
npm test
npm pack --ignore-scripts
~~~

`@deepseek-ai/schemastery` 是 peer dependency，运行时由 DSH 提供。常规开发使用 `npm install --ignore-scripts` 安装依赖；若要复用本机已有依赖，可显式执行 `node scripts/link-peer.mjs <schemastery包目录>` 或设置 `TURNFOLD_SCHEMASTERY_PATH`。脚本不自动扫描 profile，也不会覆盖已安装的 peer。不要提交生成的 `node_modules`。

`npm test` 使用 Node 内置测试运行器。单元与合成数据测试覆盖协议保护、工具配对、字节守卫、origin 隔离、开关同步、所有权、重载失败及并发配置写入。真实宿主集成测试默认跳过，不扫描或启动本机 DSH；仅在显式设置 `TURNFOLD_DSH_EXECUTABLE` 指向用户自己的 DSH 可执行文件时运行。不能把跳过解释为已通过。

修改 `core/`、`protocol/` 或 `placement/egress.js` 后，必须重建并提交 `placement/egress-standalone.mjs`；外部代理加载的是独立产物。`npm pack` 依据 `package.json` 的 `files` 列表生成安装包。

本地分析自己的会话可使用 `node scripts/measure-session.mjs <session.jsonl> [keepRecentUnits] [foldAtUnits]`。请不要把会话文件、密钥、真实配置、日志、恢复清单或诊断备份提交到仓库、Issue 或 Release。

图示生成是可选开发步骤：SVG 使用 `node scripts/make_diagrams.mjs [output-directory]`；PNG 需要 Python/Pillow，运行 `python scripts/make_diagrams.py --output <directory> --font <CJK-font-file>`，也可用 `TURNFOLD_DIAGRAM_FONT` 指定字体。默认输出目录为 `docs/diagrams`。

## 源码结构

~~~text
core/              轮次、完整链、候选选择、原文归档与体积守卫
protocol/          DSH / Responses / Anthropic 适配
placement/         stream、egress 与独立出口产物
adapters/          外部压缩器配置注册及来源校验
runtime-control.js 桌面所有权、共享开关、租约与重载
config-lock.js     进程间协作锁及原子文件替换
settings.js       默认值、配置快照与输入归一化
detect.js         压缩器正面探测
policy.js         单一位点决策
index.js          DSH 插件入口、事件和生命周期
client.js         配置草稿、保存与运行状态界面
test/             单元、合成与可选真实宿主集成测试
scripts/          构建、依赖连接、图示与本地分析工具
~~~

实现细节见 [技术架构](docs/ARCHITECTURE.md)，版本变化见 [CHANGELOG](CHANGELOG.md)。

## 隐私与许可

插件在本机计算折叠，不调用额外的摘要模型；stream 路径启用轮次限制重试时，可能向已配置的模型服务发起额外尝试（最多 `maxLimitRetries` 次）。折叠后的原文仍会沿用户已经配置的模型请求发送；这不构成额外的隐私隔离层。诊断不保存正文，停止插件后清空内存缓冲。

本项目采用 [MIT License](LICENSE)。
