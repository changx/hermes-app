# 桥接 Session：把一个外部聊天当作 Session 使用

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

### 3. 回复一条消息

聊天消息行（`#40 ← James: …` 或 `#41 → Jacob: …`）的 toolbar 第一个按钮是 **Reply**。

1. 点 Reply。
2. 输入框开头出现 `#40 `，光标在末尾。已有的草稿保留；草稿已有回复前缀时，换成新的编号。
3. 用户输入文字并发送。Reply 本身不发送任何内容。

一行中有几条消息时（几条消息一起到达），Reply 先让用户选一条：桌面是原生菜单，iOS 是 Action Sheet，Android 是对话框（最新的两条）。

`⚙ …` 记录行和普通文字行没有 Reply。

### 4. 发出的消息只显示一行

以前发一条消息显示三行：输入、`✓ 已发送 #39`、回显的 `#39 → Jacob: …`。现在只显示输入这一行，时间旁边有 `#39`。

- 发送失败的回复（`✗ …`）照常显示。
- 从别处发出的消息（手机上的 Telegram、agent 在 side session 中发的）没有输入行，仍显示为 `#41 → Jacob: …`。
- 同一行里其他人的消息保留，只去掉自己那条回显。
- 没有显示的行仍在服务器的历史和 agent 的上下文中。未读结果、搜索结果和 side chat 标记指向这些行时，客户端用对应的输入行代替。

### 5. 同时改动

桥接的主 Session 中，toolbar 不再有 **Retry**。主 Session 不运行 agent，没有可以重试的回复。

## 不变的部分

- 附件按钮照常显示。tg-userbot 还不能从主 Session 发附件，这时它回复一行错误，文本不发出。
- 命令（`/tg-reply`、`/compress`、`/model`）照常。
- 非桥接的 Session 完全不变，即使其中有相同格式的文字。
- Branch 和 Side chat 按钮不变。

## 实现

### 数据

- 服务器在 Thread 行上给出 `external: {source, account, chat_id, chat_kind}`（插件 `docs/thread-external.md`）。`GET /v1/threads/{id}` 和 catalogue 行都有。
- 共享 client 保留这个字段（`Thread`、`ThreadSummary`、目录行）。格式不对的值被丢弃，不让 Thread 行失效。服务器去掉绑定后，本地的行也去掉。
- 客户端不看 capability，只看字段是否存在。旧服务器没有这个字段，客户端行为不变。

### 与 tg-userbot 的文字约定

客户端解析 tg-userbot 写入的文字，只在桥接的主 Session 中解析。下面的格式改动时，两边要一起改（tg-userbot `docs/design.md` 3.2、5、10.5）：

| 内容 | 格式 |
|---|---|
| 聊天消息 | `#<id> ← <发送者>[ ↩#<id>]: <文字>`，`→` 是本账号发出；多行消息的后续行没有行首 |
| 编辑、删除 | `#<id> ✎ <发送者>: <文字>`、`#<id> 🗑 deleted` |
| 发送成功的回复 | 一行，以 `✓` 开头，以 `#<id>` 结尾 |
| 回复一条消息 | 输入以 `#<id> ` 开头 |

### 代码

- `packages/client/src/externalChat.ts`（纯函数，桌面和手机共用）：
  - `parseThreadExternal`、`externalTarget`：绑定和输入框文字。
  - `externalLines`、`replyTargets`、`replyDraft`：聊天消息行和回复前缀。
  - `mergeSentRows`：合并规则。一条成功回复属于它上方最早的、还没有回复的输入，中间只能有输入和命令回复。还没有被服务器接受的输入不参与。返回 `alias`（没显示的行 → 代替它的行）和 `merged`。
- 桌面：`shell.tsx`（时间线用合并后的行，`shownRef` 处理未读和定位；输入框目标；`#39` 标记）、`message-toolbar.tsx`（`ReplyButton`）、`reply-request.ts`（同一页面内 toolbar 到输入框）、`navigation-panel.tsx`（行标记）。`DesktopThread.external` 由 `connection-service.ts` 给出。
- 手机：`App.tsx`（合并、目标、`reply` 动作，桥接时不提供 `retry`）、`ChatTimeline.tsx`（目标行、占位文字、`#39`、`focusComposer`）、`MessageToolbar.tsx`（Reply）、`ExternalMark.tsx`、`composerFill.ts`（`changeComposer`）、`recentRows.ts`（`external`）。

## 测试（本机，2026-11-30）

- 共享 client：`packages/client/tests/external-chat.test.mjs`，11 项。
- 桌面：`apps/desktop/tests/external-chat-ui.test.mjs`（Chromium，生产组件）：输入框目标的文字和位置、合并后的行、Reply（单条、多条菜单、替换前缀、不发送）、未读结果在输入行确认、普通 Session 不变、side chat 不显示目标、侧边栏标记和标题对齐。
- 手机：`tests/external-chat.test.mjs`、`message-toolbar.test.mjs`、`session-entry-composer.test.mjs`、`router-lifecycle.test.mjs` 中的新项。
- 没有做：Jamie 的 Mac 和 iPhone 上的实际效果；真实账号上的 Reply 和合并。
