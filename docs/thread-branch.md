# Thread 分支（Branch）与消息 toolbar

状态（2026-10-07）：

- 已合入并发布：客户端 `main` `c4e59da`（桌面 v0.1.46、Expo 测试入口），插件 `main` `62aaafb`（v0.2.8、v0.2.9），核心 `local/main` `8735238716`。发布记录见 [message-toolbar-release-0.1.46](message-toolbar-release-0.1.46.md)。
- 插件 0.2.9 已在 hermes-app-dev 生效（2026-10-07 18:22 重启；迁移与线上验收通过，见发布记录）。
- 真机验收（iPhone、Android、macOS）尚未进行。
- 修复（插件 v0.2.35，2026-10-14）：核心读取 transcript 时会清理并去掉 user/assistant 文本前后的空白，`/branch` 复制的是处理后的文本。原消息带前后空白（例如末尾空格）时无法对应到副本，之后的锚点都返回 `history_mismatch`。插件现在也用核心的 `SessionDB._loaded_view_content` 比较；其他差异仍拒绝。已安装到共享 `current`，等待 Gateway 重启后生效。
- 修复（插件 v0.2.66，2026-11-14）：压缩过的 Thread 无法 branch，都返回 `history_mismatch`。原因：压缩后 session 开头是两条连续的 user 行（压缩摘要、召回的记忆）；核心序列修复 `_merge_consecutive_users` 用 `"\n\n"` 把连续的纯文本 user 行合并为一行，`/branch` 复制的是合并结果，插件逐行比对在第一行就停止。插件现在把这一段连续 user 行都对应到合并后的副本行（角色 user、时间戳等于第一行、`"\n\n"` 连接，或经核心加载视图后相等）；其他差异仍拒绝。合并的副本行在新 Thread 中只发布一次，每条被合并输入的附件授权都保留。新 Thread 的内容不变：只复制当前 session 中锚点及之前的原文；最后一次压缩之前的原文留在原 Thread，模型只得到摘要。
  - 发布（Jamie「合并发布」）：插件 `main` `a2760d6`（修复 `6d01600`），tag `v0.2.66`；包 `hermes-app-plugin-0.2.66-6f9b912b….tar.gz`；安装到 `~/.hermes/plugin-releases/hermes-app/releases/0.2.66`（与 `git archive v0.2.66` 相同），`current` 从 `releases/0.2.65` 切到 `releases/0.2.66`，emma、hermes-app-dev、jamie、nan、space、wangyu 都已指向它。无数据库结构变化。测试在运行中的核心 `272c0ccea4` 上：P1 371 passed、49 failed；未改的 `main` 是 368 passed，49 个失败相同（测试环境问题，包括 `test_branch_thread_runner` 的 `AF_UNIX path too long`）。用 space 话题 3 次失败的真实副本只读重放：旧代码映射 0 行，新代码全部映射，截断点正常。
  - team01：`releases/0.2.66` 哈希与本机一致，`current` 从 0.2.65 切到 0.2.66；重启前确认没有运行中的 turn（最近一次 turn 09:26:39 UTC 结束），Gateway 重启（PID 1070151 → 1640224，2026-11-14 09:30:45 UTC）。`branching`、`storage`、`adapter` 在 09:30:46 由 `releases/0.2.66` 导入。guojingyu、jamie、sites、wangsheng、zhaozhidan 回环检查：无 token 401，有 token 200，`thread_branch` capability 存在。
  - 回滚：`current` 切回 `releases/0.2.65`，再重启 Gateway。
  - 本机：Gateway 已重启（PID 2831098 → 2898973，2026-11-14 01:28:21 PST），01:28:28 由 `releases/0.2.66` 导入 `branching`、`storage`。待办：在压缩过的 Thread 上实测 branch。
- 修复（插件 v0.2.73，2026-12-01，Jamie 同意「先扩展再 fork」）：压缩过的 Thread 从较早的回复 branch 或开 side chat，返回 `anchor_unavailable`（jamie `th_70a513e4fffb45a084f93e6f`，4 次）。原因：核心就地压缩把原行标为 `active=0, compacted=1`，再把近期消息作为新行复制到摘要之后；App 的 ref 仍指向原行 id，插件只按 row id 在活动行中查找锚点。现在分两种情况：
  - 锚点仍在模型上下文中（摘要之后的近期消息副本）：按核心的 `display_identity`（角色、内容、时间戳、工具字段；核心去重压缩代际用的同一身份）找到活动副本，照常 branch。上下文是摘要加锚点之前的近期消息。
  - 锚点已被摘要覆盖：摘要也包含锚点之后的内容，不能沿用。插件把 clone 换成源 session 中锚点及之前的原文：取 `active=1 OR compacted=1` 的行，每条逻辑消息取第一行，按 id 排序，到锚点为止；锚点之前生成的旧摘要保留（只覆盖更早的内容）。替换用核心方法：`rewind_to_message`（带 `expected_active_ids`）停用 clone 的副本，`append_messages_batch` 按核心 `/branch` 的 `_branch_row` 写入原文。超过上下文上限时，分支的后续 turn 由核心照常压缩。
  - 失败时，除归档新 Thread 外，也归档并结束它自己的 clone session（`end_reason = branch_failed`），不留孤儿 session。
  - 测试：`tests/p1/branch_thread_probe.py` 第 6 步（真实 GatewayRunner、核心 `archive_and_compact`）：从近期消息副本 branch 得到摘要加该轮；从被摘要的回复 branch 只得到该轮原文，后续请求中没有摘要和之后的轮次；强制失败后新 Thread 和 clone session 都已归档、结束。jamie 真实数据只读检查：seq `28678` 解析到活动副本 `498493`；被摘要的回复（行 `498426`）扩展为 324 行原文，最后一行是锚点。
  - 发布（Jamie「可以」）：插件 `main` `8e3a675`，tag `v0.2.73`；安装到 `~/.hermes/plugin-releases/hermes-app/releases/0.2.73`（与 `git archive v0.2.73` 相同，另加 `README.txt`），`current` 从 `releases/0.2.72` 切到 `releases/0.2.73`，emma、hermes-app-dev、jamie、nan、space、wangyu 都已指向它。无数据库结构变化。`adapter.py` sha256 `7e192b4e…`，`branching.py` sha256 `908c427b…`。完整 P1（依次运行，同一环境）：`main` 32 failed / 428 passed，候选 32 failed / 428 passed；各有一项不同（`test_runner.py::test_real_runner_loopback[preflight]`、`test_interaction_runner.py::test_real_interactions_stop_attachment_search_cron`），单独重跑 3 次在两边都通过（preflight 在候选上 1 次失败），属不稳定测试。分支相关测试在运行中的核心 `8ad039618d` 上通过（Python 3.14 运行时）。
  - 生效：下次重启 `hermes-gateway.service` 后。安装时运行中的 Gateway 是 PID 1005383（2026-11-30 23:59:27 PST 启动），仍是 0.2.72。
  - 回滚：`current` 切回 `releases/0.2.72`，再重启 Gateway。
  - 清理（2026-12-10，Jamie）：jamie 中 12-01 失败留下的 4 个 clone session（`20261201_233322_64b8a1`、`20261201_233326_76d827`、`20261201_233331_132341`、`20261201_233334_10c140`）用 `hermes -p jamie sessions delete --yes` 删除；对应 App Thread 早已归档。本机 Gateway 12-06 04:56 PST 重启后运行 0.2.77（含本修复）；之后 jamie 的 4 次 branch／side chat 都是 `ready`。
  - team01（2026-12-10，Jamie「发布到 team01」）：`releases/0.2.73` 46 个文件 sha256 与本机一致；核心同为 `8ad039618d`。重启前 quiet check 为 `QUIET`，5 个 profile 的 startup recovery 探测在 0.2.73 与 0.2.72 上都是 `recover_receipts: ok`。`current` 从 0.2.72 切到 0.2.73，Gateway 重启（PID 3887476 → 3462478，22:21:31 UTC）。guojingyu、jamie、sites、wangsheng、zhaozhidan 回环检查：无 token 401，有 token 200，`thread_branch` 存在。日志中每 5 分钟一次的 `HERMES_APP_TOKEN must contain at least 32 characters` 在重启前已存在，与本发布无关。team01 未升级到 0.2.74–0.2.77（新增 `thread_external_members`、`external_files`、`external_actions` 表，需另做迁移检查）。回滚：`current` 切回 `releases/0.2.72` 并重启。

另见 [side-chat.md](side-chat.md)：附属于源 Thread 的子讨论（草案）。

## 已确认的产品决定（Jamie）

- 从指定回复创建新的 App Thread，不原地 fork：原 Thread 及其 session 不变。
- 锚点只能是已完成一轮的最终 assistant 回复。
- 新 Thread 显示锚点及之前的完整历史；授权新 Thread 读取原 Thread 的附件。
- 原 Thread 显示一条链接到新 Thread 的提示；新 Thread 顶部显示链接回原 Thread 的提示。
- 上下文使用完整原文（核心 transcript 副本），不复用原 Thread 的 LCM 摘要。
- 复制 transcript 由核心 `/branch` 完成；插件负责创建、绑定和展示 App Thread。例外（2026-12-01）：锚点已被压缩摘要覆盖时，插件用核心 `SessionDB` 方法把 clone 换成锚点及之前的原文（先扩展再 fork），因为摘要包含锚点之后的内容。
- 每条最终回复下方有常驻 toolbar（手机与桌面都常驻）：Branch、Copy、References、Export、Retry。
  - References：本轮 Agent 实际打开读取的网页（`web_extract`、浏览器导航），以及回复正文引用的链接。只出现在搜索结果里、没有打开的链接不算。
  - Export：导出这一条消息。话题的“…”菜单（桌面为 Session 工具栏）提供导出整个话题。
  - Retry：核心 `/retry` 只能重试最后一轮，所以只在最新一条最终回复上显示。
- `hermesapp://session/<thread-id>` 链接由插件和 Agent 统一省略 `server`，App 按显示该消息的连接补全。外部入口（系统唤起、剪贴板）仍要求完整格式。

## 架构

1. 核心 `/branch`（不带 `--here`）通过 adapter 的 `create_handoff_thread(parent_chat_id, title)` 打开同级 thread，再克隆 transcript，并把新 thread 的 session key 切到克隆 session（带 `_branched_from`）。原 chat 的 session key 不变。
2. 本地核心提交为插件 adapter 增加显式开关 `BasePlatformAdapter.SUPPORTS_BRANCH_THREADS`（默认 False）。只覆盖 `create_handoff_thread`（例如 relay）不会改变 `/branch` 行为。
3. 插件 `POST /v1/threads/{id}/branch {anchor_ref_seq, request_id}`：
   1. 校验锚点是已完成一轮的最终回复；原 Thread 运行中返回 `busy`。
   2. 通过 adapter 自己的消息处理入口执行 `/branch <标题> (branch)`（与输入命令同一路径、同一 profile 作用域），不产生回执，不写入原 Thread 时间线。
   3. 校验新 Thread 路由到 `_branched_from` 克隆，绑定 session。
   4. 按顺序、角色、时间戳和内容把原 session 行对应到克隆行；锚点之后第一条用户行用核心 `SessionDB.rewind_to_message`（带 `expected_active_ids`）截断。
   5. 为新 Thread 写入顶部提示和复制的 `message_refs`（最终回复标记、输入附件授权），再在原 Thread 末尾写入链接提示。
   6. `request_id` 幂等；任何一步失败都把新 Thread 归档并返回原因码（`busy`、`anchor_not_final`、`anchor_unavailable`、`history_mismatch`、`branch_failed`）。
4. 手动输入 `/branch`：锚点为原 Thread 最新的最终回复，命令回复改为链接提示（不显示核心 session ID）。
5. 分支 session 不继承原 Thread：`history_hooks._compression_parent` 已排除 `_branched_from`。
6. `GET /v1/threads/{id}/messages/{ref_seq}/sources`：读取该轮核心行的工具调用和回复正文，返回去重后的 `read`／`cited` 链接（URL 经过 `tool_timeline` 的凭据过滤）。
7. `GET /v1/threads/{id}/export`：以 Markdown 导出可见对话（工具记录只保留名称，附件只保留文件名）。
8. 存储：新表 `branches`、`branch_inputs`、`attachment_grants`；`system_notices.kind` 增加 `branch`（旧库启动时重建该表，保留全部 ID；已在 hermes-app-dev 数据副本上验证计数与外键）。

## 代码位置

- 核心：`~/.hermes/hermes-agent` `local/main` 提交 `8735238716`。
- 插件：`/opt/projects/jamie/hermes-app-plugin` `main`（v0.2.9）。测试 `tests/p1/test_branch_thread_runner.py`（真实 GatewayRunner + HTTP API + 本地合成模型；需 `HERMES_BRANCH_CORE` 指向带开关的核心）和 `tests/p1/test_branching.py`。
- 客户端：`main`（v0.1.46）。共享 `packages/client`（`branchThread`、`messageSources`、`exportThread`、短链接）；手机 `MessageToolbar.tsx`、`ChatTimeline.tsx`、`SessionOptions.tsx`；桌面 `message-toolbar.tsx`、`shell.tsx` 与主进程 IPC。

## 已知限制

- 原 Thread 运行中不能分支（核心 `/branch` 只在空闲时执行）。
- 锚点必须在原 Thread 当前 session 中；`/new` 之前的历史不属于当前模型上下文，不复制。
- 从被摘要覆盖的回复 branch 时，分支上下文是该回复之前的全部原文，可能接近上下文上限；分支的第一次 turn 可能先由核心压缩。
- 原 Thread 中的命令回复和系统提示不复制（不属于模型上下文）。
- 带附件的用户消息显示核心的附件说明文字（例如 `[The user sent a text document: …]`）；原 Thread 已经如此，分支保持一致。这是现有显示问题，另行处理。
- 手机端导出使用系统分享（文本），不是 .md 文件；桌面端保存为 .md 文件。

## 后续步骤

1. ✅ 原生 `/branch` 打开新 App Thread 并绑定克隆 session。
2. ✅ 新 Thread 显示复制的历史；按锚点截断；附件授权。
3. ✅ 分支链接提示、来源、导出、短链接。
4. ✅ 手机与桌面 toolbar。
5. ✅ 客户端合入 main 并发布 Expo 与桌面 v0.1.46；插件 0.2.9 已安装。
6. ✅ 插件 0.2.9 生效。
7. 真机验收；上游 PR：以开关替代写死列表。
