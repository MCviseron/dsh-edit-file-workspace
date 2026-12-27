# 变更记录

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.0] - 2026-10-17

**主题：修好「移动会话后标题/时间丢失」，并把与 DSH 的兼容性变成可检测的。**

### 修复

- **列表里出现 `sessionId: "undefined"` 的假条目，且任何冷会话都无法移动**（严重）
  `ctx.sessionPersistence.list()` 返回的是快照 `{ header, revision, sizeBytes }`，不是裸 header。
  旧代码直接读 `snapshot.id` / `snapshot.cwd`，于是每个冷会话都被当成同一个 `undefined`，
  `move` 永远以「未找到该会话」失败。
  现在统一经 `src/persistence.ts` 归一化（同时接受快照与裸 header），单条查询优先走 `stat`。
  实测证据：修复前 `/describe` 的冷会话分支只返回一条 `{"sessionId":"undefined","live":false}`。

- **移动会话后标题变成空/工作区名、时间退回创建时间，打开会话才恢复正常**（严重）
  投影缓存把每条记录绑定到生命周期身份 `formatVersion + createdAt + cwd + isSeeded + 继承事件数`。
  迁移改的是 `cwd`，身份失配 → 会话列表拿不到 `title` 与 `sessionListMetadata.lastPromptAt`，
  `updatedAt` 退化成 `createdAt`。列表本身是零 I/O 的缓存读，不会自愈。
  现在迁移后由 `src/projection.ts` 按**新身份**重建缓存：
  先用 `sessionQuery.readSession` 取完整日志、经文档化的 `coldSnapshot` 重新折一遍并写回（最准），
  失败则把旧记录的 rows 重新打上新身份（不读日志），再失败就如实上报，由 UI 提示「打开会话一次即可恢复」。

- **日志头改写有丢事件的风险**
  旧实现假定「第一帧只含头行」，重新压缩时把帧内其余内容丢掉了。
  现在解析出第一帧完整明文，只替换第一行，其余明文原样并入同一帧后再压缩；
  同时校验头行 `id` 与格式版本，写临时文件后原子换入。
  真实日志验证：6.6 MB / 9678 帧 / 23209 行 → 帧数、后续帧字节、行数、可解析性全部保持。
  迁移前先**校验目录内全部代际日志**，任何一份不合法就在重命名前中止；
  重命名后若改写失败，先把已改写的头行改回旧 `cwd`，再回滚目录重命名 —— 不会留下「移动了一半」的会话。

- **没迁移到最新格式代际的会话无法移动**
  `locate()` 给的是当前代际路径，而目录里可能只有旧代际（`session.jsonl.zstd`）。
  现在按目录迁移，并逐个改写目录内所有代际日志的头行。

- **先摘旧工作区、再挂新工作区**：第二步失败会让会话从两边都消失。
  改为先挂后摘，失败时仍留在旧工作区可见。

- **`.dsh-client-store` 版本漂移**：客户端 `createSnapshotStore` 是构建期内联的，与宿主版本无关；
  已在 peer 声明里显式列出各版本区间。

### 周检 2026-12-27：适配 DSH 0.4.0-rc.1（破坏性）

| 项 | 结果 |
| --- | --- |
| 本机 | 0.3.0-rc.4 |
| 最新 nightly | **0.4.0-rc.1** |
| 判定 | `review-required` → **破坏性**，已适配 |

**破坏性点：`attachSession` 增加了归属检查。** 0.4.0 的 `WorkspaceEntity.attachSession` 在「另一个工作区仍持有该会话」时抛
`WorkspaceSessionOwnedError`（`WORKSPACE_SESSION_OWNED`）。本插件原先**先 attach 后 detach**，在 0.4.0 上移工作区会直接失败。
修复：新增 `src/ownership.ts` 的 `moveSessionOwnership()`——**先 `detachSession` 旧工作区，再 `attachSession` 新工作区**；
attach 失败时把会话重新 `attachSession` 回旧工作区（回滚失败也不掩盖原始错误）。这个顺序在 0.2.x/0.3.x 上同样成立。

**顺带确认**：`WorkspaceRegistry.indexHeader`（单数）在 0.4.0 被移除，只剩 `indexHeaders(headers)`；
本插件的 `reindexHeader()` 早已有 `indexHeaders([header])` 回退，无需改动。

**其余核对结果（均为增量/内部，无需改）**：`checkpointRowsForHeader`/`recordFor`/`put` 不变（仍无 `cachedSnapshot`/`coldSnapshot`）；
`readSession` 返回 `{session, inheritedEventCount, events}` 形状不变；`sandboxPolicy.resolve`（新增 `request.parent` 模式继承）、
`sandbox-local.materializeAclGrant`/`tempCapabilities`/`removeTempDir` 均在；`dsh-session` 仍无 `liveEntryFor`/`detachEntered`（0.3.0 起的既有限制）；
`SESSION_FORMAT_VERSION` 仍为 **4**。

peer 范围加一段 `|| ^0.4.0-rc.1`（8 条），lockfile 同步；13 个文件指纹已登记到 0.4.0-rc.1；
新增 `test/ownership.test.ts` 4 例（detach 先于 attach、无旧归属只 attach、attach 失败回滚、回滚失败仍报原始错）。

### 周检 2026-12-20：适配 DSH 0.3.0-rc.4（契约未变）

| 项 | 结果 |
| --- | --- |
| 本机 | 0.3.0-rc.1 |
| 最新 nightly | **0.3.0-rc.4** |
| 判定 | `review-required` → 复核后为**增量/仅注释**，无破坏性 |
| 结论 | 13 个契约文件指纹已登记到 rc.4，`check-dsh-version.mjs` 现返回 `compatible [fingerprint]` |

唯一变动的契约文件是 `dsh-session-projection-cache/lib/index.js`：整包 diff 只有 1 个 hunk，
且是文档路径注释（`proposed/` → `implemented/`）。包内其余变动为 README、`package.json` 的版本号/依赖版本、
`lib/types/index.d.ts` 与 `src/index.ts` 的同一处注释——**没有任何可执行代码或类型签名变化**。
`checkpointRowsForHeader` / `recordFor` / `put` 签名与行为均未变。

peer 范围 `… || ^0.3.0-rc.1` 已覆盖同 0.3.0 元组的 rc.4，无需放宽。

### 真机体检 2026-12-14：0.3.0-rc.1 实机发现并修复「标题显示成会话 ID」

上一轮的 0.3.0 适配只做到符号级。本机升到 0.3.0-rc.1 后实测，**暴露一个真机缺陷**：

| 项 | 现场 |
| --- | --- |
| 插件加载 | ✅ 真实客户端 `POST /api/dsh-edit-file-workspace/describe` → **200** |
| 卡片渲染 | ✅ 261 会话 / 185 已归属，19 行 + 下拉正常 |
| **标题** | ❌ 可见 19 行**全部显示会话 UUID**（0.2.2 上正常） |

根因：0.3.0 的 `checkpointRowsForHeader(header)` 返回的是**原始存储行** `{ ver, seq, val }`，而 ≤0.2.2 的 `cachedSnapshot` 已经解码成纯值。
我上一轮直接把「原始行」当「值」读，于是 `rows.title` 拿到的是 cell 对象 → `titleOf()` 判为非字符串 → 回退成 `sessionId`。
磁盘取证：`~/.dsh/storages/session_projcache/sessions/*.json` 里 40/40 条记录都有 `title` 行，形状为 `{ver,seq,val}`。

修复：`src/projection.ts` 增加 `rowValue()`，读到 cell 就取 `val`，纯值原样透传——两种形状输出同一份值映射。
离线验证（真实缓存 221 条）：解码后得到真实标题与 `lastPromptAt`，正是此前显示为 UUID 的那批会话。
新增 2 个用例钉住 cell/纯值两种形状（`pnpm check` 37 例全过）。

顺带修检测器：`~/.dsh/dsh-runtimes/dsh-primary-runtime/runtime.json` 在**就地升级后不会被刷新**（0.3.0-rc.1 安装后仍写着 `0.2.2-rc.5`），
导致 `check-dsh-version.mjs` 把本机版本报错。现在**优先读 `resources/app.asar`**（真正在跑的代码），`runtime.json` 降为回退。

### 周检 2026-12-13：适配 DSH 0.3.0-rc.1（破坏性改动，已防御性适配）

| 项 | 结果 |
| --- | --- |
| 本机 | 0.2.2-rc.5 |
| 最新 nightly | **0.3.0-rc.1**（次版本号跳变） |
| 判定 | `review-required` → 复核为**破坏性**，已适配 |

**破坏性点 1：投影缓存读法改名。** 0.3.0 移除了 `cachedSnapshot(header, keys)`（原来返回 `{ values }`）与 `coldSnapshot(...)`，
改为 `checkpointRowsForHeader(header, options)`（直接返回 rows 映射）。
适配：新增 `cachedProjectionRows(cache, header)`，**优先新名、回退旧名**；`routes.ts` 的标题读取改走它。
`coldSnapshot` 缺失时退回「重打标签」路径（同一批 rows，代价是下次打开多一次 replay）。

**破坏性点 2：会话 detach 入口移除。** 0.3.0 的 `dsh-session` 里 `liveEntryFor`/`detachEntered` **0 命中**
（`detach` 一词只剩事件快照语义）。这意味着 0.3.0 上无法安全释放日志写句柄，
所以「移动使用中的会话」会按既有第 2 道保险**明确拒绝**——不是静默失败，也不会去搬一个还被写着的文件。

**增量项（无需改）**：`sessionQuery.readSession` 多返回 `persistedEventCount`；`sandboxPolicy.resolve`/`sessionWorkspaceRoot`、
`sandbox-local.materializeAclGrant`、`WebRoute`、`SESSION_FORMAT_VERSION = 4` 全部不变。

peer 范围放宽为 `^0.2.0-rc.2 || ^0.2.1-rc.2 || ^0.2.2-rc.1 || ^0.3.0-rc.1`（8 条）。
新增 `test/projection.test.ts`（5 例）钉住两种缓存形状与优先级。

### 周检 2026-12-06：本机已升到 0.2.2-rc.5，真机复核通过

| 项 | 结果 |
| --- | --- |
| 本机 | **0.2.2-rc.5**（`D:\DeepSeek Harness`） |
| 最新 nightly | 0.2.2-rc.5 |
| 判定 | `compatible` [fingerprint] —— 无需改代码 |
| 真机证据 | `selftest`：220/220 归一化、`unreadable 0`、`artifacts.locationFromSnapshot = true`；`describe`：`ok=true`、31 工作区、220 会话、**0 条 `undefined`** |

顺带修了检测器：**0.2.2-rc.5 起 `dsh-runtimes/dsh-primary-runtime/runtime.json` 不再存在**（该目录只剩 `dependencies/`），
`check-dsh-version.mjs` 因此报 `installed: unknown`。现在多了一条回退路径：直接读 `resources/app.asar` 根 `package.json` 的 `version`
（asar = JSON 索引 + 拼接的文件体，两次 `read` 即可，不依赖运行时布局；任何解析失败都返回 `undefined`，绝不因为探测失败而让检查失败）。

### 周检 2026-11-22：适配 DSH 0.2.2-rc.5

| 项 | 结果 |
| --- | --- |
| 本机 | 0.2.2-rc.3（上一轮重启后已升级） |
| 最新 nightly | 0.2.2-rc.5 |
| 判定 | `review-required` → 复核后实为 **契约未变**（可等价按 2 处理） |
| 结论 | 0.2.2-rc.5 已升级为 `verifiedVersions`，`check-dsh-version.mjs` 现返回 `compatible [fingerprint]` |

核对方式：不整文件 diff，只比对我依赖的东西——

- **11 个既有契约文件**：rc.3 vs rc.5 **逐字节相同**（`identical=11 different=0`），故 rc.3 的符号级核对结论对 rc.5 直接成立；
- **新依赖的两个内部包**（`dsh-sandbox-local`、`dsh-sandbox-policy`）：rc.3 vs rc.5 也**逐字节相同**，且 `materializeAclGrant`(2)、`tempCapabilities`(7)、`removeTempDir`(3)、`resolve(request`(1)、`sessionWorkspaceRoot`(2) 全部仍在；
- 二者已加入 `scripts/fingerprint-dsh-compat.mjs` 的 `TRACKED`，指纹基线从 11 个文件扩到 **13** 个。

peer 范围从 `^0.2.0-rc.2 || ^0.2.1-rc.2` 放宽为 `^0.2.0-rc.2 || ^0.2.1-rc.2 || ^0.2.2-rc.1`（8 个条目）——semver 的预发布规则决定了 `^0.2.1-rc.2` **不覆盖** `0.2.2-rc.x`。

### 修复：迁移后新目录写入报「工作目录 ACL 失败」

根因（源码级）：

- `sandboxPolicy.resolve({session})` 的 `workspaceRoot` 就是 **live Session 的 `header.cwd`**（`dsh-sandbox-policy` → `sessionWorkspaceRoot`）；
- `sandbox-local` 把 workspace 根的 ACE **懒授予**并缓存：`workspaceGrants` 按根路径、`tempCapabilities` 按 `[sessionId, 根]`；
- 于是迁移后策略仍指旧根、新根没有任何 ACE，下一次写入就死在 grant 步骤。

修复（`src/sandbox.ts`）：迁移成功后立刻

1. **丢弃该会话在旧根上的私有 temp 能力**（`tempCapabilities` 命中 `[id, 旧根]` → `dispose()` + `removeTempDir()`）；standing workspace ACE 保留（它是跨会话复用缓存）；
2. **预热新根**：`materializeAclGrant(sessionId, 新根)` —— 让新根的 ACE 与私有 temp 能力在**用户还在看迁移结果时**就建好，把「之后某次莫名其妙的 ACL 失败」变成「迁移当场成功或当场报错」；
3. 失败不静默：`move.sandbox.granted === 'failed'` 会在设置卡里红字显示原因。

验证入口（新增路由 `POST /api/dsh-edit-file-workspace/sandbox-probe`，`{root, sessionId}`）：
按工具层的方式 `resolve` 策略（session.cwd = root）→ `sandbox.confine` 包住一次标记写入 → 真正 spawn → 检查文件是否落地并清理。
它走的就是迁移后会话下一次执行时那条 grant 路径，所以「探针通过」= 迁移后无需重启即可写。

另一条可复核的事实：workspace 写身份是**确定性**的（`S-1-4-x-y` = `sha256(规范根路径)` 的低 8 字节取模），可以直接用 `Get-Acl` 断言某个根到底有没有 ACE——本次实测：未跑过沙箱的根（含本插件的根）都是 `NOMATCH`。

单测：`test/sandbox.test.ts` 5 例（无提供方→skipped、无入口→skipped、正常预热并清旧能力、grant 抛错仍清旧能力、不误伤其它会话）。

### 新增：移动「使用中」的会话

此前 `ctx.sessions.get(id) !== undefined` 直接拒绝。现在改为**先交还、再移动**，三道保险：

1. **有回合在跑就拒绝**（`ctx.agents.get(id)?.status === 'running'`）——绝不打断正在执行的 turn；
2. **特性探测**：`ctx.sessions.liveEntryFor` + `detachEntered` 任一缺失 → 明确报「当前 DSH 版本不提供安全关闭会话的接口」，不硬搬；
3. **确认落空就中止并等待**：调用后轮询 `sessions.get(id)`，2s 内仍持有则报超时、不移动。

为什么这样是安全的：`detachEntered` 会 `store.delete` 并派发 `session/disposed`，而 jsonl 后端在该事件里执行 `writer.close()`（drain → flush → 释放内核租约）——文件此时才真正变冷。
随后照常：移动目录 → 改头行 `cwd` → 重建投影缓存 → 挂到目标工作区。

代价（已写进 README）：**那个已打开的页签会失效，需要重新打开**；界面上移动前会弹确认。
另外首跳 `rename` 增加了 `EBUSY/EPERM/EACCES/ENOTEMPTY` 的退回重试（120/250/400ms）——刚关掉的写者会短暂占住目录。

单测固定了三条保险的行为（`test/live.test.ts`，5 个用例：冷会话不触碰 store、running 拒绝、缺接口拒绝、正常 detach、store 不放手超时）。

### 界面（设置卡重做）

改前实测（412×560 视口，`browser_snapshot` 的盒模型）：下拉框 `width: 829px`，而右侧内容区只有 612px
——**下拉框整块溢出到卡片外**；「刷新」「修复标题/时间缓存」被挤成 53px 高的两行按钮；三列网格把标题压到约 120px。

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 下拉框 | 829px，溢出错位 | 170px，`maxWidth: 48%`，始终在卡片内 |
| 工具条 | 按钮 53px 高、文字折行 | 输入框 + 两个按钮统一 32px 高、`whiteSpace: nowrap` |
| 行布局 | 三列（标题/工作区/下拉）互相挤 | 两列：左侧标题 + 路径（各自单行省略 + `title` 悬停），右侧下拉 |
| 标题栏 | 无信息量 | 右侧显示「165 会话 · 126 已归属」统计 |
| 长列表 | 卡片被 165 行撑满整页 | 列表 `maxHeight: 400` 内部滚动 |
| 空态 | 只有 `noSessions` | 筛选无结果时显示「没有匹配的会话」 |

下拉选项也从「标题 — 完整路径」（长到把控件撑爆）收敛为工作区标题，完整路径移到 `title` 悬停提示。
功能与数据通路未变：仍是 `describe` / `move` / `repair` 三个路由，移动后仍调 `sessions.refresh()`。

### 适配（面向 DSH 后续版本，加法式）

- **优先使用快照自带的日志位置**：0.2.2-rc.1 起 `list()`/`stat()` 的快照带 `location: { kind, path }`。
  `moveSessionArtifacts` 现在接受该路径（优先级最高），**没有就回退 `locate(header)`**——
  这样同一个 bundle 在 0.2.0~0.2.1（无 `location`）和 0.2.2+（有）上都能搬会话，
  也为「某天 `locate` 被移除」提前留好退路。新增单测覆盖「后端没有 `locate`、只给 location」的场景。
- `selftest` 增加 `artifacts: { locationFromSnapshot, locate }`，直接暴露当前宿主提供哪种定位机制，
  以后升级只需看这一行就知道走的哪条路径。

### 新增

- **批量修复「旧版本留下的伤」**：`POST /api/dsh-edit-file-workspace/repair` + 设置卡工具栏按钮。
  0.3.0 之前的版本改 `cwd` 时没有重建投影缓存，这些会话的缓存行身份永远失配 ——
  表现为「未命名 + 创建时间」，且只有逐个打开才会自愈。现在一次请求按各自日志重折并写回，
  **不动机任何日志、不改归属**；实时会话跳过（它们的投影本来就是实时算的）。

  首次在真机（DSH 0.2.1-rc.2）上体检到的现状：83 个会话 / 冷会话 71 / 标题缺失 32 /
  缓存未绑定 18 —— 这批「未绑定」正是旧版本造成的。

### 变更

- 移动成功后不再强制整页刷新：客户端调用 `sessions.refresh()` 重新拉会话列表基线；
  只有拿不到 `sessions` 服务时才退回整页刷新。
- 新增只读体检路由 `GET/POST /api/dsh-edit-file-workspace/selftest`：
  报告存储层形状归一化结果、标题可用数、投影缓存绑定数/未绑定数、相关服务是否在位。
- 新增 `MoveReport`（`projection: bound | folded | retagged | unavailable | failed`），
  设置卡按结果显示绿色或红色提示并说明后果。

### 兼容性

- **DSH 0.2.0-rc.2 → 0.2.1-rc.2：本插件依赖的宿主契约逐文件哈希无变化**
  （`dsh-workspace` 的 `indexHeader`/`attachSession`、`dsh-session-persistence` 的 `list`/`stat`/`locate`、
   `dsh-session-projection-cache` 的 `cachedSnapshot`/`coldSnapshot`/身份函数、`dsh-session-query` 的 `readSession`、
   `dsh-host-webserver` 的 `register` 等；0.2.1 只有内部实现变化）。
- 新增 `scripts/check-dsh-version.mjs`（退出码 0/2/3/1）与 `docs/dsh-compat.json`（11 个契约文件指纹）。
- peer 范围：`^0.2.0-rc.2 || ^0.2.1-rc.2`。
- **0.2.2-rc.3 核对（2026-11-15，符号级，无需改码）**：本插件调用的符号全部 SAME ——
  `indexHeader`/`attachSession`/`detachSession`/`resolveByPath`、`locate`/`list`/`logPath`、`readSession`、
  `updatedAt`、`register`、`createSnapshotStore`；`SESSION_FORMAT_VERSION` 仍为 4。
  另：`dsh-client-locale` 的 `lib/client.js` 改为模块加载器格式 —— 本插件只 `import type`，且客户端 bundle 无任何
  `@deepseek-ai` 运行期 `require`，故不受影响。
- **真机（0.2.2-rc.1）**：`selftest` 显示 `artifacts.locationFromSnapshot = true` —— 上一轮「优先用快照 `location`、
  回退 `locate()`」的适配**已在新宿主上生效并在用**；同时 `projectionUnbound` 归零（164 条会话）。
- **工具修复**：`check-dsh-version.mjs` 在没有 `DSH_HOME` 的 shell 里会把本机版本读成 `unknown`（它只看了
  `DSH_HOME` 和应用目录旁的位置）。现增加 `~/.dsh` 兜底并在输出里打印实际使用的 home；
  同时新增 `reviewedVersions` / `reviews` 两级证据，判定会标注 `[fingerprint]` 或 `[symbol-review]`。
- **0.2.1-rc.5 核对（2026-11-08）**：11 个契约文件与 rc.3 **逐字节相同**，且真机已升到该版本并跑通
  `selftest`（150 条会话、`unreadable 0`、`projectionUnbound 1`）→ 插件在该版本上工作正常。
- **0.2.2-rc.1 评估（2026-11-08，未上真机）**：6 个文件有变化，但**全部是增量/内部改动**
  （快照新增 `location`、webserver 新增 resource 路由、列表改用 `summaryKeys()` 并给 `cachedSnapshot` 传可选 `keys`、
  Session 发布生命周期、两个前端包的无关改动），5 个核心契约文件逐字节相同，`SESSION_FORMAT_VERSION` 仍为 4
  → **不需要改插件代码**。详见 `docs/dsh-compat.md`。
- **0.2.1-rc.3 核对（2026-10-25）**：11 个契约文件与 rc.2 逐字节相同 → 无需改代码；
  `0.2.1-rc.3` 已被 `^0.2.1-rc.2` 这个 peer 段覆盖（semver 实测 `satisfies('0.2.1-rc.3','^0.2.1-rc.2') = true`）。
- **工具修正**：指纹表曾把 `dsh-client-ui-slots` 记为 `lib/client.js`（0.2.x 里只有 `lib/index.js`），
  导致周检误报 `review-required`；已修正并补齐三版指纹。
- **真机验证（2026-10-18）**：DSH 桌面已升级到 `0.2.1-rc.2`，本插件在该版本上实测：
  `selftest` → `listed=83 / normalized=83 / unreadable=0`；`describe` → `83 个会话、0 条 `sessionId:"undefined"``；
  `sessionQuery` / `sessionProjectionCache` / `sessionProjections` 三个服务均在场。

### 工程

- 新增宿主半边类型检查（`tsconfig.host.json`）、两组单测、`pnpm check`。
- 新增 `scripts/verify-log-rewrite.mjs`：拿真实会话日志副本验证头行改写不损坏其余内容。
- 新增 `docs/dsh-compat.md`、`docs/release.md`，补齐 README（中英）、LICENSE、`.gitignore`、`.gitattributes`。

## [0.2.0] - 2026-10-14

- 首个可用版本：设置卡 + `describe` / `move` 两个 loopback 路由，支持「移到工作区」与「移出工作区」。
