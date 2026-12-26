# 桌面侧边栏浮层与断网时输入

Jamie 的要求（2026-12-18）：

1. 左侧 sidebar 收起后改为浮层形式。鼠标移到窗口左边缘时，sidebar 以浮层展开；鼠标离开后收回。
2. 输入框输入内容不能依赖网络。断网时也要能输入。

## 侧边栏浮层

### 用户看到的行为

- 前提：sidebar 已收起（点收起按钮或 ⌘B；窗口窄且右侧预览打开时也会自动收起）。
- 鼠标移到窗口左边缘并停留约 60 ms，sidebar 以浮层显示在 Session 页面上面。Session 页面不移动、不改变宽度。边缘区域是窗口内容左侧向内 14 px、向外 48 px：窗口不靠屏幕左边时，鼠标冲出窗口一点也算到达边缘。
- 鼠标只是快速经过边缘（继续移进窗口），或移到窗口左侧很远处（例如另一个 App），浮层不显示。
- 浮层与固定的 sidebar 内容相同：New chat、搜索、Automations、Todo、Recents、Projects、分组切换和 Settings。点击 Session 行打开该 Session，浮层保持显示。
- 鼠标离开浮层约 240 ms 后，浮层收回。窗口失去焦点、调整大小、最小化或进入/退出全屏时，浮层也收回。
- 浮层打开的右键菜单和分组菜单显示期间，浮层不收回。
- 浮层右上角的按钮（Keep sidebar open，⌘B）把 sidebar 恢复为固定显示。
- Rename、Labels、Project 选项、New project 和搜索对话框在主窗口打开；打开前浮层收回。
- 浮层有阴影，与 Session 页面分开。
- 按住鼠标键拖动（例如选择文字）经过左边缘时，浮层不显示。

### 实现

Session 页面是原生 `WebContentsView`，盖在主窗口 HTML 上面，主窗口 HTML 画的浮层会被它挡住。因此浮层是一个独立的 `WebContentsView`，加在 Session 页面上面。

- `src/main/sidebar-float.ts`：`SidebarFloat` 管理浮层 View。
  - 主窗口页面通过 `desktop:sidebar-float` 报告 sidebar 是否收起和宽度。收起时预先加载浮层页面（隐藏），第一次显示不需要等待加载。
  - `desktop:sidebar-edge` 请求显示浮层。只接受主窗口页面，或从窗口左边缘开始的当前 Session 页面（`DesktopTabManager.atLeftEdge`）；右侧 side chat 面板不能请求。
  - 显示时先发送最新完整快照，再把 View 重新加到最上层并显示。View 宽度为 sidebar 宽度加 16px 透明阴影区。
  - 浮层显示期间新开的页面（Session tab、browser 面板）不能盖住浮层。`src/main/view-stack.ts`：浮层 View 标记为 overlay；`addPageView` 把 tab 和 browser 面板的 View 插入到浮层下面（Electron `addChildView(view, index)`）。没有浮层时加到最上层。
  - 显示期间每 80 ms 读取一次鼠标位置（`screen.getCursorScreenPoint`）。鼠标连续 3 次在浮层外（不含阴影区）时收回。只在浮层显示时读取；隐藏时没有定时器，也不接收快照。
  - 收回时如果浮层有键盘焦点，焦点回到当前 Session 页面。Session 悬停卡片同时关闭。
- `src/main/tab-manager.ts`：浮层页面按主窗口页面对待（`isShellPage`），使用主窗口快照，可调用主窗口的 IPC（`isShell`）。其他页面不能使用 `desktop:sidebar-command`。
- `src/renderer/floating-sidebar.tsx`：浮层页面（`viewRole: 'sidebar'`，参数 `--hermes-sidebar-view`），复用 `NavigationPanel` 和 `SidebarFooter`。需要对话框的操作发送 `desktop:sidebar-command`（只含类型和一个 ID，主进程校验），主进程收回浮层后转发给主窗口页面。
- `src/renderer/sidebar-edge.ts`：页面报告鼠标到达左边缘：移进左侧 12 px，或从左侧离开页面（快速移动时可能没有一次 `mousemove` 落在边缘区域内）。按住鼠标键时不报告。每次到达只报告一次；鼠标向右移动 40 px 以上或离开页面后重新计数。Session 页面始终监听；主窗口页面只在 sidebar 收起时监听。
- `SidebarFloat.edge()`：主进程收到报告后，每 20 ms 读取一次真实鼠标位置（`screen.getCursorScreenPoint`），最多 600 ms。鼠标在边缘区域内连续停留 60 ms 时显示浮层；鼠标移进窗口内部时立即停止。浮层页面仍在加载时等待加载完成。只在报告后运行，平时没有定时器。
- 浮层显示期间，鼠标在窗口左侧外的边缘区域内也算在浮层上，浮层不收回。
- 浮层页面与其他页面使用相同的安全设置：sandbox、contextIsolation、无 Node，导航和权限限制相同。

### 边缘灵敏度（2026-12-18，v0.1.167 之后）

Jamie 反馈：边缘不好定位，鼠标过去后展开不灵敏。v0.1.167 的问题：

- 边缘区域只有 6 px。
- 只用页面内的 `mousemove` 判断。快速移动时，鼠标从边缘外直接跳过区域，没有事件落在区域内。
- 窗口不靠屏幕左边时，鼠标冲出窗口只产生离开事件，不触发。

真实 Electron 测试（Xvfb，窗口离屏幕左边 300 px）：v0.1.167 在"冲出窗口左侧 25 px 后停住"时 15 秒内不显示浮层；修改后显示。快速经过和移到左侧远处都不显示。

## 断网时输入

原因：Session 输入框在发送或上传期间禁用。发送要等服务器回执；网络刚断而连接状态仍为在线时，最长等待 15 秒，期间不能输入。New chat 页面在一次失败的尝试之后锁定文字。

修改：

- 主进程 `sendMessage` 在消息写入本机发件箱后立即返回，网络发送在后台进行（与 `startThread` 相同）。发送失败由发件箱重试和已有错误提示处理。
- Session 输入框只在没有 Session 时禁用。点发送后输入框立即清空，可以继续输入。消息未能保存到本机时，原文回到输入框，放在之后新输入的文字前面，并显示已有的错误提示。上传附件期间也可以输入；发送键和附件按钮在上传期间仍禁用。
- New chat 页面：创建 Session 期间可以继续输入，保存时使用当时的文字。只在开始保存这条消息（固定消息 ID）之后才锁定文字，确保重试发送相同的原文。创建 Session 失败（例如断网）后文字仍可编辑。

## 验证

- 单元测试：`tests/sidebar-float.test.mjs`（位置计算、请求校验、显示/收回、菜单保持、焦点归还、边缘检测、tab manager 接线、新页面插入到浮层下面），`tests/sender-label.test.mjs`（`sendMessage` 在网络发送未完成时返回；发送期间输入框可编辑；未保存的消息回到输入框）。
- 真实 Electron（Linux/Xvfb，`HERMES_TEST_ELECTRON=1`）：`tests/sidebar-float-native.test.mjs` 用 xdotool 移动真实鼠标。检查：sidebar 固定时边缘不触发；收起后边缘触发浮层；浮层是最上层 View；屏幕像素显示浮层颜色而不是 Session 页面颜色；点击浮层中的 Session B 在新 tab 中打开它，浮层仍是最上层 View，屏幕像素仍显示浮层；鼠标离开后收回；Keep sidebar open 恢复固定；Rename 对话框在主窗口打开；Session 页面不能发送浮层命令；服务器不回应时输入框仍可输入。
- 未验证：macOS 真机上的视觉、触控板和多显示器行为。Xvfb 没有窗口管理器，窗口焦点事件与 macOS 不同。

### 发布：新 tab 不再盖住浮层（2026-12-26，Jamie「合并发布」）

- 问题：浮层显示时在浮层中打开 Session，新 tab 的 View 加到最上层，盖住浮层，只露出 tab bar。browser 面板有同样的问题。
- 修复提交 `eb77d27`（`src/main/view-stack.ts`），快进合入 `main`。发布提交和 tag `v0.1.175`（`394b1c5`）。
- `v0.1.173`、`v0.1.174` 已推送 tag，但没有发布：Mac mini 上 codesign 无法取得 Apple 时间戳（`timestamp.apple.com` 经 Surge TUN 的 IPv6 失败，IPv4 正常）。`8378d46` 增加可选的 `HERMES_MAC_SIGN_TIMESTAMP`，`v0.1.175` 改为经 `optionsForFile` 传入。详见 [desktop-signing.md](desktop-signing.md)。
- 候选检查：`tsc` 通过；桌面单元测试 393 项，0 失败；真实 Electron（Xvfb）浮层、browser 侧栏、browser 窗口、browser control 4 项通过。新增的浮层检查在未修复的代码上失败，修复后通过。
- Mac mini 构建（`HERMES_MAC_SIGN_TIMESTAMP=http://17.157.80.35/ts01`）：测试 393 项（313 通过，0 失败，80 跳过），audit 0；notarytool `Accepted`，staple 通过，`valid on disk`，`source=Notarized Developer ID`。Release 有 DMG（147,137,305 字节）和 `.sha256`。更新 feed：`0.1.172` → 200（Hermes 0.1.175，zip sha256 `3493e238…`，134,314,014 字节），`0.1.175` → 204。
- 只改桌面应用：不重启 Expo、不安装插件、不重启 Gateway。回滚：发布更高版本（客户端不降级）。
- 待验收：Mac 上浮层显示时打开新 tab，浮层仍在新页面上面。

### 发布（2026-12-18，Jamie 授权：「合并发布」）

- `main` 快进到 `20905fd`，版本提交 `658ad14`，标签 `v0.1.167`。Mac mini 构建：Developer ID 签名、公证、staple，`spctl` 为 `source=Notarized Developer ID`。
- `v0.1.166` 标签已推送但未发布：Mac mini 上 `npm audit` 报告构建依赖 `semver` 7.8.5（GHSA-rfgr-cjwv-66j6）。锁文件升级到 `semver` 7.8.6 后以 `v0.1.167` 发布。
- 自动更新 feed 返回 0.1.167（zip SHA-256 `0d3f43d9…6ede`）。只改桌面应用：不重启 Expo、不安装插件、不重启 Gateway。
- 回滚：发布更高版本（客户端不降级）。
- 待验收：Jamie 的 Mac 真机。

### 发布边缘灵敏度修复（2026-12-19，Jamie 授权：「合并发布」）

- 修复提交基于 `origin/main` 的 v0.1.168（另一会话发布的 Session 通知）重新应用，版本提交 `773e5f3`，标签 `v0.1.169`。
- 发布前：桌面测试 308 项通过，0 项失败；真实 Electron 边缘测试通过（`SIDEBAR_FLOAT_OK`，含快速经过、冲出窗口、左侧远处）。
- Mac mini 构建：Developer ID 签名、公证、staple，`spctl` 为 `source=Notarized Developer ID`。自动更新 feed 返回 0.1.169（zip SHA-256 `6eb7eacf…4334`）。
- 只改桌面应用：不重启 Expo、不安装插件、不重启 Gateway。回滚：发布更高版本。
- 待验收：Jamie 的 Mac 真机（停留时间 60 ms、外侧 48 px 是否合适）。
