# 桌面：长 Session 滚动卡顿（主进程发布成本）

## 现象

桌面端滚动长 Session 时，内容一段一段地跳动。报告的 Session 是 `th_d23536acac29464ab06dd7a6`（jamie 连接）：402 条消息，392 个工具调用，11 张截图。

## 测量

脚本和数据保存在私有 scratch 中，未提交。

1. **渲染进程不是原因。** 我们用真实消息和截图渲染 `DesktopShellView`，然后用滚轮滚动 120 步，每 250 ms 推送一次新快照。
   - Mac mini（M4，Chrome，GPU，有窗口）：帧间隔 p50 17 ms，p99 19 ms，无长任务。每次时间线重渲染 1–5 ms。
   - 宿主机无头 Chrome：p99 33 ms，无长任务。
2. **主进程是原因。** 每个服务端事件（任意 Session 的回执、消息、工具记录）都会同步执行以下操作：
   - 为每个标签页重新投影 Session；
   - 对每条消息执行 `JSON.stringify` 比较；
   - 多次只为读取 `phase` 或 `connectionKey` 而调用完整的 `service.snapshot()`。该调用会投影全部打开的页面。

   在 2 个连接、143 个 Session、每页 402 条消息的条件下，主进程单次事件成本如下：

   | 打开的长 Session 标签页 | 修改前 | 修改后 |
   | --- | --- | --- |
   | 1 | 12.5 ms，17 次投影 | 2.5 ms，6 次投影 |
   | 8 | 81 ms，192 次投影 | 8 ms，20 次投影 |

   macOS 的滚轮事件先经过 Electron 主进程（UI 线程），再到达页面。主进程忙时，滚动输入会延迟并成批到达，因此出现卡顿。见 [Electron Performance: Blocking the main process](https://www.electronjs.org/docs/latest/tutorial/performance#3-blocking-the-main-process)。

## 修改

- `DesktopConnectionService.status()` 返回连接状态（`phase`、`connectionKey`、`connectionState`、`connectionName`、提示），不投影 Session。`DesktopConnections` 的连接查找、`hasConnection`、连接列表和 Automation 归属都使用它。
- `snapshot(null, …)` 只投影目录和连接状态。`DesktopConnections.snapshot()` 汇总各连接的目录时使用它，所以不再为每个连接投影其当前 Session 的消息。
- 消息投影按客户端行对象缓存。只要行对象和回执对象都没有变化，就复用同一个桌面行对象。共享客户端不会原地修改这些对象（已更新的行或回执是新对象）。`snapshotDelta` 的 `equal` 先比较对象身份，所以未变化的行不再序列化。

回归测试：`apps/desktop/tests/main-publish-cost.test.mjs`。

## 验收

- 自动：桌面 `tsc`、`npm run build`、`npm test`（217 项：209 项通过，8 项 Electron 原生测试在宿主机跳过）。新测试在修改前的代码上失败。
- 真机：Jamie 的 Mac 上，打开报告的长 Session，在其他 Session 运行 Agent 时滚动，确认不再卡顿。此项待发布后验收。

## 发布（2026-10-15，Jamie 授权：「确认，改完合并发布」）

- `main` 快进 `cdaa915..860d541`，标签 `v0.1.92`。标签运行 38730927895 成功（217 项：167 项通过，0 项失败，50 项跳过；audit 0）。
- `Hermes-0.1.92-macOS-arm64.zip`：校验和正确，Info.plist 版本为 0.1.92。ASAR 中的 `dist/main/index.cjs`、`dist/preload/index.cjs`、`dist/renderer/index.js`、`dist/renderer/styles.css` 与本地构建逐字节相同。
- 只改桌面主进程：不重启 Expo，不安装插件，不重启 Gateway。
- 证据：`~/.hermes/profiles/jamie/workspace/hermes-app/2026-10-15-desktop-scroll-main-process/`。
- 回滚：桌面 `v0.1.91`（`aae8d82`）。
- 待验收：Jamie 的 Mac 真机滚动。

## 断线重连时输入卡顿（同一类问题）

现象：在 Session 底部输入框打字时，如果连接断开、状态栏显示 Reconnecting，输入会停顿一下；连接恢复时也会停顿。

原因：

- 连接状态变化（`online` → `retrying` → `online`）和恢复后的重新同步会连续触发多次 publish。
- 每次 publish 为主窗口和每个标签页各生成一个快照。每个快照都重新投影所有连接的目录（Projects、Sessions），生成新的行对象。
- 新对象使 `snapshotDelta` 的身份比较失效，于是每个页面都对整个目录逐行 `JSON.stringify`。
- 这些工作在 Electron 主进程中运行。macOS 的键盘输入也先经过主进程，所以按键被推迟。
- 重试期间每次重试失败都触发 `onError` 和一次 publish，即使显示的内容没有变化。

修改：

- `src/main/row-cache.ts`（`RowCache`）：目录行按来源对象缓存。来源未变时复用同一个行对象；来源对象是新的但内容相同时，也保留旧行对象。`DesktopConnectionService.snapshot()` 和 `DesktopConnections` 的 ID 限定投影都使用它。
- `DesktopConnections.batched()`：一次 publish 内，每个连接的目录只投影一次，所有页面共用结果。`TabManager.publish()` 在其中运行。
- `onError` 只在显示的连接问题变化时 publish。

测量（真实客户端连接 `agent.tuly.space`，8 个标签页，416 个 Session，本地中继切断网络，Xvfb 中 xdotool 连续输入）：

| 阶段 | 修改前：最大按键延迟 / 主进程阻塞 | 修改后 |
| --- | --- | --- |
| 在线 | 20 ms / 无 | 19–20 ms / 无 |
| 断开 → Reconnecting | 56–82 ms / 43–67 ms | 21–23 ms / 无 |
| 恢复 → 在线 | 76–144 ms / 53–130 ms | 33–59 ms / 无 |

渲染进程在各阶段都没有长任务。

回归测试：`apps/desktop/tests/main-publish-cost.test.mjs`（目录行身份、一次 publish 只投影一次目录）。

待验收：Jamie 的 Mac 真机在断线和恢复时打字。

### 发布（2026-12-18，Jamie 授权：「合并发布」）

- `main` 快进到 `20905fd`，版本提交 `658ad14`，标签 `v0.1.167`。Mac mini 构建：Developer ID 签名、公证、staple，`spctl` 为 `source=Notarized Developer ID`。
- `v0.1.166` 标签已推送但未发布：Mac mini 上 `npm audit` 报告构建依赖 `semver` 7.8.5（GHSA-rfgr-cjwv-66j6）。锁文件升级到 `semver` 7.8.6 后以 `v0.1.167` 发布。
- 自动更新 feed 返回 0.1.167（zip SHA-256 `0d3f43d9…6ede`）。只改桌面应用：不重启 Expo、不安装插件、不重启 Gateway。
- 回滚：发布更高版本（客户端不降级）。
- 待验收：Jamie 的 Mac 真机。
