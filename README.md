# ITEIForm — 高端医疗装备征集与需求调研系统

机械工业仪器仪表综合技术经济研究所（ITEI）高端医疗装备产品征集与临床需求调研在线系统部署在 `https://form.sensor-cloud.org`。Cloudflare Worker 托管静态资源与 Hono API，使用 D1、私有 R2、Rate Limiting 和 Cron Triggers，管理后台接入 ITEINav 统一身份服务。

## 核心业务能力与生产契约

1. **统一首页双通道三主体分流与 `?side` 二维码直达（`shared/template.ts`）**
   - 首页（`/` 与 `/f/instrument-survey-2026`）按**企业侧产品征集**与**医院侧需求调研**双通道清晰分流，并支持通过 `?side=hospital`、`?side=whole`、`?side=part` 生成分通道直达二维码：
     - **企业侧 · 整机企业（`whole`）**：三步流程（`填报信息 → 产品信息 → 核对提交`），填写整机主产品（短板产品 / 创新产品 + 7 项核心技术指标），并可按需添加 `0 ~ 30` 项折叠式配套部件子表单（关键零部件、关键材料、关键元器件［芯片级别］、关键试剂、关键耗材）及可选 1 个 `.zip` 证明材料包。
     - **企业侧 · 零部件企业（`part`）**：三步流程（`填报信息 → 产品信息 → 核对提交`），填写独立申报产品、所属环节、**必填配套整机**、7 项核心技术指标及可选 1 个 `.zip` 证明材料包。
     - **医院侧 · 医疗机构（`hospital`）**：三步流程（`填报信息 → 需求信息 → 核对提交`），严格对齐《高端医疗装备需求调研表.xlsx》全部 13 列原文：第 1 步登记所在单位、临床科室、专家姓名、职务职称、联系电话（兼容 11 位手机与区号-固话）；第 2 步支持填写 `1 ~ 20` 项临床攻关装备需求（需攻关装备、解决何种重大疾病、当前装备进口/国产/兼有/暂未配置、品牌及装机年份、存在问题、未来具体功能和性能要求、临床试用及推广意愿；选择“暂未配置”时品牌年份与存在问题自动转为选填）。
   - 页内前后步骤切换完整保留当前输入；切换填报主体或删除非空子项前均需二次确认，且绝不跨通道提交隐藏字段；前后端共用同构 Zod 校验器（`256 KiB` JSON 载荷上限，错误自动展开并滚动聚焦至具体字段如 `subforms.1.intl`、`demands.1.futureRequirements`）。
2. **零本地草稿缓存与幂等提交防重**
   - 填报端不向 `localStorage` / `sessionStorage` 写入任何草稿或已交答案快照，初始化时自动清理历史遗留本地缓存；刷新页面、浏览器后退恢复（`pageshow`）及提交成功后均立即清空输入内存态，彻底杜绝共用设备串表。
   - 提交请求携带会话级 `Idempotency-Key` 与载荷 SHA-256 摘要，弱网超时重试原键幂等返回同一回执号。
3. **企业侧单份可选 `<= 10 MB` 真实结构核验 ZIP 与 `5.00 GB` 项目总配额**
   - 企业侧每份提交可选上传 **1 个 `.zip` 证明材料压缩包**（新上传上限 `10,000,000` 字节 / `10.00 MB`）：前端基于 `File.slice`、服务端基于 `XHR.send(file)` + `FixedLengthStream` 执行有界内存真实 ZIP 容器结构核验（LFH、Central Directory、EOCD / ZIP64 签名与偏移边界一致性），公开端零文件读取接口。历史已绑定且大于 10 MB 的附件仍可由管理员下载。
   - 数据库迁移 `migrations/0002_medical_equipment_upgrade.sql` 仍保留历史 `size_bytes <= 50,000,000` 存储约束，避免破坏旧数据；新限制只在上传入口执行。D1 单语句条件原子预留项目总附件配额（`5,000,000,000` 字节 / `5.00 GB`），三态文件生命周期（`uploading` / `ready` / `deleting`）严格防并发超额；支持 Cron 定时任务与后台手动一键回收超过 **24 小时**未绑定答卷的零引用上传文件。后台打包下载仍按 `<= 250 MB` 分卷，与上传单文件上限相互独立。
4. **严格只读管理工作台与整机 / 部件 / 医院三独立工作簿导出**
   - `/admin` 实时展示 `5.00 GB` 项目附件已用、预留与剩余容量，支持有效记录/回收站切换、填报主体筛选（全部类型 / 整机企业 / 零部件企业 / 医疗机构）、关键词检索（`instr()` 匹配）、多通道二维码生成弹窗（统一首页 / 医院侧直达 / 整机直达 / 部件直达）及纯只读详情抽屉。
   - 提供三个严格隔离的独立 Excel 导出通道（动态加载 `exceljs`，全部文本字段显式设置 `@` 文本格式并净化公式前缀，多行文本开启自动换行，零合并单元格）：
     - **`导出整机侧`**：生成 `高端医疗装备产品征集表-整机侧.xlsx`（先输出 1 行整机自身，再按顺序逐行展开配套部件并重复公共列，附本侧 `附件索引` 工作表）。
     - **`导出部件侧`**：生成 `高端医疗装备产品征集表-部件侧.xlsx`（仅含独立零部件企业记录，每份提交 1 行，附本侧 `附件索引` 工作表）。
     - **`导出医院侧`**：生成 `高端医疗装备需求调研表.xlsx`（仅含医疗机构临床需求调研记录，前 13 列 `A1:M1` 与《高端医疗装备需求调研表.xlsx》原表逐字逐列一致，按“一个装备一行”自动展开并连续编号 `1..N`，第 `14~16` 列附提交编号、回执号与提交时间供审计溯源）。
   - **`打包下载附件`**：使用 `fflate` `ZipPassThrough`（零重压缩）保留企业原始 `.zip` 包本身，按 `{补零提交编号}_{单位名称}_{原文件名}` 规范命名并以 `<= 250 MB` 自动分卷下载。
5. **管理员邮箱白名单**
   - 在填报页点击“管理后台”打开[登录方式选择页](https://form.sensor-cloud.org/login)。两种登录方式共用管理员邮箱白名单，各自验证身份、独立退出。
   - Cloudflare Access 入口为 `/admin`，接口 `/admin/api/v1/*` 只接受 Access 身份。退出时会同时退出该团队的其他 Access 应用。
   - ITEINav 入口为 `/login/password`，使用已激活的邮箱和密码登录，成功后进入 `/manage`。接口 `/api/manage/v1/*` 只接受 ITEINav 会话。每次请求核对账号状态及白名单，写操作检查同源 Origin。退出时仅撤销本次表单会话。

## 业务文本上下标

填报第 2 步的产品名称、配套整机、企业技术指标、配套部件和医院需求文本框支持上标、下标和清除上下标。选中文字后点击对应按钮，也可先打开上标或下标再输入。基础信息和单选项保持原有控件。

首次设置格式或粘贴含有上下标标记的 HTML 时按需加载 Tiptap。支持 `<sup>`、`<sub>` 和内联 `vertical-align: super/sub`。剪贴板仅提供纯文本时，需重新选中文字设置格式。

业务字段仍为普通字符串。有格式时，`answers.scripts` 以字段路径为键，值为按起点排序且互不重叠的区间数组。每项记录 UTF-16 起点、终点（不含）和 `sup` 或 `sub`。例如在 `P额定` 中将“额定”设为下标，对应 `"whole.indicator": [[1, 3, "sub"]]`。前后端共用校验及空白处理逻辑。核对页、后台、Excel 导出和提交成功页 PDF 复用 `shared/scripts.ts` 的 `textRuns`，旧答卷无需迁移。格式数据计入现有 256 KiB 请求上限。

## 空白模板与提交后完整表单下载

选择填报主体后，填报页提供对应空白 PDF：整机企业可下载 `整机产品征集表.pdf` 与 `配套零部件征集表.pdf`，零部件企业和医疗机构各下载 1 份。模板保留原表列序、表头、分组和填写空间，不含样例值。下载不触发校验、提交或清空。

提交成功页提供“下载回执及完整表单（PDF）”。首页列出回执号、提交编号、北京时间、填报主体和单位，其后按原表横向排出本次已填内容。该下载仅保存在当前成功页内存中；刷新、关闭、重新填报或后退恢复后不可再次下载。系统不提供凭回执号公开查卷。

## 本地开发与验证命令

```bash
npm ci
npm run cf:migrate:local
npm run typecheck
npm test
npm run build
```

## Cloudflare 部署与增量迁移说明

### 配置 ITEINav 统一身份与 Worker Secrets

- 确认同账号下的 `iteinav-identity` 已部署，使用 `AUTH_MODE=session`。`IDENTITY` 绑定该服务的 `IdentityDirectory` 入口，`AUTH_SERVICE` 绑定默认入口。处于 `member_pending` 状态的账号无法使用 ITEINav 密码登录。
- 通过 `npx wrangler secret put ADMIN_EMAIL` 设置管理员邮箱，多个地址用英文逗号分隔。单个地址仍然有效，空项、通配符或格式错误会导致整份名单失效。导航站默认地址为 `https://nav.sensor-cloud.org`，仅在实际地址不同时设置 `ITEINAV_AUTH_ORIGIN`。不要把密码或密钥写入仓库。
- 保留 Cloudflare Zero Trust → Access → Applications 中覆盖 `form.sensor-cloud.org/admin*` 的应用，核对 `CF_ACCESS_TEAM_DOMAIN` 和 `CF_ACCESS_AUD`。Access Allow 策略中的邮箱应与 Worker 白名单一致。首次升级先保留单邮箱部署兼容版本，再扩充 Worker 和 Access 两份名单。回滚到单邮箱版本前先恢复单邮箱配置。

### 生产发布顺序

**推送到 `main` 或合并 PR 即触发生产发布。** 发布前先核对 [deploy.yml](.github/workflows/deploy.yml)。GitHub Actions 会运行检查、构建、应用 D1 迁移并部署 Worker 和静态资源。流水线不会自动导出迁移前备份。本地只负责备份和核验，不重复执行生产迁移或部署。

1. **推送特性分支，先备份再合并。** 本地验证通过后，在特性分支执行以下 PowerShell 命令。有数据库迁移时，核对待执行清单与本次版本一致，确认导出成功、文件非空且备份中的 `d1_migrations` 尚未记录待执行项。任一检查失败就停止发布。

   ```powershell
   git push -u origin HEAD
   if ($LASTEXITCODE -ne 0) { throw '特性分支推送失败' }
   npx wrangler d1 migrations list itei-form-prod --remote
   if ($LASTEXITCODE -ne 0) { throw '生产迁移清单查询失败' }
   ```

   ```powershell
   New-Item -ItemType Directory -Force .wrangler/backups -ErrorAction Stop | Out-Null
   $backup = ".wrangler/backups/itei-form-prod-pre-$(git rev-parse --short HEAD)-$(Get-Date -Format yyyyMMdd-HHmmss).sql"
   npx wrangler d1 export itei-form-prod --remote --output=$backup
   if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $backup -ErrorAction Stop).Length -eq 0) { throw '生产库备份失败' }
   Select-String -LiteralPath $backup -Pattern '^INSERT INTO "?d1_migrations"? '
   ```

2. **合入并推送 `main`。** 确认远端 D1 备份非空并取得发布负责人确认后，核对远端基线，使用 `--ff-only` 快进合并并推送。无法快进时停止发布，不强推。若待发布迁移发生变化，先重新核对并备份。

3. **跟踪本次提交的 GitHub Actions。** 用实际推上 `main` 的完整 SHA 查询。PR 合并时使用合并后的 SHA。若任务尚未出现，稍后重查。确认远端迁移和部署两步均成功，记录 Worker Version ID。缺少 `CLOUDFLARE_API_TOKEN` 时这两步会被跳过，即使工作流整体显示成功也要核对。

   ```powershell
   $sha = git rev-parse main  # 本地 main 已与本次发布提交对齐时使用
   $runId = gh run list --workflow deploy.yml --branch main --event push --commit $sha --limit 1 --json databaseId --jq '.[0].databaseId // empty'
   if ($LASTEXITCODE -ne 0 -or !$runId) { throw '未查到本次发布任务，请核对 SHA 后重查' }
   gh run watch $runId --exit-status
   if ($LASTEXITCODE -ne 0) { throw '请检查 GitHub Actions 日志' }
   ```

4. **核验公开页面与后台匿名访问。** 对 `https://form.sensor-cloud.org` 发起不带 Cookie 和其他凭证的 GET 请求，禁止自动跟随重定向。
   - `/api/v1/form/instrument-survey-2026` 返回 200，核对 `template.templateId`、`template.version` 和 `title` 与本次发布预期一致。
   - `/`、`/f/instrument-survey-2026?side=hospital`、`/?side=hospital`、`/?side=whole`、`/?side=part` 均返回 200 和页面 HTML。
   - 生产环境的 `/admin`、`/admin/api/v1/overview` 和 `/admin/api/v1/auth/session` 应返回 302 并跳转到本团队的 Cloudflare Access 登录页。任一匿名后台 API 返回 200，立即执行 `npx wrangler rollback`。在本地直接请求 Worker 时，两个匿名 API 应返回 401 和 JSON。

5. **验证 Access 和 ITEINav。** 生产环境使用白名单邮箱通过 Access 后，核对后台能显示收集设置、概览返回 200、`adminEmail` 匹配登录邮箱且 `authMode` 为 `access`。仅验证匿名跳转无法发现两层白名单不一致。
   不带 Access 凭证验证 ITEINav 流程。匿名请求 `/api/manage/v1/overview` 和 `/api/manage/v1/auth/session` 均须返回 401 JSON。两次 POST 均携带本站 `Origin`。不要记录密码或 Cookie，不提交表单或上传附件。
   - 向 `/api/manage/v1/auth/login` 提交管理员邮箱和密码，确认返回 200 并设置带 `HttpOnly` 的 `__Secure-iteiform_session` Cookie。
   - 携带该 Cookie 请求 `GET /api/manage/v1/overview`，确认返回 200、`adminEmail` 与登录邮箱一致、`authMode` 为 `session`。
   - 只要登录建立了会话，即使中途核验失败，也要携带该 Cookie 请求 `POST /api/manage/v1/auth/logout`。确认退出成功，使用旧 Cookie 再次请求会话接口应返回 401。
