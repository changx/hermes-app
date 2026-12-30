# 桌面版内置浏览器：Agent 操作能力

状态：方案已确认（2026-10-07），已实现并通过本地验证，macOS 真机验收待完成。本文区分**已确认需求**、**已验证事实**和**待验证项**。

## 1. 目标

在 Hermes 桌面版里，Agent 可以操作用户可见的内置浏览器（右侧浏览器侧栏），完成需要用户登录状态或需要用户在场的网页任务。用户随时可以接管和打断。整个过程不要求用户处理技术问题。

## 2. 已确认需求

1. **不让网站察觉自动化。** 不使用 CDP（不调用 `webContents.debugger.attach`，不开启远程调试端口，不加 automation 启动参数）。只通过 Electron 原生接口和 IPC 操作页面。
2. **明确区分两类浏览器工具。**
   - Gateway 端：现有的 `browser_*`，服务器上的无头浏览器，界面名称“后台浏览器”。
   - App 端：新增的 `desktop_browser_*`，用户桌面版里的浏览器侧栏，界面名称“你的浏览器”。
   - 两者之间不自动回退。改用后台浏览器前，Agent 先征得用户同意。
3. **App 端浏览器权限和普通 Chrome 一致。** 不在权限问题上逐项开口子。唯一的硬边界：网页不能接触 Hermes App 本身。
4. **用户可以接管和打断。** 用户在页面里点击或打字，Agent 立即暂停。
5. **登录状态按 Channel 隔离。** 同一个 Channel 下的 Thread 共享登录，不同 Channel 之间互不可见。
6. **体验流畅。** 提示使用普通用户能理解的语言，不出现 WebSocket、控制器、令牌等技术词。

## 3. 已验证事实

验证环境：Mac mini，macOS 26.5，arm64，Electron 44.4.5（Chromium 152）。原始结果在 Channel workspace 的 `desktop-browser-probe/`。

| 项目 | 结果 |
|---|---|
| `sendInputEvent` 点击和按键 | 窗口在前台、失焦、另一个 App 在前台、被遮住、最小化、view 隐藏、App 隐藏时都能送达。`isTrusted=true`，不抢焦点 |
| `insertText`（含中文） | 以上所有状态下都能送达 |
| 滚轮 | view 隐藏或窗口最小化时，需要关闭后台节流才能送达 |
| `capturePage` | 所有状态下都返回非空图像。开启节流且 view 不可见时，画面不再更新 |
| `before-mouse-event` / `before-input-event` | 注入的鼠标按下、松开和按键事件**也会触发**这两个事件。`insertText` 和滚轮不会触发 |
| Client Hints | Electron 默认不发送 `Sec-CH-UA` 请求头（与改不改 UA 无关）。补发 3 个默认请求头后，UA、请求头和 `navigator.userAgentData` 一致 |
| UA 覆盖 | 只调用 `session.setUserAgent` 不影响已创建的 view，必须同时调用 `webContents.setUserAgent` |

## 4. 架构

```
Agent（Gateway 进程，hermes-app-dev profile）
  └─ desktop_browser_* 工具（hermes_app 插件注册）
       └─ 插件浏览器桥：按 Thread 选择在线的桌面设备
            └─ WebSocket /v1/desktop-browser（设备凭据认证）
                 └─ 桌面版主进程 BrowserControl
                      └─ 浏览器侧栏 pane（Thread 所在的标签页）
                           ├─ 原生输入：sendInputEvent / insertText
                           ├─ 截图：capturePage
                           └─ 页面读取：隔离 world preload ⇄ IPC
```

- 不修改 Hermes 核心。工具通过插件的 `ctx.register_tool` 注册。截图使用核心已有的多模态工具结果格式（`_multimodal`）。
- 不使用核心的 browser control broker。原因：插件平台的会话不会设置 broker 需要的 `browser_control_principal`。
- 不复用 `/v1/live`。原因：它的客户端上行消息上限是 1024 字节，客户端下行上限是 64 KB，截图结果会超出上限。浏览器控制使用一条单独的 WebSocket。
- 工具通过会话上下文 `HERMES_SESSION_PLATFORM`、`HERMES_SESSION_CHAT_ID`（Channel）和 `HERMES_SESSION_THREAD_ID`（Thread）确定目标。

## 5. 工具（App 端）

| 工具 | 作用 |
|---|---|
| `desktop_browser_navigate(url)` | 打开网址 |
| `desktop_browser_snapshot()` | 读取页面结构，返回带元素 ref 的文本 |
| `desktop_browser_click(ref)` | 点击元素 |
| `desktop_browser_type(ref, text, submit?)` | 在输入框里输入文字，可选按回车提交 |
| `desktop_browser_press(key)` | 按一个键，例如 Enter、Escape、Tab |
| `desktop_browser_scroll(direction)` | 上下滚动约一屏 |
| `desktop_browser_back()` | 后退 |
| `desktop_browser_screenshot(question?)` | 截图，图像直接交给模型查看 |
| `desktop_browser_handoff(message)` | 把页面交给用户处理（登录、验证码、文件选择等），等待用户完成 |

规则：
- 工具只在 hermes_app 会话里有效。在其他平台调用时，返回说明，不执行任何操作。
- 核心对 `check_fn` 的结果做进程级缓存，不能按会话控制工具是否出现。所以工具的 schema 保持稳定，在线状态通过工具结果告诉 Agent。
- 付款、发送消息、删除数据这类不可撤销的操作，Agent 先在聊天里征得用户同意。这条规则写在工具描述里。

## 6. 协议：`GET /v1/desktop-browser`（WebSocket）

认证沿用插件中间件（设备凭据或管理员令牌）。所有帧都是 JSON 文本。

客户端 → 服务器：

| 帧 | 字段 |
|---|---|
| `hello` | `protocol: 1`，`device_name`，`actions: [...]` |
| `bindings` | `threads: [{thread_id, channel_id, active, focused_at}]`，即当前打开的会话标签页 |
| `result` | `id`，`ok`，`result` 或 `error: {code, message}` |

服务器 → 客户端：

| 帧 | 字段 |
|---|---|
| `hello` | `protocol: 1` |
| `command` | `id`，`thread_id`，`channel_id`，`action`，`args`，`timeout_ms`，`open_tab` |
| `cancel` | `id` |

- **设备选择**：优先选择已经打开这个 Thread 标签页的设备，其中选最近活跃的一台。同一个 Thread 在连接期间固定使用同一台设备。没有设备打开这个 Thread 时，选择最近活跃的在线设备，并要求它在后台打开这个对话的标签页（`open_tab: true`），不切换用户当前的标签页。
- **幂等**：每个指令有唯一 `id`，桌面端按 `id` 去重。断线时，正在执行的指令返回“结果不确定”，服务器不重发。Agent 重新读取页面核对结果，不盲目重试。
- **打断**：Agent 的运行被停止时，服务器发送 `cancel`。

## 7. 桌面端执行

- **不使用 CDP，也不使用 DOM 合成事件。** 点击、按键用 `sendInputEvent`，输入文字用 `insertText`，截图用 `capturePage`。
- **页面读取**：浏览器专用 preload 运行在隔离 world，不向页面暴露自己的任何对象（唯一的页面改动是下文 §8 的 Chrome 页面对象）。preload 读取 DOM，为可交互元素分配 ref，ref 保存在隔离 world 的 WeakMap 里，不写回 DOM。主进程通过 IPC 请求快照和元素坐标，并检查 IPC 发送方必须是对应的浏览器 pane。
- **点击**：preload 把元素滚动到可见区域，返回元素中心坐标，并检查这个坐标上的元素是不是目标元素或它的子元素。主进程在这个坐标注入鼠标事件。
- **节流**：Agent 正在操作的 pane 关闭后台节流。操作空闲 20 秒后恢复节流。
- **后台尺寸**：浏览器侧栏没有打开时，Agent 操作的 pane 使用不可见的默认尺寸（1024×768），保证页面布局和截图有意义。
- **第一版限制**：只处理主 frame 和同源 iframe。跨域 iframe 里的元素不出现在快照里。

## 8. 权限：和普通 Chrome 一致

- 顶层导航允许 `http`、`https`、`about:blank`，以及附件预览使用的 `hermes-preview`。子资源不再按白名单拦截，只拦截 `file:` 和 `chrome:`（内置 PDF 阅读器需要的资源除外）。
- 带窗口特性的弹出窗口（例如第三方登录）打开为真实的子窗口，使用同一个 session。普通的新标签页链接在同一个浏览器的新 tab 中打开，见 [desktop-browser-tabs.md](desktop-browser-tabs.md)。Agent 在多个 tab 中的行为也见该文档。
- 允许下载，文件保存到系统“下载”文件夹，侧栏显示保存结果。
- 摄像头、麦克风、定位、通知等权限显示询问提示，由用户选择。选择在本次运行期间按网站记住。
- HTTP 认证（服务器返回 401，或代理返回 407）：在显示该页面的窗口上弹出“Sign in”表单（macOS 为 sheet），填写用户名和密码。和 Chrome 一样，不显示服务器给出的 realm 文字；`http:` 页面显示“连接不安全”提示。同一服务器和 realm 的多个请求共用一个表单。Cancel、Esc 或关闭表单时取消认证，页面显示服务器的 401 页面。密码错误时 Chromium 再次询问。接受的凭据由 Chromium 在本次运行期间按 partition 保存，App 不写入磁盘。表单页面（`src/auth/http-auth.*`，主进程 `src/main/http-auth-window.ts`）不加 preload，不用 IPC；主进程填入文字并读取结果。Agent 操作的页面遇到认证时也显示同一表单，由用户填写。
- 不受信任的证书（自签证书，例如路由器等设备管理页面，常常只有 IP 地址、没有域名）：由用户决定，和 Chrome 的“继续前往”一致。主 frame 遇到证书错误时，在显示该页面的窗口上弹出警告（macOS 为 sheet）：“The certificate of <host> is not trusted.”，按钮为 Cancel（默认）和 Open Anyway。Open Anyway 后打开页面，并按 partition 记住“host + 证书指纹”，本次运行期间不再询问；证书变化时再次询问。同一 host 的子资源使用已接受的证书；其他 host 的不受信任证书直接拒绝，不询问。Cancel 不记住选择，页面显示“The site’s certificate is not trusted, so the page did not open. Reload to choose again.”。Agent 操作的页面遇到证书错误时也显示同一警告，由用户选择。实现：`browser-sidebar.ts` 的 `certificate-error`（pane 和弹出窗口），App 自己的页面仍然拒绝所有证书错误。
- 登录状态：`persist:hermes-browser-<账户ID>-<ChannelID>`。不属于任何 Channel 的标签页使用 `persist:hermes-browser-<账户ID>-default`。关闭标签页不清除登录数据。
- 硬边界：浏览器 session 和 App 页面分开；不开 Node，不开 webviewTag；IPC 只接受浏览器 pane 自己的消息；preload 不向页面暴露 App 的对象或接口。
- 发送和页面 JS 一致的 3 个 Client Hints 请求头。UA、Client Hints 和 `navigator.userAgentData` 保持标准 Chromium（品牌不含 "Google Chrome"）。
- Chrome 页面对象（Jamie 2026-12-29 确认，所有网站）：每个 tab 页面、页面打开的新 tab 和登录弹出窗口，在页面脚本运行前都有 Google Chrome 的 `chrome.app`、`chrome.csi` 和 `chrome.loadTimes`。原因：Google 登录检查这三个对象，Electron 没有它们时显示“This browser or app may not be secure”并拒绝登录。实现：`src/preload/chrome-page.ts`，由 `contextBridge.executeInMainWorld` 在页面脚本之前运行；页面主 frame 用 `browser-page` preload，登录弹出窗口用只含这一项的 `browser-popup` preload。这些对象不含数据，不连接 App。iframe 内不添加。
  - 验证（本机 Linux/Xvfb，2026-12-29，测试邮箱为不存在的账户，只到账户查找这一步）：改动前在邮箱步骤后跳到 `/signin/rejected`；同一 IP 上的 Google Chrome 159 正常显示“Couldn’t find this account”；只改 UA、Client Hints 或品牌都仍被拒绝；三个对象只加其中一个仍被拒绝；三个都加上后与 Chrome 相同。未验证：真实账户的密码和两步验证，以及 macOS。

## 9. 接管和打断

侧栏的四个状态：

| 状态 | 用户看到的提示 | Agent 的行为 |
|---|---|---|
| 空闲 | 无 | — |
| Hermes 操作中 | 浮动条：“Hermes 正在使用此页面” · 停止 | 正常执行 |
| 你已接管 | “你已接管，Hermes 已暂停” · 让 Hermes 继续 | 下一个指令等待用户点击“让 Hermes 继续”，最多等 5 分钟。超时后返回说明，由 Agent 在聊天里询问 |
| 等你处理 | Agent 给出的说明，例如“请在此登录” · 好了 | `desktop_browser_handoff` 等待用户点击“好了”，最多等 10 分钟 |

- **触发接管**：用户在页面里按下鼠标或按键。移动鼠标和滚动只算查看，不触发接管。
- **区分用户输入和 Agent 输入**：注入的事件也会触发 `before-*-event`（已验证），所以主进程记录自己注入的每个鼠标按下和按键事件。收到的事件如果不在这份记录里，就是用户的输入。
- **停止按钮**：侧栏上的“停止”立即取消当前指令，状态变为“你已接管”。聊天里的停止会停止整个任务，服务器发送 `cancel`。
- 恢复后，Agent 先重新读取页面，再继续操作。

## 10. 用户提示（示例）

- “请在电脑上打开 Hermes，我才能使用你的浏览器。”
- “你的电脑暂时连不上，请确认 Hermes 正在运行。”
- “你已接管，Hermes 已暂停。”
- “这个频道里还没有登录过这个网站。请在侧栏中登录一次，之后这个频道里的对话都可以使用。”

## 11. 待验证项

1. 跨域 iframe 里的 preload 和点击坐标换算（第一版不支持）。
2. 原生对话框（alert、confirm）和文件选择。第一版交给用户处理，使用“等你处理”状态。
3. 插件工具对同一 profile 的 CLI、cron 也可见。能否通过平台 toolset 配置只对 hermes_app 开放，待确认。
4. UA 和 Client Hints 之外的指纹（`window.chrome`、插件列表等）。

## 12. 验收

1. 打包的 macOS 桌面版安装后，在真机上由 Agent 完成一次真实网页任务：打开网址、读取页面、点击、输入、截图。
2. 用户在操作中点击页面，Agent 暂停；点击“让 Hermes 继续”后恢复。
3. 断开网络再恢复，未完成的指令返回“结果不确定”，不重复执行。
4. 同一个 Channel 的两个 Thread 共享登录；另一个 Channel 看不到这个登录。
5. 桌面版没有运行时，工具返回用户能看懂的提示，不改用后台浏览器。

## 13. 实现（分支 `feat/desktop-browser-control`）

| 位置 | 内容 |
|---|---|
| 插件 `plugins/hermes_app/desktop_browser.py` | 工具注册、`/v1/desktop-browser` 连接、设备选择、幂等、打断（插件仓库，v0.2.6） |
| `apps/desktop/src/shared/browser-control.ts` | 指令解析、按键映射、注入事件记录、Client Hints、导航规则 |
| `apps/desktop/src/preload/browser-page.ts` | 隔离 world 页面读取：快照、元素定位、字段值、滚动位置 |
| `apps/desktop/src/main/browser-sidebar.ts` | 按 Channel 的持久分区、权限询问、HTTP 认证、不受信任证书的询问、下载、弹出窗口、原生输入执行、接管和交还状态 |
| `apps/desktop/src/main/http-auth-window.ts`、`apps/desktop/src/auth/` | HTTP 认证（401/407）的“Sign in”表单（v0.1.147） |
| `apps/desktop/src/main/browser-control.ts` | 每个服务器一条控制连接、上报打开的会话、后台打开标签页、取消和断线处理 |
| `apps/desktop/src/renderer/browser-sidebar.tsx` | 状态行：“Hermes 正在使用此页面 · Stop”、“You took over · Let Hermes continue”、交还说明 · Done |

界面文字沿用应用现有的英文界面。

同一通道还承载 Mac 原生 App 控制（`mac` 动作，`desktop_mac` 工具），见 [desktop-mac-control.md](desktop-mac-control.md)；以及本机 MCP server 转发（`mcp` 动作，`desktop_mcp` 工具），见 [desktop-mcp-host.md](desktop-mcp-host.md)。

## 14. 本地验证（2026-10-07）

- 插件：`tests/p1` 完整套件 141 通过、2 跳过；新增 `test_desktop_browser.py` 覆盖认证、往返、重复应答、设备选择、断线不重发、打断、无效帧、工具说明和截图格式。
- 桌面：`HERMES_TEST_CHROME=/usr/bin/google-chrome HERMES_TEST_ELECTRON=1 xvfb-run -a npm test` 133 通过、0 跳过。
  - `browser-control.test.mjs`：真实 WebSocket 服务器上的握手、会话上报、执行、重复 ID 只执行一次、后台标签页、取消、断线中止和重连、旧服务器不频繁重试。
  - `browser-control-native.test.mjs`（真实 Electron/Xvfb）：打开、快照（含同源 iframe）、点击和按键为 `isTrusted`、中文输入和替换、提交表单、后退、滚动、截图 JPEG；读取页面前后 DOM 和全局对象不变；用户按下即接管，下一个指令等待“继续”；侧栏停止和服务器取消；交还和 Done；通知权限询问用户；下载保存；同一 Channel 共享登录、不同 Channel 隔离、关闭页面不清除登录；登录弹窗打开为真实窗口。
- 以上是 Linux/Xvfb 的本地验证，不等于 macOS 真机验收。第 12 节的真机验收待完成。

## 15. HTTP 认证发布（v0.1.147，2026-11-19）

- 提交 `c3f90d7`（功能）、`33d1a4a`（版本号），tag `v0.1.147`。
- 验证：`tests/http-auth.test.mjs` 在真实 Electron/Xvfb 中通过：取消显示 401 页面、密码错误后再问、真实键盘输入后登录、同一 realm 复用凭据、Esc 取消。整套桌面测试中另有 8 个 Chromium 渲染层测试在本机 Chrome 149 下失败；`main` 基线（`8e0aaca`）同样失败，与本改动无关。Mac mini 上的 `desktop:check` 通过。
- 发布：Mac mini 构建，Developer ID 签名、公证并 staple。DMG 生成后 SSH 断开，更新 zip 和 SHA-256 用脚本中相同的命令补做并重新检查；文件用 `rsync --partial` 取回，再用 `--publish-built` 发布。GitHub Release `v0.1.147` 只有 DMG 和 `.sha256`；更新 feed 对 0.1.146 返回 200（0.1.147），对 0.1.147 返回 204。
- 待验收：Jamie 的 Mac 上实际打开一个需要 Basic auth 的网站。

## 16. 自签证书发布（v0.1.177，2026-12-29）

- 提交 `318ae3d`（功能）、`6f12f7f`（版本号），tag `v0.1.177`。
- 验证：`tests/browser-certificate.test.mjs` 在真实 Electron/Xvfb 中通过（自签证书、只有 IP 地址的 HTTPS 服务器）：Cancel 后网站收不到请求并显示证书提示，Open Anyway 后打开，同一证书不再询问，其他 host 的不受信任证书被拒绝。去掉改动后同一测试失败（`ERR_CERT_AUTHORITY_INVALID`）。相关浏览器测试 24 个通过。Mac mini 上 `desktop:check` 通过（313 通过、81 跳过、0 失败）。
- 发布：发布脚本两次在打包签名阶段因 SSH 断开退出（255）。把脚本中的远程步骤原样用 `nohup` 在 Mac mini 上运行：Developer ID 签名、公证、staple、`spctl` 和 SHA-256 全部通过；文件用 `rsync --partial` 取回，再用 `--publish-built` 发布。GitHub Release `v0.1.177` 只有 DMG 和 `.sha256`；更新 feed 对 0.1.176 返回 200（0.1.177），对 0.1.177 返回 204。
- 待验收：Jamie 的 Mac 上打开一个自签证书的设备管理页面（例如路由器）。

## 17. Google 登录发布（v0.1.180，2026-12-29，Jamie 授权：“合并发布”）

- 提交 `ed72c28`（功能）、`67c2c77`（版本号），tag `v0.1.180`。内容见 §8“Chrome 页面对象”。
- 验证：`tests/browser-chrome-objects-native.test.mjs` 在真实 Electron/Xvfb 中通过（tab 页面、页面打开的新 tab、登录弹出窗口在页面脚本之前都有三个对象，页面看不到 App 的其他对象）。本机逐个文件运行整套桌面测试：397 个，390 通过，7 个失败；这 7 个在 `main` 上同样失败（6 个 Chromium 渲染层测试和 `native-tabs` 的 “full history”）。Mac mini 上 `desktop:check`：397 个，313 通过，0 失败，84 跳过；`npm audit` 0 个漏洞。
- 发布：前两次运行在打包阶段失败，原因是 Mac mini 到 GitHub 的网络（第一次连接被对方关闭，第二次 `github.com:443` 连接超时）。等 `github.com` 从 Mac mini 恢复响应后第三次运行成功。Developer ID 签名、公证并 staple，`spctl` 接受 DMG 和 App（“Notarized Developer ID”）；更新 zip 的 `app.asar` 含 `dist/preload/browser-popup.cjs`。GitHub Release `v0.1.180` 只有 DMG 和 `.sha256`；保留 v0.1.180 和 v0.1.179。更新 feed 对 0.1.179 返回 200（0.1.180），对 0.1.180 返回 204。
- 待验收：Jamie 的 Mac 上用真实账户登录 Google（含密码和两步验证）。
