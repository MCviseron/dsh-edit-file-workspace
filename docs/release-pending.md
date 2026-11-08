# 发布状态（归档说明）

**npm 发布不在本项目的工作范围内，也不再作为待办追踪。**
本文件只保留历史结论与技术细节，供以后真要用时查阅；任何自动化任务都不会读它、也不会为此询问。

## 当前状态

| 项 | 状态 |
| --- | --- |
| 代码 / 构建 / 单测 | ✅ `pnpm check` 全绿 |
| git | ✅ `main` 已推送 GitHub |
| npm 包名 `dsh-edit-file-workspace` | 未被占用（registry 404） |
| npm 发布 | ❌ 按用户要求：**不发布**，也不打 tag |

历史原因（仅记录）：2026-10 期间 npm 账号 `mcviseron` 因用恢复码登录被临时停用 72 小时，
之后本地 npm 凭据失效（`npm whoami` 返回 401）。此后用户明确要求不再发布、不再询问。

## 万一以后要发布（仅供参考，不是待办）

1. `npm login --registry=https://registry.npmjs.org`；
2. 首次发布必须手工：`npm publish --access public --registry=https://registry.npmjs.org --otp=<动态码>`
   （不带 `--otp` 会被 npm 的 staged publishing 挡成 `0.0.0-stage` 占位版）；
3. 之后可配 trusted publisher（`MCviseron` / `dsh-edit-file-workspace` / `publish.yml`，勾选允许发布与 dist-tag）走 `.github/workflows/publish.yml`；
4. 国内镜像同步：`curl.exe -X PUT "https://registry.npmmirror.com/-/package/dsh-edit-file-workspace/syncs"`；
5. 校验：`npm view dsh-edit-file-workspace version dist.tarball --registry=https://registry.npmjs.org`。
