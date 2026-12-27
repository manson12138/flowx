<p align="center">
  <img src="assets/flowx.png" width="108" alt="Flowx">
</p>

<h1 align="center">Flowx · 你的私人定制 AI 应用</h1>

<p align="center">
  <strong>Flowx 使用你的Codex订阅工作,其余Agent列为后续支持<br>想要什么功能，直接告诉 Flowx。</strong><br>
  让 AI 做出你想用的工具，把你的习惯变成每天自动运行的工作流。
</p>

<p align="center">
  <strong></strong>
</p>

<p align="center">
  <a href="https://github.com/wwog/flowx/releases/latest"><strong>查看最新 Release</strong></a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/Flowx-darwin-arm64.dmg">下载桌面版 ↓</a> ·
  <a href="https://github.com/wwog/flowx/releases/latest/download/flowx-cli-darwin-arm64.tar.gz">下载服务版 ↓</a> ·
  <a href="#安装与启动">安装与启动</a>
  <br>
  <sub>macOS 14+ · Apple Silicon</sub>
</p>

<p align="center">
  <strong>18 秒看懂 Flowx</strong> ·
  <a href="https://github.com/wwog/flowx/raw/refs/heads/main/docs/media/flowx-vertical.mp4">下载竖屏版 ↓</a>
</p>

https://github.com/user-attachments/assets/306b35a4-29be-4dad-8013-2afedd9cdd4a

## SuperAgent · 说出需求，给自己加个功能

“早上出门前，帮我看看今天该骑车还是坐地铁。”

打开 **Agent**，在默认的 **flowx** 项目里点 **创建工作流**。说清你的城市、出门时间和判断标准，让 Codex 帮你搭好流程。

Codex 需要你选择城市、通知渠道等信息时，可以在输入框上方的[提问面板](docs/agent.md#回答问题和补充消息)逐题选择或自行填写。任务运行中也能直接按 Enter 补充文字，无需先停止。

把图片拖到 Agent 对话区，看到「松开即可添加」后放开。点输入框里的缩略图可放大预览，悬停时点右上角的 × 可移除图片。

想看 Agent 做了什么，点「已调用 … 次工具」或「已执行 … 项操作」，再点任一行。电脑操作优先显示 Codex 提供的标题。展开后可以查看和复制**调用参数**与**返回结果**，包括搜索条件、实际返回的条目和电脑操作脚本。工具返回截图时，点击缩略图可放大、切换图片或按原始尺寸查看。详情保存在本机，文本中的常见凭据会被遮盖，截图按原样保存。[查看详情的范围与限制](docs/agent.md#消息审批与持久化)。

也可以让 Agent 用表格对比不同天气下的出行建议，再列一份出门清单。回复中的 Markdown 标题、列表、引用、表格和代码块会随消息显示。代码块带行号，支持明暗主题语法高亮。未标注语言时会自动识别，无法识别时显示纯文本。超过 12 行的代码可以展开和收起，复制始终得到不含行号的完整代码。

新聊天默认选择「帮我批准」，由 Codex 根据你的要求和具体操作决定是否需要你确认。打开 **工作流** 就能看到最新的名称、画布和定时状态，无需重启。想逐次确认改动，可以在输入框下方切换到「由我批准」。

想在侧栏加一页自己的骑行日历？在默认项目里直接描述需求，或点 **创建插件** 填入开头。Agent 可一次读取同名插件信息、当前规范和所需模板。要求安装时，可以在同一份暂存代码上完成检查、测试和安装。测试和安装分别请你确认。

[运行时发现插件](docs/agent.md#运行时-mcp-和插件指引) `flowx-discovery` 提供搜索、读取和调用三个入口。普通聊天不会预载目录。模型按需读取英文开发指引和当前主机的真实参数。工作流可以一次提交完成校验、保存和指定的试跑。节点插件可以在安装前用样例输入验证实际输出，结果不符就停止发布。使用插件白名单时，请启用 `flowx-discovery`，管理外部插件还需要 `flowx-plugins`。见[工作流和节点插件实测](docs/development-benchmark.md)。

![在 Flowx 的 Agent 新聊天中，用两句话描述成都通勤早报的时间和判断规则](docs/screenshots/agent.png)

## 可视化工作流 · 说一次，周一到周五都记得

早上 8 点查成都天气。降雨概率达到 50%，提醒你带伞坐地铁。低于 50%，AI 再结合气温和风速，给出骑行和穿衣建议。

明天想晚点出门？改一下时间。换了城市？改一个节点。临时起意，现在就能跑一次。

点选节点，或用 Tab 聚焦节点标题后按回车。展开「连线与位置」，就能选择已有步骤、改接分支、接回循环或移动节点。窄窗口里，设置面板和底部工具栏分开显示。查看「？」帮助会保留正在填写的内容，JSON 没写完时点击运行会回到出错的字段。

右键点击节点，或选中后打开底部的「更多」，都可以选择「删除节点」。例如，定时触发器接到天气查询后，删除手动触发器会保留定时连线和后续步骤。

![成都通勤早报画布，定时和手动入口共用天气查询，随后分支生成地铁或骑行建议](docs/screenshots/commute.png)

<details>
<summary><strong>把这份早报改成你的</strong> · 下载模板与试用步骤</summary>

1. 在插件市场安装「城市天气」，在 **Apps** 连接本机已登录的 **ChatGPT-Codex**。
2. 打开[通勤早报模板](docs/commute.flowx.json)，点击 **Download raw file**，把文件拖入 Flowx。换成你的城市，点 **手动运行**。
3. 模板默认在 **Agent** 里生成早报。想发到手机，可将两个分支都连到同一个[微信发送节点](docs/apps.md#微信工作流节点)，消息填 `{{prev.text}}`。确认效果后开启定时，保持 Flowx 运行。

</details>

## 插件市场 · 你的 Flowx，可以和别人的完全不同

在默认 **flowx** 项目的 Agent 对话里说「安装插件市场的城市天气插件」。Agent 会搜索默认市场和你添加的所有市场，按来源列出[插件卡片](docs/agent.md#从消息卡片安装市场插件)。卡片显示对应市场的插件图标、名称和版本。点击卡片上的 **安装**，核对来源、版本和注册内容后，点 **批准安装**。整个过程可以留在当前对话里。

想仔细看一条推荐，可以点横幅右下角的暂停按钮。用键盘聚焦推荐时，轮播会停在当前项，点「继续自动轮播」才会重新播放。

安装[软件包管理](https://github.com/wwog/flowx-marketplace/tree/main/flowx-package-viewer)后，在「软件包」页查看 Homebrew、Cargo、npm、pnpm 和 uv 的本机清单。可以在后台检查版本、更新或卸载单个包，也可以一键更新筛选结果。只有确认管理器自身有新版时，分组才显示更新按钮和版本变化。

装上「城市天气」，侧栏多了天气页，画布也多了查询天气的节点。[默认市场](https://github.com/wwog/flowx-marketplace)由独立仓库维护。开发好自己的插件后，在 **插件 → 插件市场 → 提交插件** 用 GitHub 账号[投稿或升级](docs/extensions.md#向默认市场投稿)。维护者合并 PR 后，其他人就能在市场安装。

Flowx 的[自研内核](docs/kernel.md)采用 **Cordis 式的插件设计**。从一个工作流节点到一整页应用，都可以做成插件，按需安装、停用或分享。

在 **Apps → 开发工具 → [GitHub](docs/apps.md#github)** 点击「连接」，复制一次性代码，粘贴到自动打开的 GitHub 页面完成授权。首次投稿只能新增一个插件目录并追加一行市场索引。只有首次投稿的 GitHub 账号可以升级该插件，版本号必须提高。提交前可核对即将公开的文件，在 **我的投稿** 可以查看审核意见、补充修改和发布新版本。

原投稿人可在 **插件 → 插件市场 → 我的投稿 → 申请下架** 选择自己名下的插件，说明原因和用户影响，预览删除范围后提交 PR。仓库所有者审核合并后，[下架](docs/extensions.md#申请下架)才会生效。已安装的本地副本会保留。公开说明会检查常见凭据，请在提交前人工复核。若上次升级失败且未创建 PR，仍可申请下架。

## 微信与 Telegram · 把私人助手带在身边

微信和 Telegram 专属会话都能[在手机上审批和回答问题](docs/agent.md#私聊审批与提问)。按提示单独回复「允许此次」或「允许此次对话」，就能继续原任务。「帮我审批」切换后续审核，已经弹出的请求仍需单独允许。遇到提问，回复选项编号、选项文字或自己的答案即可。

MCP 工具的完整参数和文件修改差异只在本机审批面板展示。手机提示会列出工具或文件名。若旧口令因时间不匹配被拒绝，请核对最新提示后重新回复。

**在会话里看工作流通知。** 微信和 Telegram 专属会话会实时显示工作流发给本人和从本人私聊收到的消息。点击消息上方的工作流名称，直接查看[那次运行的记录](docs/agent.md#工作流消息)。这些记录不会启动 AI 对话或改变待审批请求。

**在 Telegram 随时问。** 发一句「今天天气怎么样」，就能收到气温、降雨预报和穿衣建议。路上随手拍张图发过去，回到电脑前还能打开 Flowx 接着聊。

![在 Telegram 私聊里询问成都天气，Flowx 的 Agent 专属会话同步显示问题、查询过程和回复](docs/screenshots/telegram.png)

**让微信每天送来早报。** 在画布上连起定时触发、城市天气、Agent 和微信，出门前就能收到一句「早呀，今天出门穿件厚点的外套吧」。几点发、查哪里、用什么语气，随你定。

![微信 ClawBot 收到成都天气早报和穿衣提醒，右侧是查询天气、调用 Agent 并发送微信的 Flowx 工作流](docs/screenshots/wechat.png)

## 让 AI 去你常用的地方工作

- **在聊天里点一下，流程接着跑。** 用 [Telegram 按钮](docs/apps.md#telegram)确认下一步，或让工作流等你在微信里回复指定文字。
- **把缺陷交给 AI，把合并留给自己。** [从 TAPD 缺陷开始](docs/agent.md#从-tapd-预告到人工合并)，让 Agent 在独立的 Git 工作区修复、跑测试。看过差异，再决定是否合并。
- **重要的事，等你点头。** 定时、消息或 Webhook 都能启动工作流。加上人工确认，哪怕中途重启，也能回来继续[审批](docs/approval.flowx.json)。

## 安装与启动

如果直链暂不可用，请从[最新发布页](https://github.com/wwog/flowx/releases/latest)的 **Assets** 里选择桌面版（`.dmg`）或服务版（`flowx-cli-*.tar.gz`）。两版共用本机数据。

| 版本 | 下载文件 | 启动方式 |
| --- | --- | --- |
| **桌面版** · 日常使用 | `Flowx-darwin-arm64.dmg` | 打开镜像，把 Flowx 拖入「应用程序」后打开。若附带「安装说明.txt」，请先阅读。 |
| **服务版** · 独立 CLI | `flowx-cli-darwin-arm64.tar.gz` | 对照同一发布页的 `SHA256SUMS` 校验，解压到空目录。运行 `./cli/flowx`，用浏览器打开终端显示的地址。 |

**接入私人助手**　先在本机登录 Codex，再到 **Apps → AI 助手 → ChatGPT-Codex** 连接。用[微信扫码绑定 ClawBot](docs/apps.md#微信-clawbot) 并发一条私聊消息，或从插件市场安装 [Telegram](docs/apps.md#telegram) 并绑定自己的机器人。收发消息时请保持 Flowx 运行。

**空闲时释放内存**　微信和 Telegram 各自的 Codex 进程空闲 5 分钟后退出，通用 Codex 进程空闲 15 分钟后退出。执行任务和等待审批期间暂停计时。Flowx 继续收消息，下次提问时自动唤醒 Codex，保留[会话历史和记忆](docs/agent.md#微信项目的记忆与归档)。

**[外观设置](docs/workbench.md#设置与全局外观)**　工作台默认跟随系统，也可在「设置 → 外观设置」固定使用浅色或深色。桌面版从 macOS 14.0 起支持这三种模式，重新打开时从首屏沿用上次选择。

工作台和弹窗在鼠标点击、触摸或自动聚焦时默认不显示额外的焦点框，键盘导航和系统强制颜色模式保留焦点提示。

**[节日氛围](docs/workbench.md#节日氛围)**　节日装饰提前两天出现，节日次日零点自动消失。可以在「设置 → 节日氛围」关闭。

**桌面更新**　桌面发行版打开工作台后自动检查一次，运行期间每 2 小时再检查一次。也可以随时在「设置 → 软件更新」手动检查。桌面版会直接升级到最新稳定版。当前版本之后的任一稳定版标记了强制更新，就必须升级到最新版。普通更新可选「忽略此版本」，仍可在设置里手动下载，发布新版后会再次提醒。

候选版更新前，请退出 Flowx、停止服务并备份 `~/Library/Application Support/Flowx-App/data/`。默认页面和 API 无需登录，请只运行可信插件和脚本，勿将端口直接开放到公网。

<details>
<summary>从源码启动 · Node.js 26+ 和 pnpm</summary>

在仓库根目录运行以下命令，打开终端显示的地址。

```bash
pnpm install
pnpm flowx
```

开发 [Apps 连接插件](docs/apps.md#连接插件的架构)时，可以省略 `icon` 使用默认图标。分类、视图和连接方式仍须声明。

</details>

[工作台](docs/workbench.md) · [Agent](docs/agent.md) · [连接应用](docs/apps.md) · [开发插件](docs/extensions.md) · [HTTP API](docs/api.md) · [系统架构](docs/architecture.md)
