# 桥接 Session：把一个外部聊天当作 Session 使用

状态：助手模式（第 9 节）是 2026-12-05 的候选，未发布。以下是 2026-11-30 的状态。

状态（2026-11-30）：客户端候选，分支 `feat/tg-thread-client`，未发布。插件部分（`thread_external`，v0.2.71）和 tg-userbot v2 已在线。Jamie 的设备验收未做。

## 目的

tg-userbot 把每个 Telegram 聊天映射成一个 Session（主 Thread）。在这个 Session 中输入的普通文本直接发到 Telegram，不经过 agent。客户端要让用户清楚地看到这一点，并提供聊天客户端的基本操作。

Jamie 在 2026-11-30 确认做四项：

1. 输入框显示目标聊天。
2. Session 行有标记。
3. 可以对一条聊天消息回复。
4. 发出的一条消息只显示一行。

## 用户看到什么

### 1. 输入框显示目标

| 项目 | 桌面 | 手机 |
|---|---|---|
| 位置 | 输入卡片的工具行，在「＋」和发送按钮之间 | 输入卡片上方的一行 |
| 文字 | `To James on Telegram`，后面是 `as jacob` | 相同 |
| 占位文字 | `Message James on Telegram` | 相同 |
| 发送按钮提示 | `Send to James on Telegram` | 不变 |

- `James` 是 Session 标题去掉开头的 `TG · `。用户改了标题时，显示新标题。
- `jacob` 是账号别名。不同账号有同名聊天，所以始终显示账号。
- 标记只出现在桥接的主 Session。它的 side chat 的输入发给 agent，输入框保持 `Message Hermes`，不显示目标。

### 2. Session 行的标记

桥接的 Session 行带一个蓝色小纸飞机（`#229ED9`）。

- 桌面：侧边栏的 Project 树、Recents、Todo。标记在行的右侧，与 draft、Running、未读点和 todo 旗标在同一区域；标题仍与其他行对齐。悬停卡片的状态中有 `Telegram chat`。
- 手机：Channel 的 Session 列表、Recents、Todo、搜索结果。标记在标题下面一行的开头。
- 读屏文字是 `Telegram chat`。
- 桥接给出自动回复状态时，纸飞机的右下角有一个小圆点：绿色是开，黄色是暂停，灰色空心是关。读屏文字和桌面悬停卡片变成 `Telegram chat, auto-reply on`、`… off` 或 `… paused until 22:56`。
  - 状态变化时圆点跟着变。暂停到时间后，圆点自己变成绿色。
  - 圆点叠在纸飞机上，不占一行的位置，所以不会与 Running 的绿点混淆（Running 有文字）。
  - 列表中的圆点只显示状态，不能点。切换在 Session 的输入框旁边（第 6 节）。
  - 桥接没有给出状态时只有纸飞机，与以前一样。

### 3. 回复一条消息

聊天消息行（`#40 ← James: …` 或 `#41 → Jacob: …`）的 toolbar 第一个按钮是 **Reply**。

1. 点 Reply。
2. 输入框开头出现 `#40 `，光标在末尾。已有的草稿保留；草稿已有回复前缀时，换成新的编号。
3. 用户输入文字并发送。Reply 本身不发送任何内容。

一行中有几条消息时（几条消息一起到达），Reply 先让用户选一条：桌面是原生菜单，iOS 是 Action Sheet，Android 是对话框（最新的两条）。

`⚙ …` 记录行和普通文字行没有 Reply。

### 4. 发出的消息只显示一行

以前发一条消息显示三行：输入、`✓ 已发送 #39`、回显的 `#39 → Jacob: …`。现在只显示输入这一行，时间旁边有 `#39`。

- 带附件的发送也一样（2026-12-04，Jamie：「从 hermes-app 发送的可以和文本一样不回显。不是从 hermes app 发送的完整回显，包括文本」）。一次发送变成几条 Telegram 消息时，回复列出全部编号（`✓ 已发送 2 个文件 #122 #123`）。这些编号的回显都不显示，带附件或文件卡片的回显也不显示。输入行显示文字和上传的附件，时间旁边是第一个编号。
- 发送失败的回复（`✗ …`）照常显示。
- 从别处发出的消息（手机上的 Telegram、agent 在 side session 中发的）没有输入行，完整显示为 `#41 → Jacob: …`，包括文字和附件。
- 同一行里其他人的消息保留，只去掉自己那条回显。这样的一行里，附件不按消息区分，所以都保留。
- 没有显示的行仍在服务器的历史和 agent 的上下文中。未读结果、搜索结果和 side chat 标记指向这些行时，客户端用对应的输入行代替。

### 5. 同时改动

桥接的主 Session 中，toolbar 不再有 **Retry**。主 Session 不运行 agent，没有可以重试的回复。

### 6. 自动回复开关

桥接的主 Session 中，输入框的目标旁边有一个按钮。它显示这个聊天的自动回复状态，点一下就切换。

| 状态 | 按钮 | 点一下 |
|---|---|---|
| 开 | 绿色圆点，`Auto-reply on` | 关闭 |
| 关 | 空心灰色圆点，`Auto-reply off` | 打开 |
| 暂停 | 黄色圆点，`Auto-reply paused`，桌面还显示 `until 22:56` | 立刻恢复 |

- 暂停的意思：自动回复是开的，但用户刚从这个 Session 发了消息，桥接在等待（tg-userbot 等 30 分钟）。暂停期间收到的消息不会被自动处理。
- 暂停到时间后，按钮自己变回「开」，不需要新的消息。
- 切换不在聊天中留下任何行。
- 按钮显示的状态总是服务器给出的状态。点击后按钮变灰等待，新状态到达后恢复；请求失败时显示一行错误，状态不变。
- 断线时按钮显示但不能点。
- 桌面：按钮在工具行，目标的右边。悬停时显示完整说明。手机：按钮在目标行的右端。
- 没有按钮的情况：桥接没有给出状态（旧的 tg-userbot 或旧的插件）、普通 Session、side chat。

### 7. 回复模式（2026-12-02）

Jamie 的要求：所有聊天默认 `decide`，私聊也一样；自动回复开关可以设置回复模式。桥接给出回复模式时（插件 `thread_external_reply_modes`，tg-userbot 2026-12-02 起），按钮不再直接开关，而是打开一个菜单：

| 模式 | 菜单文字 | 意思 |
|---|---|---|
| `off` | Off | 关闭自动回复 |
| `decide` | When needed | 判定模型判断需要时才处理（默认） |
| `mentions` | When mentioned | 群里只在 @ 或回复本账号时处理；私聊没有这一项 |
| `all` | Every message | 每批消息都处理 |

- 按钮文字：开时 `Auto-reply: when needed`（模式名），关时 `Auto-reply off`，暂停时 `Auto-reply paused`。圆点颜色同第 6 节。
- 菜单中当前模式有勾。暂停时选当前模式就是立刻恢复。关掉菜单不发任何请求。
- 桌面：系统菜单，出现在按钮下面。iPhone：底部的操作表，最后一项 Cancel。Android：系统对话框最多三个按钮，所以列出其他模式；暂停时第一项是 `Resume: <当前模式>`。
- 菜单项和命令都来自桥接。客户端只提交桥接声明过的命令（`/tg-reply off|decide|mentions|all`），服务器也只接受这些隐藏命令。
- 旧的客户端仍是开/关按钮：开 = `/tg-reply on`（保留当前模式），关 = `/tg-reply off`。

### 8. 按需下载的文件（2026-12-03）

Jamie 的要求：「在附件的位置留一个下载按钮，我决定是不是需要下载这个文件」「原行」。tg-userbot 收到图片以外的文件时不下载（图片照常自动下载），消息上带一个文件列表（插件 `external_message_files`，`docs/external-messages.md` 的 “Files on demand”；tg-userbot `docs/design.md` 3.7）。

- 消息的 `files` 列表按顺序显示在这条消息的附件位置，每项一张文件卡片：文件类型图标、文件名、大小。
- 按状态显示：

| `state` | 卡片 | 按钮 |
|---|---|---|
| `remote` | 文件名和大小 | **Download**（有 `command` 时才有；没有 `command` 的文件太大，卡片写 `Too large for the App`） |
| `fetching` | 加 `Downloading…` 和转圈 | 没有 |
| `failed` | 加错误原因（`error`） | **Retry**（提交同一条 `command`） |
| `attached` | 换成这个附件（`attachment_id`），和普通附件一样能打开、保存、预览 | 附件自己的操作 |

- 点 Download：`POST /v1/threads/{id}/messages`，`{client_message_id, text: <command>, automated: true, hidden: true}`，和自动回复开关相同。插件只允许隐藏 `remote` 或 `failed` 文件声明的 `command`。点击后卡片立刻显示 `Downloading…`，直到服务器给出新状态；receipt 的回复以 `✗` 开头时显示失败原因并恢复按钮。
- 新状态和附件经同步事件到达，客户端重读这条消息。客户端不自己改状态。
- 一条消息有几个文件时，每个文件一张卡片，互不影响。
- 消息的 `attachments` 中被 `files` 项引用的附件不再单独显示，避免重复。
- 只在桥接的主 Session 中显示按钮。side chat 复制的消息、没有 `files` 的旧消息、普通 Session 不变。

### 9. 助手模式：建议回复（2026-12-04）

Jamie 的决定：「确实自动回复很不靠谱。取消自动回复能力，都改为助手模式」。agent 不再自己发 Telegram 消息。判定模型决定是否准备回复；agent 在这个聊天的「自动处理」side chat 里收集资料、给出判断和建议回复。由 Jamie 发出：点按钮，或在 side chat 里说「发」，或在主 Session 自己回复（tg-userbot `docs/design.md` 10.12）。

**建议卡片（side chat 中）**

- 每条建议是一条外部消息：`📝 建议回复 #7 · 回复 #12（James: …）`，下面是建议的全文。
- 消息下面有两个按钮：**Send to Telegram**（主按钮，蓝色）和 **Dismiss**。按钮来自消息的 `actions`（插件 `external_message_actions`）。客户端不写死命令。
- 按钮的状态由桥接给出：

| `state` | 显示 |
|---|---|
| `ready` | 按钮 |
| `running` | 按钮变灰，带转圈 |
| `done` | 没有按钮，显示 `note`（例如 `已发送 #45`） |
| `failed` | 按钮可以再点，旁边是 `note`（失败原因） |
| `hidden` | 没有按钮；有 `note` 时只显示它（例如 `已过时：有了新的建议`） |

- 点一下：`POST /v1/threads/{id}/messages`，`{client_message_id, text: <command>, automated: true, hidden: true}`，和下载文件相同。插件只接受这个 Thread 中 `ready` 或 `failed` 按钮声明的命令。不在聊天中留下行，不运行 agent。
- 点击后按钮立刻变成等待状态，直到服务器给出新状态；receipt 成功不结束等待。回复以 `✗` 开头时，按钮旁边显示原因，按钮恢复。
- 同一条消息一次只能按一个按钮，避免 Send 和 Dismiss 同时进行。
- 断线时按钮显示但不能点。
- 按钮在任何 Session 中都按 `actions` 显示（建议卡片在 side chat 中，side chat 不是桥接的主 Session）。

**有建议的入口（主 Session 中）**

- 绑定的 `auto_reply.suggestion: {count, thread_id}`（插件 `thread_external_suggestion`）表示有建议在等。
- 输入框旁边、助手按钮后面显示一个蓝色小按钮：`Suggested reply`，几条时是 `2 suggested replies`。点一下打开 `thread_id` 的 side chat。
- 那个 side chat 在时间线中的标记也加上 `Suggested reply`。
- 没有 `suggestion` 时都不显示。

**助手按钮的文字**

桥接给出模式时（tg-userbot 一直给出），第 7 节的按钮文字改为：`Assist: when needed`、`Assist off`、`Assist paused`；悬停说明是 `Assist is on: when needed. The agent prepares suggested replies; only you send them.`；菜单标题是 `Assist`。菜单项仍来自桥接（`Off`、`When needed`、`When mentioned`、`Every message`）。没有模式的旧桥接仍显示 `Auto-reply on/off`。

**没有的部分**

- 系统推送：外部聊天消息（`ext:` 回合）不发系统通知（[推送实现](push-notifications.md)）。新建议让 side chat 有未读标记，主 Session 显示入口，没有系统通知。
- Jamie 在主 Session 或手机 Telegram 上自己回复后，桥接把未处理的建议标为过时（按钮变成 `已过时：…`）。客户端不需要做什么。

### 10. @ 成员菜单（候选，未发布）

- 仅桥接群聊（`external.chat_kind: group`）的主 Session 提供；普通 Session、私聊和 side chat 不提供。服务器必须声明 `thread_external_members`，且成员列表非空。
- 打开主 Session 时读取 `GET /v1/threads/{id}/external-members`（沿用配对设备认证）。按连接和 Thread 缓存 5 分钟；页面可见时每 5 分钟刷新，返回页面时先用尚未过期的缓存。失败静默收起菜单，不影响草稿或普通发送。
- 输入开头或空白后的 `@` 显示最多 8 个成员，姓名旁边显示 `@username`（如果有）。按姓名或 username 不分大小写筛选，前缀匹配优先，同一优先级保留服务器的最近发送者顺序。允许姓名中的空格；换行、选中文字或没有匹配项时收起。
- 选择后，用服务器给出的 `insert` 加一个空格替换光标前的 `@<查询>`，光标放在空格后；回复编号、前后草稿都保留，不发送消息。客户端不猜 username，也不生成 Telegram 链接。
- 桌面：输入框上方的浅色列表，↑/↓ 选择，Enter 或 Tab 插入（菜单打开时 Enter 不发送），Esc 收起；也可以点击。输入法确认的 Enter 不拦截。iOS：输入框上方紧凑浅色列表，点一行插入，保留键盘。
- 纯函数在 `packages/client/src/mentions.ts`；双端各自处理原生光标和菜单。共享 client 读取 capability、校验列表并按 Thread 缓存；桌面通过仅限当前页面的 `desktop:external-members` IPC 获取，手机使用该页所属连接。测试模拟服务端接口，真实 Telegram 联调及 Mac/iPhone 键盘、触摸效果待验收；没有发布或更新安装包。

### 11. 每条消息的时间（2026-12-15 发布）

Jamie（2026-12-14）：「tg-userbot 收到的对端消息，每条都要显示有时间」。

- 桥接 Session 中，一行可以有几条 Telegram 消息（几条一起到达、Agent 运行中排队、新 Thread 的最近历史）。服务器给出 `times`（插件 `external_message_times`，tg-userbot 设计 §3.9）时，每条消息单独占一行，右侧显示它在 Telegram 的时间。
- 时间格式：与这一行同一天显示 `HH:mm`；其他日期显示 `MM-DD HH:mm`；不是今年显示 `YYYY-MM-DD HH:mm`。按设备本地时区。读屏文字是 `Sent YYYY-MM-DD HH:mm`。
- 编辑行（`#12 ✎ …`）显示编辑时间。删除行和 `— 最近 N 条历史 —` 这样没有时间的行不显示时间。
- 有逐条时间的行不再显示整行时间。没有 `times` 的行（旧数据、旧插件）保持一段文字和一个整行时间。
- 多行的消息（一条消息中有换行）仍在同一个块中，时间在第一行右侧。
- 代码：`packages/client/src/externalChat.ts`（`parseExternalTimes`、`externalTimedLines`）、`chatPresentation.ts`（`lineClock`）；手机 `timeline.ts`（`lineTimes`）、`ChatTimeline.tsx`；桌面 `connection-service.ts`、`shell.tsx`、`styles.css`（`.external-line`）。
- 测试：`packages/client/tests/external-times.test.mjs`；手机 `chat-row-renders.test.mjs`；桌面 `external-line-times.test.mjs`（含 Chromium 布局：时间在文字右侧、第一行、在消息框内，长消息在时间旁换行）。

## 不变的部分

- 附件按钮照常显示。tg-userbot 还不能从主 Session 发附件，这时它回复一行错误，文本不发出。
- 命令（`/tg-reply`、`/compress`、`/model`）照常。
- 非桥接的 Session 完全不变，即使其中有相同格式的文字。
- Branch 和 Side chat 按钮不变。

## 实现

### 数据

- 服务器在 Thread 行上给出 `external: {source, account, chat_id, chat_kind}`（插件 `docs/thread-external.md`）。`GET /v1/threads/{id}` 和 catalogue 行都有。
- 共享 client 保留这个字段（`Thread`、`ThreadSummary`、目录行）。格式不对的值被丢弃，不让 Thread 行失效。服务器去掉绑定后，本地的行也去掉。
- 目标、标记、回复等既有呈现只看字段是否存在，不看 capability；旧服务器没有这些字段时行为不变。@ 成员列表是按需接口，另按第 10 节的 `thread_external_members` 门控。
- 自动回复状态在绑定里：`external.auto_reply: {state, paused_until?, on_command, off_command}`（插件 `docs/thread-external.md`，capability `thread_external_auto_reply`）。
  - `state` 是 `on` 或 `off`。`paused_until` 是 Unix 秒；过去的时间等于没有暂停，所以桥接不需要在暂停结束时再写一次。
  - 两条命令由桥接声明（tg-userbot 是 `/tg-reply on` 和 `/tg-reply off`）。客户端不写死命令文字。
  - 切换：`POST /v1/threads/{id}/messages`，`{client_message_id, text: <声明的命令>, automated: true, hidden: true}`。插件只允许配对设备隐藏这两条声明的命令。客户端等 receipt 完成；回复以 `✗` 开头算失败。
  - 新状态由桥接写回绑定，经同步事件到达 Thread 行。客户端不自己改状态。
  - `auto_reply` 格式不对时只丢弃它，Session 仍是桥接的，只是没有按钮。
- 消息可带 `files: [{key, name, size, mime?, command?, state, error?, attachment_id?}]`（插件 `external_message_files`）。`state` 是 `remote`、`fetching`、`failed` 或 `attached`；格式不对的项单独丢弃，不影响消息正文和其他文件。`attached` 的 `attachment_id` 指向同一消息的 `attachments`。
  - 只有桥接主 Session 用文件卡片替代相应附件；side chat、普通 Session 和没有 `files` 的消息仍走原附件呈现。客户端不解析正文中的文件标记，也不按 capability 隐藏已经给出的文件。
  - Download/Retry 只发当前消息中 `remote`/`failed` 文件声明的命令，使用隐藏的自动输入并等待 receipt，不进普通发送队列、不插入聊天行。`✗` 回复的原因显示在对应卡片；网络和协议异常只显示通用下载失败文案。服务器状态不由客户端改写。

- 消息可带 `actions: [{key, label, command, style, state, note?}]`（插件 `external_message_actions`）。格式不对的项单独丢弃，最多 4 个；`key` 和 `command` 在一条消息内不重复。`HermesClient.runExternalAction` 只提交当前 Thread 中某条消息 `ready`/`failed` 按钮声明的命令，复用隐藏请求和 receipt 等待；`✗` 回复变成 `ExternalActionError`，`externalActionFailure` 只把它的文字交给 UI。
- `auto_reply.suggestion: {count, thread_id}`：`count` 为 1–999 的整数，`thread_id` 为 Thread ID 格式；格式不对时只丢弃它。

### 与 tg-userbot 的文字约定

客户端解析 tg-userbot 写入的文字，只在桥接的主 Session 中解析。下面的格式改动时，两边要一起改（tg-userbot `docs/design.md` 3.2、5、10.5）：

| 内容 | 格式 |
|---|---|
| 聊天消息 | `#<id> ← <发送者>[ ↩#<id>]: <文字>`，`→` 是本账号发出；多行消息的后续行没有行首 |
| 编辑、删除 | `#<id> ✎ <发送者>: <文字>`、`#<id> 🗑 deleted` |
| 发送成功的回复 | 一行，以 `✓` 开头，以 `#<id>` 结尾；一次发送有几条消息时，结尾是全部编号 `#<id> #<id> …`（旧客户端只读最后一个） |
| 文件标记（模型看到的文字） | `[<kind>: <文件名> · <大小>]`；客户端不解析它，按钮只看消息的 `files` 字段 |
| 回复一条消息 | 输入以 `#<id> ` 开头 |

### 代码

- `packages/client/src/externalChat.ts`（纯函数，桌面和手机共用）：
  - `parseThreadExternal`、`externalTarget`：绑定和输入框文字。
  - `externalLines`、`replyTargets`、`replyDraft`：聊天消息行和回复前缀。
  - `parseAutoReply`、`autoReplySwitch`、`externalMark`：自动回复状态、按钮的文字（开、关、暂停，暂停何时结束）和列表标记的文字。`HermesClient.switchAutoReply`（`index.ts`）发出切换。
  - `ExternalFile`、`parseExternalFiles`：可选文件元数据的类型与容错解析；`externalFileCard`、`externalFileSize`、`externalFileVersion`：卡片文字、大小和本机等待状态的依据；`attachmentsWithoutFiles`：隐藏已在文件位置显示的附件。`HermesClient.fetchExternalFile`（`index.ts`）校验当前 Thread 和声明的命令，复用自动回复开关的隐藏请求及 receipt 等待；`externalFileFailure` 只把桥接明确回复的失败原因交给 UI。
  - `Message.files`（`index.ts`）经历史读取保留；`liveClient.ts` 对不变的 `files` 复用原对象，对只改变文件状态的历史行发布新对象；`mergeSentRows` 去掉只剩本次发送回显的整行，附件和文件也一起去掉（输入行已显示上传的附件）。
  - `sentAnswerIds`（`sentAnswerId` 取最后一个）：回复里的全部编号。
  - `mergeSentRows`：合并规则。一条成功回复属于它上方最早的、还没有回复的输入，中间只能有输入和命令回复。还没有被服务器接受的输入不参与。返回 `alias`（没显示的行 → 代替它的行）和 `merged`。
- 桌面：`shell.tsx`（时间线用合并后的行，`shownRef` 处理未读和定位；输入框目标；`#39` 标记）、`message-toolbar.tsx`（`ReplyButton`）、`reply-request.ts`（同一页面内 toolbar 到输入框）、`navigation-panel.tsx`（行标记，用 `external-mark.tsx` 的 `ExternalThreadMark`）。`DesktopThread.external` 由 `connection-service.ts` 给出。自动回复按钮在 `shell.tsx` 的 `.composer-auto`，经 `desktop:switch-auto-reply` 到 `ConnectionService.switchAutoReply`。
- 手机：`App.tsx`（合并、目标、`reply` 动作，桥接时不提供 `retry`）、`ChatTimeline.tsx`（目标行、占位文字、`#39`、`focusComposer`）、`MessageToolbar.tsx`（Reply）、`ExternalMark.tsx`、`composerFill.ts`（`changeComposer`）、`recentRows.ts`（`external`）、`AutoReplyButton.tsx`（自动回复按钮）。

- 按需文件（桌面）：`renderer/external-message-files.tsx` 在 `shell.tsx` 原有的附件位置显示卡片，`attached` 直接复用 `AttachmentView` 的预览、打开和保存。`DesktopMessage.files` 经 `connection-service.ts` 投影；`desktop-api.ts`、`preload/index.ts`、`main/index.ts`、`connections.ts` 把 `desktop:fetch-external-file` 送到对应连接和 Thread 的 `DesktopConnectionService.fetchExternalFile`。失败只回到发起操作的卡片，不用全局错误横幅。
- 建议卡片和入口（共享 client）：`parseExternalActions`、`externalActionView`、`externalActionVersion`、`externalActionFailure`、`externalSuggestion`（`externalChat.ts`）；`Message.actions` 经历史读取保留，`liveClient.ts` 对不变的 `actions` 复用原对象。
- 建议卡片和入口（桌面）：`renderer/external-message-actions.tsx`（按钮，在 `shell.tsx` 的消息行中附件之后）；`desktop:run-external-action` 经 `preload/index.ts`、`main/index.ts`、`connections.ts` 到 `DesktopConnectionService.runExternalAction`；入口是 `shell.tsx` 的 `.composer-suggestion`，side chat 标记在 `side-chats.tsx` 的 `SideMark`（`suggested`）。
- 建议卡片和入口（手机）：`ExternalMessageActions.tsx`（`App.tsx` 的 `renderAttachments` 在有 `actions` 的行加上它）、`SuggestionButton.tsx`（`ChatTimeline.tsx` 的目标行）、`MessageToolbar.tsx` 的 `SideMark`（`SideChatRow.suggested`）；`timeline.ts` 保留 `actions`，行 memo 比较 `actions`。
- 按需文件（手机）：`ExternalMessageFiles.tsx` 显示卡片与单文件的本机等待/失败状态，`attachmentHelpers.ts` 给出文件类型文字。`App.tsx` 只在桥接主 Session 的附件位置挂载它，使用该页的 client 发隐藏命令；`attached` 复用 `Attachments.tsx` 的 `MessageAttachments` 及原有 gallery。`timeline.ts` 保留 `files`，`ChatTimeline.tsx` 的行 memo 比较包含 `files`，所以只改变文件状态也会重绘。

## 测试（本机，2026-11-30）

- 共享 client：`packages/client/tests/external-chat.test.mjs`，11 项。
- 桌面：`apps/desktop/tests/external-chat-ui.test.mjs`（Chromium，生产组件）：输入框目标的文字和位置、合并后的行、Reply（单条、多条菜单、替换前缀、不发送）、未读结果在输入行确认、普通 Session 不变、side chat 不显示目标、侧边栏标记和标题对齐。
- 手机：`tests/external-chat.test.mjs`、`message-toolbar.test.mjs`、`session-entry-composer.test.mjs`、`router-lifecycle.test.mjs` 中的新项。
- 没有做：Jamie 的 Mac 和 iPhone 上的实际效果；真实账号上的 Reply 和合并。

### 自动回复开关（本机，2026-11-30）

- 共享 client：`external-chat.test.mjs` 新增 3 项：`auto_reply` 的解析、按钮的四种情况（开、关、暂停、暂停已结束）、`switchAutoReply` 发出的请求和等待。
- 桌面：`apps/desktop/tests/external-auto-reply-ui.test.mjs`（Chromium，生产组件）：三种状态的文字、圆点颜色和位置；点击只发一次请求；等待新状态；暂停到时间自己变回开；失败后可再点；断线不可点；没有状态、普通 Session、side chat 没有按钮。
- 手机：`tests/auto-reply-button.test.mjs`，4 项，内容同上。
- 服务器一侧：tg-userbot `tests/e2e/gateway_probe.py` 在真实 Gateway 上用配对设备的 token 发同样的请求，状态切换两次，其他隐藏命令得到 403。
- 全量：client 180 项通过；手机 303 项通过；iOS 和 Android 导出成功；桌面 345 项中 9 项失败，都是本机原有的 Chromium/Electron 环境失败，新测试通过。
- 没有做：Jamie 的 Mac 和 iPhone 上的实际效果；真实账号上的切换。

### 列表中的自动回复状态（本机，2026-12-01）

- 共享 client：`external-chat.test.mjs` 新增 1 项（`externalMark` 的文字和状态）。
- 桌面：`external-auto-reply-ui.test.mjs` 新增 1 项（Chromium，生产组件 `NativeWorkspace`）：三种状态的文字和圆点颜色；圆点在纸飞机右下角、在行内、不碰标题；没有状态时只有纸飞机；暂停到时间自己变；行上的状态变化时标记跟着变；Recents 行相同。
- 手机：`tests/external-mark.test.mjs` 2 项，`tests/external-chat.test.mjs` 新增 1 项（Recents 和 Todo 行带状态）。
### 回复模式（本机，2026-12-02）

- 共享 client：`external-chat.test.mjs` 新增 2 项（`mode`/`modes` 的解析、按钮文字和菜单项、`autoReplyCommand`），`switchAutoReply` 测试新增按模式提交和未知模式不发请求。
- 桌面：`external-auto-reply-ui.test.mjs` 新增 1 项（Chromium，生产组件）：按钮文字、`aria-haspopup`、菜单项和勾、选择后的请求、关掉菜单不请求、暂停时选当前模式；`session-menu.test.mjs` 增加菜单项 `checked` 的校验。
- 手机：`auto-reply-button.test.mjs` 新增 1 项：iOS 操作表、Cancel、选择后的请求、Android 对话框的三项和暂停时的 Resume。


### 按需下载的文件（本机，2026-12-03；候选未发布）

- 共享 client：`packages/client/tests/external-chat.test.mjs` 新增 5 项（坏项不影响消息、大小/状态/附件去重的纯函数、隐藏请求及 receipt 的失败和取消、错误 Thread/普通 Session/side chat/不可下载状态不发请求、合并回显仍保留文件原行）；`changed-refs.test.mjs` 新增 1 项（只改变 `files` 时原行更新、不变文件保留对象、附上附件后同次镜像发布、重连和冷页读取）。
- 桌面：`apps/desktop/tests/external-files-ui.test.mjs`，2 项（生产 service + SDK；Chromium 中的生产 `DesktopShellView`）。覆盖每种状态、类型/名称/大小、原附件位置、一次点击只发一次隐藏请求、receipt 成功仍等待服务器、失败恢复 Retry、多个文件互不影响、断线禁用、附件只显示一次并能调用原预览入口、普通/side/旧消息不变。连同 `external-auto-reply-ui.test.mjs`、`external-chat-ui.test.mjs` 定向运行 6/6 通过。
- 手机：`apps/mobile/tests/external-files.test.mjs`，5 项（生产组件，替换原生边界）；`router-lifecycle.test.mjs` 新增 1 项（生产 `App.tsx` 用对应页的 client、失败文案、断线禁用、桥接主 Session 门控、原附件 viewer、不进入普通 outbox）。覆盖状态、立即等待、同步双击只发一次、无变化重读不恢复按钮、receipt 失败、迟到失败不覆盖 attached、多个文件独立和附件去重。
- 全量：`npm run client:check` 189/189；`npm --prefix apps/mobile run check` 通过，手机 `npm test` 313 项中 312 通过、1 跳过、0 失败。桌面 `npm run desktop:typecheck`、`npm run desktop:build` 通过；`HERMES_TEST_CHROME=/usr/bin/google-chrome node --test --test-concurrency=2 apps/desktop/tests/*.test.mjs` 349 项中 329 通过、12 跳过、8 失败。同一环境在未改动的 `8704945` 归档副本上逐项重跑，8 项同样失败（既有 Chromium 结果截断/ENOBUFS、页面焦点和布局项），没有新增失败。`git diff --check` 通过；仓库没有单独的 lint 命令。
- 没有做：与并行开发的插件及真实 tg-userbot/Gateway 联调，Jamie 的 Mac 和 iPhone 上的呈现、原生打开/保存验收。没有发布、安装包构建、OTA、推送、服务变更或 Mac mini 操作。

### 助手模式（本机，2026-12-05；已发布，见发布记录）

- 共享 client：`external-chat.test.mjs` 新增 4 项（`actions` 的容错解析、各状态的显示、`runExternalAction` 的请求和拒绝、`suggestion` 的解析和文字）；回复模式的文字改为 Assist。`npm run client:check` 194/194。
- 桌面：`external-actions-ui.test.mjs` 2 项（生产 service + SDK；Chromium 中的生产 `DesktopShellView`）：side chat 中卡片的两个按钮、双击和另一个按钮不再发请求、receipt 成功仍等待、running/done/failed/hidden、拒绝原因、断线禁用、主 Session 的入口文字和位置、点击打开 side chat、side chat 标记、两条时的文字、没有建议时不显示。`external-auto-reply-ui.test.mjs` 的文字改为 Assist。
- 手机：`external-actions.test.mjs` 3 项（生产组件）；`auto-reply-button.test.mjs` 文字改为 Assist；`router-lifecycle.test.mjs` 增加新组件的替身。`npm run check` 通过；`npm test` 316 项，315 通过，1 跳过。
- 服务器一侧：tg-userbot `tests/e2e/gateway_probe.py` 在真实 Gateway（候选插件）上用配对设备的 token 按卡片的按钮：未声明的命令、主 Session 中的命令、被替换的建议都得到 403；Send 发出建议，按钮变成 `已发送 #…`；Dismiss；不留行，不运行模型。

## 发布记录

### 2026-11-30（Jamie「合并发布」）

- **提交：** `c2e30cb`（共享 client）、`1b57ab7`（桌面）、`096b70b`（手机）、`2fe8623` 和 `ebcd488`（桌面测试）、`8c6213a`（依赖修复）。`main` 在 `34486bd`，tag `v0.1.151`。
- **服务器：** 没有改动。绑定由插件 v0.2.71 提供，发布前已经生效。
- **手机（Expo Go）：** 运行目录快进到 `285ee21`，`hermes-app-expo.service` 重启（PID 1354010 → 745061）。公开的 iOS 和 Android bundle 中 `Sent as message`、`composer-target`、`paperplane.fill` 各从 0 变为 1。Gateway PID 没有变（616657）。
- **TestFlight：** 没有新的构建，构建号不变。iOS update `8b26520e-8ead-499a-ad70-7cc932b98bd9`，runtime `b32a4b59…`（不变），提交 `285ee21`，bundle 13933968 字节。manifest 返回 200 和这个 id，带 `expo-signature`；bundle 返回 200，SHA-256 与记录一致，其中有上面三个标记。已安装的 App 在下一次冷启动时下载。写这条记录时，服务日志中还没有设备的请求。
- **桌面：** `v0.1.151`，Mac mini 用 `scripts/macmini-desktop-release.sh` 构建并发布（`Hermes-0.1.151-macOS-arm64.dmg` + `.sha256`，非草稿）。Mac mini 上的检查：344 项，276 通过，0 失败，68 跳过；`npm audit` 0。签名：`Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `30d55347-8c84-4362-8f52-66157705be1c`，`"status":"Accepted"`；`The staple and validate action worked!`；DMG 和挂载后的 App 都是 `accepted`、`source=Notarized Developer ID`。日志中的 12 行 `App code SHA-256` 与本机在该 tag 上构建的 `dist/` 全部一致。从 Release 下载的 DMG 通过 `sha256sum -c`，并与 Mac mini 构建的文件相同。桌面更新地址对 0.1.149 返回 0.1.151。
- **v0.1.150 没有 Release：** tag `v0.1.150`（`285ee21`）已推送，构建停在 `npm audit`：`GHSA-qxr8-q827-836c`（glob 13.0.5–14.0.5，2026-12-01T01:39Z 公布）。它经 `@electron/packager` → `@electron/asar` 引入，只在打包时使用。`8c6213a` 把 override 改为 glob 14.0.6、minimatch 11.0.5，随后发布 v0.1.151。手机部分已在 `285ee21` 发布；之后的三个提交不改 `apps/mobile`、`packages/client`、`assets`。
- **v0.1.151 构建了三次：** 第一次签名失败（`A timestamp was expected but was not found`，连不上 Apple 时间戳服务）；第二次公证失败（`HTTPClientError.connectTimeout`）；第三次通过。代码没有改动，tag 没有移动。
- **本机测试：** 发布前完整运行，候选 344 项，335 通过，9 失败；基线 `88bd2d8` 343 项，333 通过，10 失败。候选没有基线之外的失败。失败的是本机 Chromium/Electron 环境项。`native-electron`（`native view tracks drag`）在本机不稳定：候选单独运行 8 次失败 3 次，基线 `88bd2d8` 单独运行 8 次失败 2 次，移走 glob 和 minimatch 后 4 次失败 2 次。
- **回滚：** 桌面装回 v0.1.149。手机：`git revert` `096b70b`、`1b57ab7`、`c2e30cb` 后重启 Expo；iOS 用 `publish.mjs rollback --runtime b32a4b59c09764da6bb60618bb3513d46fe43d86 --to 1a7e80e0-c312-4c08-98db-bf315bda7d49`（上一个 update）。
- **没有做：** Jamie 的 Mac 和 iPhone 上的实际效果；真实账号上的 Reply 和合并。

### 2026-11-30 自动回复开关（Jamie「合并发布」）

- **插件：** hermes-app-plugin `v0.2.72`（`b85d1f6`）。`current` 指向 `releases/0.2.72`，涉及 emma、hermes-app-dev、jamie、nan、space、wangyu。Gateway 重启后生效；重启前运行的仍是 0.2.71，客户端不显示按钮。
- **tg-userbot：** `master` `ef01be0`，两个 daemon（`jamie--jacob`、`space--nan`）在 23:34 PST 重启。App 有 capability `thread_external_auto_reply` 后，daemon 在 10 分钟内把状态写入每个 Thread 的绑定。
- **提交：** `b053f6f`（共享 client）、`218d25b`（桌面）、`d913b59`（手机）、`48a499b`（文档）、`f3d6248`（依赖修复）。`main` 在 `80368b3`，tag `v0.1.152`。
- **依赖修复：** `npm audit` 报告 cross-spawn 7.0.0–7.0.6 的 GHSA-ghv9-86vm-4v8m（Windows 上的命令注入，只在打包工具链里）。锁文件升到 7.1.2，`npm audit` 为 0。`apps/mobile` 的锁文件仍是 7.0.6，没有改。
- **桌面：** v0.1.152 在 Mac mini 构建，只发 DMG。第一次运行在 codesign 失败（`A timestamp was expected but was not found`，Apple 时间戳服务没有响应），第二次通过，代码没有变。
  - Mac mini：345 项测试，276 通过，0 失败，69 跳过；`npm audit` 0。
  - 签名：`Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `b094d329-42e3-45e3-bc40-ce3ecb55a850` `"status":"Accepted"`；`The staple and validate action worked!`；`source=Notarized Developer ID`。
  - `App code SHA-256` 的 12 个 dist 文件与本机在 tag 上的构建全部相同；DMG 的 `.sha256` 校验通过。
- **Expo：** 运行目录在 `80368b3`，`hermes-app-expo.service` PID 745061 → 993255。公开的 iOS 和 Android bundle 中 `Auto-reply paused` 0 → 1、`auto-reply-button` 0 → 1、`switchAutoReply` 0 → 4。
- **iOS：** 签名更新 `b50b90ff-7391-4773-a608-83365bb47efc`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`。没有新的 TestFlight build；已安装的 App 在下次冷启动时下载这个更新。
- **真实 Gateway 上的检查：** tg-userbot `tests/e2e/gateway_probe.py` 带 `HERMES_APP_SDK`，用这次发布的共享 client（`HermesClient.switchAutoReply`）和配对设备的 token，对真实 Gateway（插件 0.2.72）和真实 `Bridge` 切换：开 → 关 → 开，状态经 Thread 行返回；不存在的 Thread 被拒绝。
- **回滚：** 桌面装回 v0.1.151；iOS `publish.mjs rollback --runtime b32a4b59… --to 8b26520e-8ead-499a-ad70-7cc932b98bd9`；插件把 `current` 指回 `releases/0.2.71` 并重启 Gateway（0.2.71 的代码能读写迁移后的库，不需要恢复数据）；tg-userbot `git checkout -B master 4eeb244` 并重启两个 daemon。
- **没有做：** Jamie 的 Mac 和 iPhone 上的实际外观；真实账号上的切换（等 Gateway 重启）。

### 2026-12-01 列表中的自动回复状态（Jamie「合并发布」）

- **提交：** `20af668`。`main` 在 `dabcb2c`，tag `v0.1.153`。只有客户端；插件（0.2.72）和 tg-userbot 不变，没有重启 Gateway。
- **桌面：** v0.1.153 在 Mac mini 构建，只发 DMG。第一次运行又在 codesign 失败（`A timestamp was expected but was not found`），第二次通过，代码没有变。v0.1.151、v0.1.152 和这次的第一次运行都是同一个失败。
  - Mac mini：346 项测试，276 通过，0 失败，70 跳过；`npm audit` 0。
  - 签名：`Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `bcfc8046-4d3d-4859-a171-e9b73b109df4` `"status":"Accepted"`；`The staple and validate action worked!`；`source=Notarized Developer ID`。
  - `App code SHA-256` 的 12 个 dist 文件与本机在 tag 上的构建全部相同；DMG 的 `.sha256` 校验通过。
- **Expo：** 运行目录在 `dabcb2c`，`hermes-app-expo.service` PID 993255 → 1079785。公开的 iOS 和 Android bundle 中 `external-mark-auto-` 0 → 1、`externalAuto` 0 → 3。
- **iOS：** 签名更新 `4a968695-ca4f-4ad5-8373-befcf6aa4634`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`。没有新的 TestFlight build。上一个更新 `b50b90ff` 已被 iPhone 取到（更新服务日志：00:46 PST 返回 200，00:47 PST 以 `current=b50b90ff` 报到）。
- **v0.1.152 发布后的检查（2026-12-01 00:02 PST）：** Gateway 在 2026-11-30 23:59:27 PST 重启后运行插件 0.2.72；9 个桥接 Thread 的 `external.auto_reply` 与 daemon 的设置一致；在 jacob 的 `James` 上用隐藏命令切换关 → 开，各 0.07 秒，聊天中没有新行，scope 和模型不变。这次切换用管理 token；配对设备的路径只在测试 Gateway 上验证过。
- **回滚：** 桌面装回 v0.1.152；iOS `publish.mjs rollback --runtime b32a4b59… --to b50b90ff-7391-4773-a608-83365bb47efc`。
- **没有做：** Jamie 的 Mac 和 iPhone 上的实际外观。

### 2026-12-03 回复模式（Jamie「合并发布」）

- **插件：** hermes-app-plugin `v0.2.74`（`7e68ad0`，功能 `1b5f2c6`）。`current` 指向 `releases/0.2.74`，涉及 emma、hermes-app-dev、jamie、nan、space、wangyu。`diff -rq` 与 `git archive v0.2.74` 只差 `README.txt`。Gateway 重启后生效（新 capability `thread_external_reply_modes`）。
- **tg-userbot：** `master` `6937011`（tg_bridge 插件 0.4.0，`/tg-reply off|decide|mentions|all`）。两个 daemon 在 05:30:47 PST 重启，迁移 `reply_decide` 已执行：
  - jacob：`core team`、`James` 原来已是 auto/decide，只清除了过期的暂停。
  - nan：`ACE & Frank`（-5240852981）manual → decide；`joyful`（-5580409318）、`quickrender`（-5399932339）、单聊 `Frank`（9021069606）新增 auto/decide；其余 3 个已是 auto/decide。
  - 绑定按 level 2（无模式）重新发送。Gateway 重启后，daemon 的 `maintain` 读到新 capability，再按 level 3 发送带模式的绑定。
  - 迁移前的库备份：`~/.hermes/profiles/hermes-app-dev/workspace/tg-userbot-backup-20261203-053034/`。
- **提交：** `3d9f2d7`（客户端与文档）、`d422fb5`（依赖修复）、`1ba3fbd`（版本）。`main` 和 tag `v0.1.154` 在 `1ba3fbd`。
- **依赖修复：** `npm audit` 报告 ws 7.0.0–7.5.13 / 8.0.0–8.22.2 的 GHSA-37g9-w4hg-h9qr（自动 pong 导致内存耗尽）和 minimatch 7.4.0–11.0.7 的三个公告。升级：ws 7.5.14（根 dev）、8.23.1（桌面）；minimatch override 11.0.10；`@electron/asar` 4.3.4（现在原生要求 glob ^14、minimatch ^11）。`npm audit` 0。`apps/mobile` 的锁文件没有改。
- **测试：** client 183/183；手机 tsc、`npm test`、iOS 和 Android export 通过；桌面 347 项中 9 项失败，8 项在 `origin/main` 的干净 worktree 上同样失败（本机 Chromium 环境），另 1 项（`native-electron`、`browser-window-native`）单独重跑通过。tg-userbot 132 通过；真实 Gateway E2E（候选插件 + 本次 SDK）2/2。插件 P1 12 失败 / 451 通过，与 `main` 相同。
- **桌面：** v0.1.154 在 Mac mini 一次构建通过。
  - Mac mini：347 项测试，276 通过，0 失败，71 跳过；`npm audit` 0。
  - 签名：`Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `315207fc-7fcb-4940-b586-d8b21ed36b33` `"status":"Accepted"`；`The staple and validate action worked!`；`source=Notarized Developer ID`。
  - `App code SHA-256` 的 12 个 dist 文件与本机在 tag 上的构建全部相同；DMG 的 `.sha256` 校验通过。应用内更新源发布了 `Hermes-0.1.154-macOS-arm64.zip`（sha256 `b9dc4dd4…`），删除了 0.1.152 的 zip；Release 只保留 v0.1.154 和 v0.1.153。
- **Expo：** 运行目录在 `1ba3fbd`，`hermes-app-expo.service` PID 1079785 → 3489304。公开 bundle 中 `choose how the agent replies` 在 iOS 和 Android 都是 0 → 1；`showActionSheetWithOptions` iOS 8 → 9，Android 6 → 6（iOS 专用分支）。
- **iOS：** 签名更新 `eae3ac2f-bedb-45fe-b561-47c1dc1177e3`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`。没有新的 TestFlight build；已安装的 App 在下次冷启动时下载这个更新。
- **回滚：**
  - 桌面装回 v0.1.153。
  - iOS：`publish.mjs rollback --runtime b32a4b59… --to 4a968695-ca4f-4ad5-8373-befcf6aa4634`。
  - 插件：`current` 指回 `releases/0.2.73` 并重启 Gateway；然后在两个 tg-userbot 库中设 `bridge_threads.bound=0` 并重启两个 daemon。原因：v0.2.73 原样返回已存的 `auto_reply`，带模式的绑定会留下，而 v0.2.73 拒绝 v0.1.154 客户端发出的模式命令；daemon 重新发送不带模式的绑定。
  - tg-userbot：`git checkout -B master e25f540`，用上面的备份恢复两个库，重启两个 daemon 和 Gateway（tg_bridge 插件链接到仓库源码）。
- **没有做：** Gateway 重启（Jamie 执行）；重启后的 level 3 绑定和真实账号上的模式切换；Jamie 的 Mac 和 iPhone 上的实际外观。

### 2026-12-03 按需下载的文件（Jamie「合并发布」）

- **插件：** hermes-app-plugin `v0.2.75`（`8c225ba`，功能 `197a7db`）。`current` 指向 `releases/0.2.75`，涉及 emma、hermes-app-dev、jamie、nan、space、wangyu。新 capability `external_message_files`，Gateway 重启后生效。
- **tg-userbot：** `master` `53bfd02`（tg_bridge 插件 0.5.0，`/tg-file`），两个 daemon 在 20:34 PST 重启。daemon 每次注入前读 capability，Gateway 重启后不用再重启 daemon。
- **提交：** `3d31ced`（客户端与文档）、`9b7b6d3`（依赖修复）、`78bdff9`（版本）。`main` 和 tag `v0.1.156` 在 `78bdff9`。tag `v0.1.155`（`4b038c4`）没有发布：Mac mini 上的 `npm audit` 报告 dompurify ≤3.4.18 的 GHSA-qm7q-q8h9-jg8q 和 GHSA-hrxw-jjj6-2g2j，发布脚本停止。修复：override 3.4.17 → 3.5.1（mermaid 要求 `^3.3.3`），`npm audit` 0。
- **测试：** client 189/189；桌面 typecheck、build 通过；本机 Chromium 349 项 8 失败，与修改前的 `main` 相同；手机 `npm run check`、`npm test` 313 项 0 失败；tg-userbot 真实 Gateway E2E（插件 0.2.75）2/2，包括配对设备隐藏提交 `/tg-file 20`、文件补到原消息、再次点击 403。
- **桌面：** v0.1.156 在 Mac mini 构建：349 项，277 通过，0 失败，72 跳过。签名 `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `9cab3f20-4571-4bef-bcd2-82087a0c1df7` `"status":"Accepted"`；`The staple and validate action worked!`；`source=Notarized Developer ID`。更新源对 0.1.154 返回 0.1.156（sha256 `dd7671c9…`）；Release 保留 v0.1.156 和 v0.1.154，删除了 v0.1.153。
- **Expo：** 运行目录在 `4b038c4` 时重启 `hermes-app-expo.service`（PID 3489304 → 34996）；之后只有桌面依赖和文档改动。
- **iOS：** 签名更新 `4e257671-b9b0-415c-a4ee-496650501195`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`，提交 `4b038c4`。公开 bundle（200，13,962,620 字节）包含 `Too large for the App`、`Downloading`、`fetchExternalFile`。没有新的 TestFlight build。
- **回滚：**
  - 桌面：发布更高版本（客户端不降级）。
  - iOS：`publish.mjs rollback --platform ios --runtime b32a4b59… --to eae3ac2f-bedb-45fe-b561-47c1dc1177e3`。
  - 插件：`current` 指回 `releases/0.2.74` 并重启 Gateway。已下载的文件留在 `attachments`；卡片不再显示，tg-userbot 改为每个下载的文件新加一行。
  - tg-userbot：`git checkout -B master 6937011`，重启两个 daemon 和 Gateway。
- **没有做：** Gateway 重启（Jamie 执行）；重启后真实账号上的卡片和下载；Jamie 的 Mac 和 iPhone 上的实际外观。

### 2026-12-04 从 App 发出的回显全部不显示（Jamie「合并发布」）

- **规则：** Jamie「从 hermes-app 发送的可以和文本一样不回显。不是从 hermes app 发送的完整回显，包括文本」。一次发送有几条 Telegram 消息时，tg-userbot 的回复列出全部编号；客户端隐藏这些编号的全部回显，带附件或文件的回显也隐藏。
- **tg-userbot：** `master` `84aeb3c`（tg_bridge 插件 0.7.1），Gateway 重启后生效；daemon 不变，不需要重启。
- **提交：** `2919316`（客户端与文档，PR #11）、`9b9ddf6`（版本）。`main` 和 tag `v0.1.157` 在 `9b9ddf6`；回滚分支 `rollback/sent-ids-before-5063c1b`。
- **测试：** client 190/190（修改前 189/189）；手机 external-chat、router-lifecycle、session-entry-composer 与 `main` 相同全部通过；client `tsc` 通过；tg-userbot 183 项、真实 Gateway E2E 2/2。
- **桌面：** v0.1.157 在 Mac mini 构建：349 项，277 通过，0 失败，72 跳过；`npm audit` 0。签名 `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `5941d9ca-d193-4931-9e68-6ea0f1e25bc4` `"status":"Accepted"`；`The staple and validate action worked!`；`source=Notarized Developer ID`。9 个 App code SHA-256 与本机 `9b9ddf6` 构建一致；下载的 DMG `sha256sum -c` OK。更新 zip sha256 `42bbc7a9…`；删除了 v0.1.154 的 zip。
- **Expo：** 合并前停止，`9b9ddf6` 时启动（PID 34996 → 1061172）。
- **iOS：** 签名更新 `be9d9298-eeee-4b29-835a-92c2d2326261`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`，提交 `9b9ddf6`，bundle 13,963,306 字节。没有新的 TestFlight build。
- **回滚：**
  - 桌面：发布更高版本（客户端不降级）。
  - iOS：`publish.mjs rollback --platform ios --runtime b32a4b59… --to 4e257671-b9b0-415c-a4ee-496650501195`。
  - tg-userbot：`git revert 84aeb3c` 并重启 Gateway；旧回复只有最后一个编号，新客户端照常解析。
- **没有做：** Gateway 重启（Jamie 执行）；Jamie 的 Mac 和 iPhone 上的实际外观。

### 2026-12-05 助手模式（Jamie「全部发布」）

- **规则：** tg-userbot 设计 §10.12：agent 不再自己发到 Telegram，只登记建议；side session 中的卡片有 Send to Telegram 和 Dismiss 两个按钮；主 Session 的 Assist 按钮旁显示 Suggested reply 入口。
- **插件：** hermes-app-plugin v0.2.76（`c66d998`，功能 `c155c9e`），`current` → `releases/0.2.76`；Gateway 重启后生效。
- **tg-userbot：** `master` `e850b47`（tg_bridge 0.8.0）；两个 daemon 已重启，tg_bridge 0.8.0 在 Gateway 重启后生效。
- **提交：** `12c0004`（客户端）、`bfa078d`（v0.1.158）、`c4305a7`（修复）、`522a433`（v0.1.159）。`main` 和 tag `v0.1.159` 在 `522a433`。
- **跳过的版本：** v0.1.158 在 Mac mini 的 `desktop:check` 停在类型检查（`external-message-actions.tsx` 中无参数的 `useRef<string>()`，React 19 类型要求初始值），没有 Release。tag 保留，修复作为 v0.1.159 发布。
- **桌面：** v0.1.159 在 Mac mini 构建：351 项，278 通过，0 失败；`npm audit` 0。签名 `Authority=Developer ID Application: Nan Zhang (4R5932XFRV)`；公证 `32df0971-011c-4eb7-9160-75b685f25ca4` `"status":"Accepted"`；`source=Notarized Developer ID`。12 个 App code SHA-256 与本机 `522a433` 构建一致；下载的 DMG `sha256sum -c` OK。更新 zip sha256 `4adda516…`；删除了 v0.1.156 的 zip。
- **Expo：** `bfa078d` 时重启（PID 1476137）；v0.1.159 只改桌面，手机代码与 `bfa078d` 相同。
- **iOS：** 签名更新 `0cc951f4-72ba-4f4a-902e-df9a2dba542e`，runtime `b32a4b59c09764da6bb60618bb3513d46fe43d86`，提交 `bfa078d`。没有新的 TestFlight build。
- **回滚：**
  - 插件：`ln -sfn releases/0.2.75 current` 并重启 Gateway。
  - 桌面：发布更高版本（客户端不降级）。
  - iOS：`publish.mjs rollback --platform ios --runtime b32a4b59… --to be9d9298-eeee-4b29-835a-92c2d2326261`。
  - tg-userbot：`git revert e850b47 2d1208f eead391`，重启两个 daemon 和 Gateway。
- **没有做：** Gateway 重启（Jamie 执行）；真实来信产生的卡片；Jamie 的 Mac 和 iPhone 上的按钮实测。

## Fix: suggested reply did not open its side chat on desktop (2026-12-10)

Report (Jamie): the tg-userbot suggested-reply entry did nothing.
Cause: desktop UI IDs of a connection other than the first are `<account>:<thread>`. The snapshot qualified `sideOf` but passed `external.auto_reply.suggestion.thread_id` raw, so `openSideChat` found no side chat; the Suggested reply badge on the anchor message was missing for the same reason. Server data was correct (checked on the `space` profile). The phone pairs the connection with the raw ID and was not affected.
Fix (`46a27af`): `connections.ts` qualifies the suggestion Thread ID. Test: `apps/desktop/tests/connections.test.mjs` fails before and passes after. Released in desktop v0.1.163 (see [file-preview.md](file-preview.md)).

### 2026-12-15 消息时间（Jamie「合并发布」）

- 内容：Agent 说明、最终回复和直接回复显示 `HH:mm`；桥接 Session 的每条 Telegram 消息显示自己的时间（第 11 节）。
- `main`：changx/hermes-app#13（合并 `14306d5`），发布提交和 tag `v0.1.165` 在 `1e720cc`。锁文件不变。
- 插件 0.2.78（`external_message_times`）已安装为 `current`，下次 Gateway 重启后生效；tg-userbot `dd9108c` 两个 daemon 已重启。重启前写入的行只有整行时间。
- Expo Go：只重启 `hermes-app-expo.service`（PID 1036172 → 4081036）。公网 iOS、Android manifest 返回 200，SDK 58.0.0；两个 launch asset 返回 200，含 `external-line-time` 和 `agent-message-time`。
- iOS（TestFlight 安装）：签名更新 `8e8d4c5d-5f06-466f-8bc1-bc8cd7b841a7`，runtime `b32a4b59…`，提交 `1e720cc`，bundle 13,993,773 字节；公网 manifest 返回这个 id 和 `expo-signature`，bundle 含上述两个标记。已安装的 App 下次冷启动时下载。
- 桌面 v0.1.165：Mac mini 构建，测试 367（290 通过，0 失败，77 跳过），audit 0；notarytool `Accepted`，staple 通过，`valid on disk`，`Developer ID Application: Nan Zhang (4R5932XFRV)`，`source=Notarized Developer ID`。第一次运行在最后的 scp 中断（SSH 断开）；重新复制更新 zip，`sha256sum -c` 通过后用 `--publish-built` 发布。Release 有 DMG（147,130,766 字节）和 `.sha256`，下载后校验通过；更新 feed：`0.1.164` → 200（0.1.165，zip sha256 `1cca4564…`，134,304,396 字节），`0.1.165` → 204。签名 App 的 12 个代码 SHA-256 与本机 tag 构建一致。
- 回滚：客户端 `git revert -m 1 14306d5` 后只重启 Expo；iOS `publish.mjs rollback --platform ios --runtime b32a4b59c09764da6bb60618bb3513d46fe43d86 --to a1f65e3e-f2a6-4570-80f5-6b7bd73ece1d`；桌面发布更高版本（客户端不降级）。
- 待验收：Gateway 重启后的真实对端消息；iPhone 与 Mac 上的显示效果。
