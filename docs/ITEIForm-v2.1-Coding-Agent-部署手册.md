# ITEIForm v2.1 — Coding Agent 自动化部署与运维手册

本手册面向在本地或 CI 终端执行部署任务的 **Coding Agent**（如 Claude Code、Codex CLI、Cursor Agent、Gemini CLI）。请按顺序逐步执行命令、核验输出断言，并严格遵守下述架构与安全红线。

## 1. 部署目标拓扑与不可违背的 6 条安全红线

### 1.1 目标生产拓扑

| 资源组件 | 绑定名 / 标识符 | 生产配置值 | 作用说明 |
| :--- | :--- | :--- | :--- |
| Cloudflare Worker | `name` | `itei-form` | 单体承载静态 SPA 资源与 Hono API |
| 自定义生产域名 | `routes[0].pattern` | `form.sensor-cloud.org` | 挂载于 `sensor-cloud.org` Zone 下的 Custom Domain |
| 静态前端资产 | `ASSETS` | `./dist` | `run_worker_first: ["/api/*", "/admin/api/*"]` |
| D1 数据库 | `DB` | `itei-form-prod` | SQLite 四表结构（含多对多 `submission_files`） |
| 私有 R2 存储桶 | `FILES_BUCKET` | `itei-form-files` | 仅 Worker 内部读写，严禁开启公网直连 |
| 上传速率限制 | `UPLOAD_LIMIT` | `namespace_id: "7101"` | 单 IP 每 60 秒最多 30 次文件上传 |
| 提交速率限制 | `SUBMIT_LIMIT` | `namespace_id: "7102"` | 单 IP 每 60 秒最多 15 次答卷提交 |
| Access 团队域 | `CF_ACCESS_TEAM_DOMAIN` | Worker Secret | 例如 `https://<team>.cloudflareaccess.com` |
| Access 应用受众 | `CF_ACCESS_AUD` | Worker Secret | Access 应用的 64 位十六进制 `AUD` 标签 |
| 唯一管理员邮箱 | `ADMIN_EMAIL` | Worker Secret | 允许访问 `/admin*` 的单一管理员邮箱 |

### 1.2 Coding Agent 执行红线（违反任一条立即中止部署）

1. **严禁添加任何鉴权绕过分支**：严禁在源码、配置文件或环境变量中引入任何跳过 Access 校验的开关；`tests/ac-redlines.test.ts` 会对全仓执行静态扫描，命中即阻断。
2. **严禁在 `wrangler.jsonc` 中声明明文 `"vars"` 存放鉴权参数**：`CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD` 与 `ADMIN_EMAIL` 在生产环境必须且只能通过 `wrangler secret put` 注入（本地联调写入 `.dev.vars`）。若在 `wrangler.jsonc` 中保留同名 `"vars"`，Wrangler 会报同名绑定冲突或在下次部署时用占位符覆盖线上配置。
3. **保持 `wrangler.jsonc` 为严格合法 JSON**：测试套件通过标准 `JSON.parse()` 校验 `wrangler.jsonc`，回写 `database_id` 时**严禁写入 `//` 或 `/* */` 注释，严禁留下尾随逗号**。
4. **严禁暴露 `*.workers.dev` 与预览域名**：`wrangler.jsonc` 中的 `"workers_dev": false` 与 `"preview_urls": false` 绝不可改为 `true`，防止绕过绑定在 `form.sensor-cloud.org/admin*` 上的 Cloudflare Access 边缘访问策略。
5. **严禁开放 R2 公网访问**：`itei-form-files` 存储桶严禁启用 `r2.dev` 公共子域或绑定任何公开自定义域名。
6. **幂等检查先行**：创建 D1、R2 或迁移前必须先查询远端既有列表，若同名资源已存在则直接复用其 ID，严禁重复创建空库覆盖生产数据。

## 2. 阶段 0：向用户一次性确认的输入参数

在开始改动云端资源前，先运行 `npx wrangler whoami` 检查当前终端是否已登录 Cloudflare（或已配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`）。随后检查用户是否已提供以下 3 项参数；若缺失，**一次性合并向用户索取**，不要分多轮追问：

1. `ADMIN_EMAIL`：后台唯一管理员邮箱（须与 Cloudflare Access 放行策略中的邮箱一致）。
2. `CF_ACCESS_TEAM_DOMAIN`：Cloudflare Zero Trust Team Domain（完整 URL，如 `https://your-team.cloudflareaccess.com`）。
3. `CF_ACCESS_AUD`：Cloudflare Zero Trust 中为 `form.sensor-cloud.org/admin*` 应用生成的 Application Audience (`AUD`) Tag（若用户尚未创建该 Access 应用，按第 5.1 节参数指引用户创建或通过拥有 `Access: Apps and Policies Write` 权限的 Token 调用 Cloudflare API 创建后获取）。

## 3. 阶段 1：工作目录完整性与本地门禁自检

### 3.1 检查源码树完整性（含离线归档包自动恢复）

在项目根目录首先检查核心源码文件是否存在（例如 `worker/src/index.ts`、`migrations/0001_init.sql`、`src/App.tsx`）。

- 若当前工作目录仅含基础配置文件、缺少 `worker/` 或 `src/` 目录，且同级目录存在 `ITEIForm-v2.1-full-repo-with-git.zip`：先原地解压该归档包以恢复完整源码与分批 Git 提交记录：
  - macOS / Linux / Git Bash：`unzip -o ITEIForm-v2.1-full-repo-with-git.zip -d .`
  - Windows PowerShell：`Expand-Archive -Path .\ITEIForm-v2.1-full-repo-with-git.zip -DestinationPath . -Force`
- 解压完成后确认 `git log --oneline -n 5` 可见完整分批提交历史，且不要将 `.zip` 归档包纳入 Git 提交。

### 3.2 运行工具链与全量测试门禁

依次执行以下命令，任一步骤非零退出必须先排障修复，不得跳过直接部署：

```bash
node -v
npx wrangler --version
npx wrangler whoami
npm install
npm run typecheck
npm test
npm run build
```

**通过判据**：

- Node.js 主版本 `>= 20`（推荐 `22.x`），Wrangler 主版本 `>= 4`。
- `npm run typecheck` 输出 `0` 错误。
- `npm test` 输出 `8 passed (8)` 测试文件、`33 passed (33)` 测试用例，无失败或跳过项。
- `npm run build` 成功生成 `dist/index.html` 及 `dist/assets/` 分包文件（`vendor-exceljs-*.js`、`vendor-fflate-*.js`、`vendor-qrcode-*.js`、`AdminPage-*.js` 均独立拆包）。

## 4. 阶段 2：Cloudflare D1 与私有 R2 幂等初始化

### 4.1 检索或创建 D1 数据库 `itei-form-prod`

1. 查询当前账号下已有 D1 数据库：

```bash
npx wrangler d1 list --json
```

2. 判断逻辑：
   - 若返回 JSON 数组中已存在 `"name": "itei-form-prod"`，直接读取其 `"uuid"` 字段。
   - 若不存在，执行创建命令并记录输出的 `database_id`（UUID 格式）：

```bash
npx wrangler d1 create itei-form-prod
```

3. 将获取到的真实 UUID 写入 `wrangler.jsonc` 的 `d1_databases[0].database_id`（替换 `"REPLACE_WITH_D1_DATABASE_ID"`）。修改后立即重新运行 `npm test` 确认 `tests/ac-redlines.test.ts` 对 `wrangler.jsonc` 的 `JSON.parse` 校验通过。

### 4.2 应用远端 D1 数据库迁移并核验种子行

1. 将 `migrations/` 下的 SQL 迁移应用至远端生产库：

```bash
npx wrangler d1 migrations apply itei-form-prod --remote
```

2. 执行远端只读 SQL 核验四张表及初始配置行是否就绪：

```bash
npx wrangler d1 execute itei-form-prod --remote --command "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('collection_config','submissions','files','submission_files') ORDER BY name;"
npx wrangler d1 execute itei-form-prod --remote --command "SELECT id, slug, title, is_open, closes_at FROM collection_config;"
```

**通过判据**：第一条命令返回 `collection_config`、`files`、`submission_files`、`submissions` 四张表；第二条命令返回 `id = 1`、`slug = 'instrument-survey-2026'`、`is_open = 1`。

### 4.3 检索或创建私有 R2 存储桶 `itei-form-files`

1. 查询已有 R2 存储桶列表：

```bash
npx wrangler r2 bucket list
```

2. 若输出中不包含 `itei-form-files`，执行创建：

```bash
npx wrangler r2 bucket create itei-form-files
```

3. 安全核查：确认该存储桶未绑定任何公开自定义域名且未启用 `r2.dev` 公共访问：

```bash
npx wrangler r2 bucket domain list itei-form-files
```

## 5. 阶段 3：Cloudflare Access 边缘保护与 Worker Secrets 注入

### 5.1 Cloudflare Zero Trust Access 应用配置基线

`/admin` 前端工作台与 `/admin/api/*` 管理接口均受双重保护（Cloudflare Access 边缘拦截 + Worker 内部 `worker/src/middleware/access.ts` RS256 JWKS 验签与 `ADMIN_EMAIL` 比对）。Access 自托管应用必须按以下参数配置：

| 配置项 | 标准取值 | 关键原因 |
| :--- | :--- | :--- |
| Application Type | `Self-hosted` | 保护自定义域名下的管理路径 |
| Application Name | `ITEIForm Admin` | 便于审计识别 |
| Protected Domain & Path | `form.sensor-cloud.org/admin*` | 同时覆盖 `/admin` 页面与 `/admin/api/*` 接口；**切勿**拦截根路径 `/`、`/f/*` 或 `/api/v1/*`，否则外部企业微信扫码将被迫登录 |
| Session Duration | `8 hours` | 兼顾管理员日间办公连续性与会话安全 |
| Policy Action & Rule | `Allow` -> `Emails` = `<ADMIN_EMAIL>` | 单管理员白名单放行；禁止使用无 `email` 字段的 `Service Auth` 策略访问管理 API |
| SameSite Cookie | `Lax`（默认）与 `HttpOnly: ON` | 保障点击 Excel 中附件下载超链接跳转时浏览器自动携带 `CF_Authorization` Cookie |

### 5.2 非交互式注入 Worker 生产 Secrets

为防止交互式 CLI 阻塞 Agent 终端，使用标准输入管道逐项写入 3 个加密变量（注意不要加尾随换行符，使用 `printf '%s'`）：

```bash
printf '%s' "https://你的团队名.cloudflareaccess.com" | npx wrangler secret put CF_ACCESS_TEAM_DOMAIN
printf '%s' "你的64位AUD十六进制字符串" | npx wrangler secret put CF_ACCESS_AUD
printf '%s' "管理员邮箱@example.com" | npx wrangler secret put ADMIN_EMAIL
```

> Windows PowerShell 非交互写入等价写法：
> `'https://你的团队名.cloudflareaccess.com' | npx wrangler secret put CF_ACCESS_TEAM_DOMAIN`（`wrangler/worker` 读取时会自动 `.trim()` 清理首尾空白；`worker/src/middleware/access.ts` 已内置 `.trim()` 与末尾斜杠归一化处理）。

注入后执行核验：

```bash
npx wrangler secret list
```

**通过判据**：输出列表中同时存在 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、`ADMIN_EMAIL` 三个键名。

## 6. 阶段 4：执行生产发布与 6 项线上冒烟验收

### 6.1 构建并发布至 Cloudflare

```bash
npm run build
npx wrangler deploy
```

`wrangler.jsonc` 已配置 `"custom_domain": true` 指向 `form.sensor-cloud.org`，Wrangler 会在 `sensor-cloud.org` Zone 下自动注册 Custom Domain 路由与边缘 TLS 证书。

### 6.2 部署后必跑的 6 项线上 HTTP 冒烟断言

部署返回成功后，等待 5～15 秒待边缘路由生效，依次运行以下 6 条只读/无副作用探测命令并逐项核对结果：

```bash
# 断言 1：企业扫码填报 SPA 页面免登录可达（预期 HTTP 200）
curl -sS -o /dev/null -w "1_SPA_STATUS=%{http_code}\n" "https://form.sensor-cloud.org/f/instrument-survey-2026"

# 断言 2：公开表单状态 API 穿透 Static Assets 返回 JSON（预期 HTTP 200 且含 slug 与 isOpen）
curl -sS -i "https://form.sensor-cloud.org/api/v1/form/instrument-survey-2026" | head -n 20

# 断言 3：不存在的 API 路径返回 JSON 404 而非 200 index.html（预期 HTTP 404）
curl -sS -o /dev/null -w "3_UNKNOWN_API_STATUS=%{http_code}\n" "https://form.sensor-cloud.org/api/v1/not-found-probe"

# 断言 4：公开端零文件读取接口核验（预期 HTTP 404）
curl -sS -o /dev/null -w "4_PUBLIC_FILE_READ_STATUS=%{http_code}\n" "https://form.sensor-cloud.org/api/v1/files/00000000-0000-4000-8000-000000000000"

# 断言 5：未携带 Access 凭证访问管理接口被拦截（预期 HTTP 302 跳转 cloudflareaccess.com 或 401/403，绝不可为 200）
curl -sS -o /dev/null -w "5_ADMIN_UNAUTH_STATUS=%{http_code}\n" "https://form.sensor-cloud.org/admin/api/v1/overview"

# 断言 6：流式上传首块 16 字节魔数拦截伪造文件（预期 HTTP 415）
curl -sS -o /dev/null -w "6_FAKE_PDF_MAGIC_STATUS=%{http_code}\n" \
  -X POST "https://form.sensor-cloud.org/api/v1/files" \
  -H "Content-Type: application/pdf" \
  -H "X-Form-Slug: instrument-survey-2026" \
  -H "X-Field-Id: qualificationFiles" \
  -H "X-File-Name: fake.pdf" \
  --data-binary "MZ_FAKE_EXECUTABLE_HEADER_BYTES_123456"
```

**验收放行标准**：

- `1_SPA_STATUS=200`
- 断言 2 响应头为 `HTTP/2 200`、`content-type: application/json`，响应体包含 `"slug":"instrument-survey-2026"`
- `3_UNKNOWN_API_STATUS=404`
- `4_PUBLIC_FILE_READ_STATUS=404`
- `5_ADMIN_UNAUTH_STATUS` 为 `302`（Access 边缘已生效）或 `401`/`403`（Worker 零绕过鉴权已兜底），**若出现 `200` 视为严重安全故障立即回滚**
- `6_FAKE_PDF_MAGIC_STATUS=415`（若当前已手动停收则为 `403`）

## 7. 阶段 5：配置 GitHub Actions 自动部署流水线

代码仓库已内置 `.github/workflows/deploy.yml`，在推送 `main` 分支时自动串行运行 `npm ci -> typecheck -> test -> build -> wrangler d1 migrations apply --remote -> wrangler deploy`。

### 7.1 创建最小权限 Cloudflare API Token

在 Cloudflare Dashboard -> `My Profile -> API Tokens -> Create Custom Token` 创建专用部署 Token，仅授予以下最小权限：

- `Account` -> `Workers Scripts` -> `Edit`
- `Account` -> `D1` -> `Edit`
- `Account` -> `Workers R2 Storage` -> `Edit`
- `Zone`（限定 `sensor-cloud.org`）-> `Workers Routes` -> `Edit`
- `Zone`（限定 `sensor-cloud.org`）-> `DNS` -> `Edit`

### 7.2 写入 GitHub Repository Secrets 并推送主分支

若本地已安装并登录 GitHub CLI（`gh`），可直接执行：

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo scstriker/qr-form
gh secret set CLOUDFLARE_ACCOUNT_ID --repo scstriker/qr-form
git status
git push -u origin main
```

（请确保填入真实 `database_id` 后的 `wrangler.jsonc` 已提交至 `main` 分支，否则 CI 中的 `wrangler deploy` 会因占位 `REPLACE_WITH_D1_DATABASE_ID` 失败；`database_id` 属于非机密资源标识符，可安全纳入版本库。）

## 8. 日常运维、换表与故障排障 SOP

### 8.1 更换正式调查问卷模板（单文件驱动规程）

收到正式征集表需求时，全栈业务层无需修改任何前后端路由、校验器或导出代码，仅按以下 3 步操作：

1. 编辑 `shared/template.ts` 中的 `FORM_TEMPLATE`：
   - 更新 `templateId`（如 `'itei-sensor-catalog-2027-v1'`，更新后填报端旧草稿自动按命名空间隔离，不会串表）、`defaultSlug`、`title`、`subtitle` 与 `fields`。
   - 确保代表填报单位主名称的必填文本题设置了 `isPrimaryLabel: true`（管理台主列与附件 ZIP 命名前缀自动读取该标记）。
2. 若更改了 `defaultSlug` 或默认 `title`，**严禁直接修改已执行过的 `migrations/0001_init.sql`**，应在 `migrations/` 下新建递增迁移脚本（如 `migrations/0002_switch_survey_slug.sql`）：

```sql
UPDATE collection_config
SET slug = '新的英文短横线slug',
    title = '新的正式调查表标题',
    notice = '',
    is_open = 1,
    closes_at = NULL,
    updated_at = unixepoch()
WHERE id = 1;
```

3. 若新模板调整了字段 ID，同步更新 `tests/` 中引用演示模板字段 ID 的测试样例数据，运行 `npm run typecheck && npm test && npm run build` 全绿后提交推送 `main` 分支（或直接执行 `npx wrangler d1 migrations apply itei-form-prod --remote && npx wrangler deploy`）。

### 8.2 本地全栈模拟联调

```bash
cp .dev.vars.example .dev.vars
# 按实际测试值编辑 .dev.vars（严禁把 .dev.vars 提交到 Git）
npx wrangler d1 migrations apply itei-form-prod --local
npm run build
npx wrangler dev
```

### 8.3 紧急回滚与常见故障速查

- **一键回滚至上一正常版本**：

```bash
npx wrangler deployments list
npx wrangler rollback
```

- **常见故障诊断矩阵**：

| 现象 / 报错信息 | 根因定位 | 标准处置动作 |
| :--- | :--- | :--- |
| `Binding name 'ADMIN_EMAIL' already in use` | `wrangler.jsonc` 中误加了同名 `"vars"` 与 `wrangler secret` 冲突 | 删除 `wrangler.jsonc` 中的 `"vars"` 块，仅保留 `wrangler secret` |
| 管理员已通过 Access 登录，但 `/admin` 提示 `403` | 登录邮箱与 Worker Secret `ADMIN_EMAIL` 不一致，或 `CF_ACCESS_AUD` 填错 | 运行 `npx wrangler tail` 查看拒绝原因，重新执行 `wrangler secret put ADMIN_EMAIL` 或 `CF_ACCESS_AUD` |
| `/api/v1/form/:slug` 返回 `404`（`Form not found`） | URL 中的 `:slug` 与 D1 `collection_config` 表 `id=1` 行的 `slug` 不一致 | 打开 `/admin` 点击顶部“投放二维码”获取当前生效的标准扫码链接，或通过 `wrangler d1 execute` 核查 `collection_config.slug` |
| 部署时报 `D1_ERROR: no such table: collection_config` | 尚未对远端生产库执行迁移（仅跑了 `--local`） | 执行 `npx wrangler d1 migrations apply itei-form-prod --remote` |
| 同一办公室多家企业集中调试报 `429` | 触发 `UPLOAD_LIMIT`（30 次/分）或 `SUBMIT_LIMIT`（15 次/分）单 IP 保护 | 等待 60 秒窗口自动恢复；若为大型会场同一 NAT Wi-Fi 现场集中填报，可在 `wrangler.jsonc` 适度上调 `ratelimits` 的 `limit` 后重新 `wrangler deploy` |
