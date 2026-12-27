# DSH 兼容性

本插件只通过一组很窄的宿主接口工作，所以「还兼容吗」是一个**字节问题**而不是版本号问题：
把宿主真实发布的 `lib/` 打包哈希下来，逐文件比对。

## 版本矩阵

| DSH 桌面 | 宿主包版本 | 本插件 | 结论 | 依据 |
| --- | --- | --- | --- | --- |
| 0.2.0-rc.2 | `@deepseek-ai/dsh-*@0.2.0-rc.2` | 0.3.0 | ✅ 实测通过 | 本机真实安装，route + 日志改写 + 缓存身份全部核对 |
| 0.4.0-rc.1 | `@deepseek-ai/dsh-*@0.4.0-rc.1` | 0.3.0 | ⚠️ **已适配（破坏性），未上真机** | `attachSession` 新增归属检查（`WORKSPACE_SESSION_OWNED`）→ 移动改为先 detach 后 attach + 失败回滚；`indexHeader`（单数）移除，走既有 `indexHeaders` 回退 |
| 0.3.0-rc.4 | `@deepseek-ai/dsh-*@0.3.0-rc.4` | 0.3.0 | ✅ 契约未变（与 rc.1 仅注释/版本号差异） | 见「0.3.0-rc.4」：唯一变动包 `dsh-session-projection-cache` 只改了注释文档路径，`checkpointRowsForHeader` 等符号签名一字未动 |
| 0.3.0-rc.1 | `@deepseek-ai/dsh-*@0.3.0-rc.1` | 0.3.0 | ✅ **真机通过（2026-12-14）**：插件加载、`describe` 200、261 会话渲染；期间修掉「标题显示成会话 ID」 | 见下方「0.3.0 破坏性改动」：`cachedSnapshot`/`coldSnapshot` → `checkpointRowsForHeader`（返回 `{ver,seq,val}` 原始行）；`liveEntryFor`/`detachEntered` 已移除 |
| 0.2.2-rc.5 | `@deepseek-ai/dsh-*@0.2.2-rc.5` | 0.3.0 | ✅ **真机实测通过**（2026-12-06，本机已升级到 rc.5） | 契约层面：11 个契约文件 + `dsh-sandbox-local` + `dsh-sandbox-policy` 与 rc.3 逐字节相同（13 文件指纹）。运行层面：`selftest` 220 条会话归一化 220、`unreadable 0`、`artifacts.locationFromSnapshot = true`；`describe` `ok=true`、220 条会话 **0 条 `undefined`**、31 个工作区 |
| 0.2.1-rc.5 | `@deepseek-ai/dsh-*@0.2.1-rc.5` | 0.3.0 | ✅ **与 rc.3 逐字节相同**（真机在跑，selftest 通过） | 11 个契约文件哈希与 rc.3 完全一致 |
| 0.2.2-rc.3 | `@deepseek-ai/dsh-*@0.2.2-rc.3` | 0.3.0 | ✅ 符号级核对通过（未上真机） | 本插件调用的 9 组符号全部 SAME；`SESSION_FORMAT_VERSION` 仍为 4；证据见 `docs/dsh-compat.json` 的 `reviews` |
| 0.2.2-rc.1 | `@deepseek-ai/dsh-*@0.2.2-rc.1` | 0.3.0 | ✅ **真机实测通过，且适配已生效** | selftest：164 条会话归一化、`unreadable 0`、`projectionUnbound 0`、`artifacts.locationFromSnapshot = true`（说明优先读快照 `location` 这条新路径真的在跑） |
| 0.2.1-rc.3 | `@deepseek-ai/dsh-*@0.2.1-rc.3` | 0.3.0 | ✅ 契约无变化 | 11 个契约文件与 rc.2 **逐字节相同**（本机仍是 rc.2，未装 rc.3，故为指纹结论） |
| 0.2.1-rc.2 | `@deepseek-ai/dsh-*@0.2.1-rc.2` | 0.3.0 | ✅ **真机实测通过** | 11 个契约文件 sha256 比对无变化；且已在升级后的 0.2.1-rc.2 上跑通 `selftest`（83 条归一化 0 失败）与 `describe`（0 条 `undefined`） |
| 0.1.5-rc.2（CLI） | `@deepseek-ai/dsh-*@0.1.5-rc.2` | 未验证 | ⚠️ 仅供参照 | 投影缓存的 `cachedSnapshot(meta, inheritedEventCount, keys)` 多一个参数，本插件按 0.2.x 的 `cachedSnapshot(meta)` 调用（多传参数无害，但未实测） |

> **0.2.2-rc.5 删掉了 `dsh-runtimes/dsh-primary-runtime/runtime.json`**（该目录现在只剩 `dependencies/`），
> `scripts/check-dsh-version.mjs` 因此一度报 `installed: unknown`。现改为回退读取 `resources/app.asar` 里的
> 根 `package.json` 版本（asar 索引 + 一次读取，不依赖任何运行时布局）。

### 0.4.0-rc.1 破坏性改动（2026-12-27 核对）

| 符号 | 0.3.0-rc.4 | 0.4.0-rc.1 | 处理 |
| --- | --- | --- | --- |
| `WorkspaceEntity.attachSession(id)` | 不检查归属 | **另一个工作区仍持有该会话时抛 `WorkspaceSessionOwnedError`（`WORKSPACE_SESSION_OWNED`）** | 移动顺序改为**先 `detachSession`（旧）再 `attachSession`（新）**，attach 失败则把会话接回旧工作区（新增 `src/ownership.ts`） |
| `WorkspaceRegistry.indexHeader(header)` | 存在 | **移除** | 既有 `reindexHeader()` 已回退到 `indexHeaders([header])`，无需改动 |
| `WorkspaceRegistry.indexHeaders(headers)` | 存在 | **存在** | 不变 |
| `sessionProjectionCache.recordFor` / `checkpointRowsForHeader` / `put` | 存在 | **存在**（`cachedSnapshot`/`coldSnapshot` 仍无） | 不变 |
| `sessionQuery.readSession(id)` | `{session, inheritedEventCount, events}` | **同形状** | 不变 |
| `sandboxPolicy.resolve` / `sessionWorkspaceRoot` | 存在 | **存在**（`resolve` 新增 `request.parent` 模式继承，**增量**） | 不变 |
| `sandbox-local.materializeAclGrant` / `tempCapabilities` / `removeTempDir` | 存在 | **存在** | 不变 |
| `dsh-session` 的 `liveEntryFor` / `detachEntered` | 已移除 | **仍无** | 0.3.0 起的既有无 detach 降级不变 |
| `SESSION_FORMAT_VERSION` | 4 | **4** | 不变 |

其余变动为内部/增量：`dsh-session-persistence(-jsonl)` 新增 fork 继承计数校验（`SESSION_FORK_INHERITED_COUNT_MISMATCH`），
`dsh-session-query` 的 `listPersisted` 支持按 id 过滤，`dsh-client-locale` 客户端 bundle 重打包（本插件只 `import type`）。

### 0.3.0-rc.1 破坏性改动（2026-12-13 核对）

| 符号 | 0.2.2-rc.5 | 0.3.0-rc.1 | 处理 |
| --- | --- | --- | --- |
| `sessionProjectionCache.cachedSnapshot(header, keys)` | 返回 `{ values }` | **移除** | 改为优先 `checkpointRowsForHeader(header)`（直接返回 rows 映射），旧名保留作回退 |
| `sessionProjectionCache.coldSnapshot(header, cut, events)` | 存在 | **移除** | 存在时仍走折叠；不存在时退回「重打标签」路径（同 rows，下次打开多一次 replay） |
| `sessionProjectionCache.recordFor` / `put` | 存在 | **存在** | 不变 |
| `SessionStore.liveEntryFor` / `detachEntered` | 存在 | **移除**（全包 0 命中） | 运行时探测失败 → 明确报「当前 DSH 版本不提供安全关闭会话的接口」，拒绝而非硬搬 |
| `sessionQuery.readSession` | `{session, inheritedEventCount, events}` | 多一个 `persistedEventCount`（**增量**） | 不用改，多余字段无害 |
| `sandboxPolicy.resolve` / `sessionWorkspaceRoot` | 存在 | **存在** | 不变 |
| `sandbox-local.materializeAclGrant` | 存在 | **存在** | 不变 |
| `SESSION_FORMAT_VERSION` | 4 | **4** | 不变，日志头改写与代际文件名无需重验 |

结论：0.3.0 是**破坏性**版本（两个投影读法改名/移除 + 会话 detach 移除），但都在本插件的防御性探测之内，
因此不需要停下来问用户。代价是 **0.3.0 上「移动使用中的会话」会被拒绝**（仍可移动已关闭的会话）。

### 两级证据（verified 与 reviewed）

`docs/dsh-compat.json` 里有两个列表，代表**不同强度的证据**，`check-dsh-version.mjs` 会打印它用的是哪一种：

| 列表 | 含义 | 判定输出 |
| --- | --- | --- |
| `verifiedVersions` | 11 个契约文件与基线**逐字节相同** | `compatible [fingerprint]` |
| `reviewedVersions` | 文件有变化，但**逐符号**核对过本插件实际调用的 API 后确认无需改动；`reviews` 记录证据 | `compatible [symbol-review]` |

只有两者都没有的版本才会落到 `widen-ranges` / `review-required`。这样既不会误报，也不会把「没核对」说成「兼容」。

## 依赖的契约面

| 宿主文件 | 本插件用到的符号 | 为什么依赖 |
| --- | --- | --- |
| `dsh-workspace/lib/index.js` | `WorkspaceRegistry.indexHeader`、`WorkspaceEntity.attachSession/detachSession`、`list/get/create/resolveByPath` | 工作区成员判定与写路径 |
| `dsh-session-persistence/lib/index.js` | `list()`、`stat()`、`locate()` | 读取头、定位日志 |
| `dsh-session-persistence-jsonl/lib/index.js` | `locate()` 的路径规则 | 迁移目录名 |
| `dsh-session-projection-cache/lib/index.js` | `cachedSnapshot`、`coldSnapshot`、`recordFor`、`put`、身份函数 | 标题/时间的来源与重建 |
| `dsh-session-query/lib/index.js` | `readSession()` | 取完整日志用于重新折投影 |
| `dsh-api-session-controller/lib/types/list.js` | `updatedAt()`、`projectionsFor()` | 会话列表时间/标题的**呈现口径**（读取，不调用） |
| `dsh-host-webserver/lib/index.js` | `WebRoute{kind,path,handler}`、`register()` | 路由挂载 |
| `dsh-session/lib/index.js` | 会话头字段与 `SESSION_FORMAT_VERSION` | 头行改写必须保真 |
| `dsh-client-store/lib/index.js` | `createSnapshotStore` | 客户端状态容器（**构建期内联**） |
| `dsh-client-ui-slots/lib/client.js` | `slots.register/inject` | 设置卡槽位 |
| `dsh-client-locale/lib/client.js` | `locale.register/bind` | 文案 |
| `dsh-session/lib/index.js`（`SessionStore`） | `liveEntryFor` + `detachEntered`（**内部方法**） | 移动「使用中」的会话前把写句柄交还宿主；运行时做特性探测，缺一个就拒绝 |
| `dsh-sandbox-local`（`sandbox` 服务） | `materializeAclGrant` + `tempCapabilities` + `removeTempDir`（**内部方法**） | 迁移后预热新根的 ACL 并释放旧根的私有 temp 能力；缺 `materializeAclGrant` 就报 `skipped` |
| `dsh-sandbox-policy` | `resolve({session})` → `workspaceRoot = session.header.cwd` | 迁移后策略会随「重新从磁盘打开的会话」指向新根，这是无需重启的前提 |

## 0.2.0-rc.2 → 0.2.1-rc.2 的实际差异（2026-10-17 核对）

**本插件依赖的接口没有变化**，只有内部实现改动：

| 文件 | 变化 | 对本插件的影响 |
| --- | --- | --- |
| `dsh-workspace` | `indexHeader` 多记一个 `missingSessionPaths`（cwd 解析失败且路径合法时标记）；`sessionIds` getter 由 `sessionPath` 改为 `candidateMatches`；移除 `./invariant` 子路径导出 | 无（不引用）；`indexHeader` 入参/语义不变 |
| `dsh-session-persistence-jsonl` | `list()` 改为并发 stat（`settleLimited`） | 无，返回值形状不变（仍是 `{header, revision, sizeBytes}`） |
| `dsh-session-projection-cache` | 内部重构（`lifecycleIdentityOf` 抽函数、`hydratePrepared` 路径） | 无，`cachedSnapshot(meta)`/`coldSnapshot(meta,cut,events)` 签名与身份字段不变 |
| `dsh-session-query` / `dsh-api-session-controller` | 内部调整 | 无，`readSession()` 返回 `{session, inheritedEventCount, events}` 不变 |
| `dsh-session` | 移除 `./invariant`、`known-event-types`/`surface` 调整 | 无（不引用）；格式版本仍为 **4** |
| `dsh-client-*` | `ui-settings`/`ui-renderer` 内部（偏好持久化、槽位渲染更宽容） | 无 |

> 结论：0.2.1-rc.2 上**不需要改代码**，只需要把 peer 范围与指纹基线补上。

### 0.2.1-rc.2 → 0.2.1-rc.3（2026-10-25 核对）

11 个契约文件**逐字节相同**，`SESSION_FORMAT_VERSION` 仍为 4 → 同样无需改代码。

> 工具的自我修正：本仓库的指纹表曾把 `dsh-client-ui-slots` 记为 `lib/client.js`，
> 而该包在 0.2.x 里只有 `lib/index.js`（`lib/client.js` 从未存在）→ 每周检查会误报
> `review-required`。已改为 `lib/index.js` 并补齐三个版本的值（三版哈希一致：`57e1314e31a2015f`）。

### 0.2.1-rc.5 → 0.2.2-rc.1（2026-11-08 核对，未上真机）

`SESSION_FORMAT_VERSION` 仍为 **4**。11 个契约文件中 **5 个逐字节相同**：
`dsh-workspace`、`dsh-session-persistence`、`dsh-session-projection-cache`、`dsh-session-query`、`dsh-client-ui-slots`
—— 也就是本插件**逻辑**依赖的全部文件。其余 6 个的变化逐条读过：

| 文件 | 变化 | 对本插件 |
| --- | --- | --- |
| `dsh-session-persistence-jsonl`（+12/−4） | `list()`/`stat()` 的快照新增 `location: { kind, path }`；Node 22 从私有解码器矩阵中移除 | **加法**，我们只读 `header`，忽略多余字段；`locate()`/`logPath`/代际文件名**完全没变** |
| `dsh-host-webserver`（+157/−32） | 新增「resource」路由形态（Fetch `Request` → `Response`）；`register(route)` 与 `kind: 'exact'` + `handler` **逐字节相同** | 无 |
| `dsh-api-session-controller` | 列表投影改走 `sessionProjections.summaryKeys()`，冷行改为 `cachedSnapshot(header, keys)` | 无：`keys` 是**可选**第二参数，我们仍按 `cachedSnapshot(header)` 读；`updatedAt`/`summarizeCold` 未变 |
| `dsh-session`（+49/−31） | store-owned Session 的发布/进入生命周期 | 无：头字段与格式版本不变，我们改写头行时整份字段原样保留 |
| `dsh-client-store` / `dsh-client-locale` | 文件有变化 | 无：`createSnapshotStore`、`locale.register/bind` 两个符号未变 |

**结论：0.2.2-rc.1 不需要改插件代码。** 未把它标进 `verifiedVersions`，因为真机尚未跑过 0.2.2-rc.1（按本项目「指纹相同才算 verified」的标准）。
## 指纹机制

`docs/dsh-compat.json` 存的是每个版本下 11 个契约文件的 `sha256` 前 16 位，以及已验证版本列表。

```powershell
node scripts/check-dsh-version.mjs         # 人读报告
node scripts/check-dsh-version.mjs --json  # 机器读
```

流程：

1. 读本机已装版本（`<DSH_HOME>/dsh-runtimes/dsh-primary-runtime/runtime.json`）；
2. 读官方更新源 `https://download.deepseek.com/dsh-desk/feeds/win-x64/<channel>.yml` 的最新版本；
3. 最新版已在 `verifiedVersions` 里 → **compatible（退出码 0）**，不下载任何东西；
4. 否则下载该版本的 npm tarball，逐个比对契约文件：
   - 全部一致 → **widen-ranges（2）**：只放宽 peer 范围 + 记录指纹 + 补丁发版；
   - 有文件变化 → **review-required（3）**：先读 diff，再决定改不改代码；
5. 更新源 / npm / 安装路径读不到 → **check-failed（1）**。

## 升级流程（主动适配）

原则：**新版本一出现就适配，不留「等它坏了再修」的窗口**；适配一律**加法式**——
优先用新字段/新 API，但**旧路径必须保留作回退**，这样同一个 bundle 能跨多个版本跑。

```powershell
node scripts/check-dsh-version.mjs

# exit 0 → 无需改动
# exit 2 → 追加 peer 范围 + fingerprint-dsh-compat.mjs <ver> + 文档矩阵 + pnpm check + 提交
# exit 3 → 逐个符号 diff（不是整文件 diff）：
#          增量/内部 → 立刻做防御性适配（新 API 优先，旧 API 回退）+ 测试 + 提交
#          破坏性     → 实现最小改法，pnpm check 全绿后提交；确实无法兼容才问用户
# 改过 lib/ → set_session_end_action({action:'restart'}) 让适配生效
```

已落地的「加法式适配」（示例，也是后续适配的模板）：

| 新能力 | 我们的用法 |
| --- | --- |
| 0.2.2-rc.1 起快照带 `location: { kind, path }` | `src/persistence.ts` 优先用快照的 `location` 定位日志；**没有就回退 `locate()`**，因此在 0.2.0~0.2.1 上照旧工作 |
| 列表投影改为 `cachedSnapshot(header, keys)` | 我们只读 `title`，仍按单参数调用（`keys` 是可选），新旧都成立 |
| `WebRoute` 新增 resource 形态 | 不动：`kind: 'exact'` + `handler` 逐字节未变 |

## 真机验收记录

**2026-10-18 · DSH 桌面 0.2.1-rc.2**（升级后首次体检）

```json
{"persistence":{"listed":83,"normalized":83,"unreadable":0},
 "sessions":{"live":12,"cold":71,"titled":51,"titleMissing":32,"projectionBound":41,"projectionUnbound":18},
 "workspaces":18,
 "services":{"sessionQuery":true,"sessionProjectionCache":true,"sessionProjections":true}}
```

- `unreadable: 0` → 存储层形状归一化在 0.2.1 上成立（旧版此处会把全部历史会话压成一条 `undefined`）；
- `describe` 的 83 条会话里 **0 条 `sessionId:"undefined"`**；
- `projectionUnbound: 18` 是**旧版本留下的历史伤**（改 `cwd` 时没重建缓存），
  用设置卡的「修复标题/时间缓存」（`POST /repair`）可批量修好；`titleMissing: 32` 里含确实从未命名过的会话。

## 真机验收清单（升级 DSH 之后）

1. 重启 DSH，设置里能看到「会话工作区附属」；
2. `curl -s -X POST http://127.0.0.1:<port>/api/dsh-edit-file-workspace/selftest`：
   - `persistence.unreadable == 0`（存储层形状归一化成立）；
   - `sessions.cold > 0` 时 `sessions.titleMissing` 应为 0 或极少；
   - `services.sessionQuery / sessionProjectionCache / sessionProjections` 均为 `true`；
3. `/describe` 里**不应**出现 `sessionId: "undefined"`；
4. 任选一个冷会话移到另一个工作区：
   - 返回 `value.move.projection` 为 `folded` 或 `retagged`；
   - 侧栏里该会话的**标题与时间保持不变**（这是 0.3.0 修的核心问题）；
   - 打开该会话，历史消息完整（证明头行改写没损坏日志）；
5. 再把该会话移回原工作区，确认可重复迁移；
6. `pnpm test` 与 `node --experimental-strip-types scripts/verify-log-rewrite.mjs <某日志>` 均 PASS。

## 定时检测约定

会话内官方自动化任务「DSH 更新与主动适配周检」（每周日 09:00 Asia/Shanghai）：

- `0` → 报告；
- `2` → 追加 peer 范围、记录指纹、更新本文与 CHANGELOG、`pnpm check`、提交推送；
- `3` → **主动适配**：符号级 diff → 增量就加「新优先 + 旧回退」的防御代码并补测试；破坏性就实现最小改法；
  改过 `lib/` 则安排重启让适配生效；只有确实无法兼容才停下来问用户；
- `1` → 报原因，不动代码。

> 定时任务的固有限制：只在 DSH 运行且本会话可用时投递；停机期间错过的那次不会补发。
> **npm 发布不属于该任务范围**：不发布、不打 tag、不询问发版。
