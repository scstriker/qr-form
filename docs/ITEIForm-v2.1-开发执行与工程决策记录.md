# ITEIForm v2.1 开发执行与工程决策记录

## 1. 项目定位与技术基线

* **系统名称**：企业扫码填报与实时汇总在线表单系统（`ITEIForm v2.1`）

* **建设单位与目标域名**：机械工业仪器仪表综合技术经济研究所（`https://form.sensor-cloud.org`）

* **关联代码仓库**：`https://github.com/scstriker/qr-form.git`（分支 `main`）

* **运行架构**：单一 Cloudflare Worker 同时承载静态前端资源（Workers Static Assets SPA）、Hono 4 API 路由、Cloudflare D1（SQLite）、私有 R2 存储桶（`FILES_BUCKET`）与原生速率限制绑定（`UPLOAD_LIMIT` / `SUBMIT_LIMIT`）

* **前端与构建基线**：`React 18.3` + `TypeScript 5.8` + `Vite 6.4`（构建目标锁定 `['es2020', 'chrome90', 'safari14']`，兼容微信内置浏览器与 iOS Safari 14+）+ `Ant Design 5.x` + `itei-design-system` 视觉规范；管理端重型依赖（`exceljs`、`fflate`、`qrcode`）通过动态 `import()` 按需分包加载

## 2. Goal + TDD 分批并行执行记录

开发全程采用 **Goal + TDD（目标驱动 + 测试先行）** 模式，分 3 个核心研发批次独立并行派发 **15 个子任务（每批次 5 个独立子代理并行）**，并在第 4 批次完成跨平台构建收口、工程决策文档落盘与归档。开发期间严格遵守范围隔离要求，未读取 `docs/archive/` 历史过程文档与 `docs/独立审核与验收提示词.md`。

| 批次 | 并行子任务数 | 核心目标与交付模块 | 先行/配套验证套件 | Git 提交记录 | 
| ----- | ----- | ----- | ----- | ----- | 
| 批次 1 | 5 | 联网核验 Cloudflare Workers 2026 API 规范；实现 `shared/schema-types.ts`、`shared/template.ts`（8 种题型固化演示模板）、`shared/validator.ts` 同构校验；实现 `worker/src/utils/stream-upload.ts`（16 字节魔数嗅探 + `FixedLengthStream`）与 `receipt.ts`；实现 `src/admin/utils/export-core.ts`；建立 `itei-design-system` 样式基座与写实视觉素材 | `tests/validator.test.ts`（7 项）、`tests/stream-and-utils.test.ts`（6 项）、`tests/export-utils.test.ts`（3 项） | `ee5d361` | 
| 批次 2 | 5 | 实现 `migrations/0001_init.sql` 四表结构与多对多 `submission_files`；基于真实 `better-sqlite3` 构建 D1/R2/JWKS 测试桩；实现 `worker/src/middleware/access.ts` 零绕过鉴权与 `rate-limit.ts`；实现 `worker/src/routes/public.ts` 与 `admin.ts`；编写静态源码红线审计测试 | `tests/access-and-ratelimit.test.ts`（5 项）、`tests/public-routes.test.ts`（3 项）、`tests/admin-routes.test.ts`（2 项）、`tests/ac-redlines.test.ts`（4 项） | `9475b49` | 
| 批次 3 | 5 | 实现 `src/fill/` 扫码填报端（24h 草稿/72h 快照隔离存储、微信图片/PDF 双独立按钮上传、回执页）；实现 `src/admin/` 类卷王只读管理工作台（投放二维码弹窗、实时汇总表、只读详情抽屉、单工作簿双 Sheet ExcelJS 导出、`ZipPassThrough` 免压缩分包导出）；编写 `.github/workflows/deploy.yml` 与 `README.md` | `tests/frontend-and-export.test.tsx`（3 项，含 ExcelJS 二进制重解析往返、防幽灵草稿与 BFCache 重置验证） | `d1bd3ae` | 
| 批次 4 | 主控收口 | 清理跨平台 Vite/Vitest 缓存配置与符号链接 `.gitignore` 规则，消除测试异步状态更新告警，复跑全量类型检查、测试与生产构建，落盘本工程记录文档 | 全量 8 个测试文件 / 33 项测试用例零警告通过，生产构建拆包核验通过 | `docs(batch-4)` | 

## 3. 六项生产级契约与反过度设计红线兑现矩阵

| 契约 / 红线编号 | 核心技术要求 | 关键实现位置 | 核验机制与测试覆盖 | 
| ----- | ----- | ----- | ----- | 
| 必改契约 1 | R2 原始二进制流式上传，`Content-Length` 限制 `1 ~ 20,000,000` 字节，流首块前 16 字节校验 PDF/PNG/JPEG/WebP 魔数（兼容单字节/多 chunk 拼接），`FixedLengthStream` 直通 `FILES_BUCKET.put()`，零 `formData()`/`arrayBuffer()` 整包缓冲，公开端 `/api/v1/*` 零文件读取路由 | `worker/src/utils/stream-upload.ts`、`worker/src/routes/public.ts`、`src/fill/DualFileUpload.tsx` | `tests/stream-and-utils.test.ts`（含 1-byte 分片流、伪造扩展名 `.pdf` 装 EXE 拦截、70KB 大头部 JPEG 放行）、`tests/public-routes.test.ts`、`tests/ac-redlines.test.ts` | 
| 必改契约 2 | `files` 表无单外键，通过 `submission_files(submission_seq, file_id, ordinal)` 建立多对多绑定；提交先算原始请求体 SHA-256 `payload_hash` 核查 `Idempotency-Key`（停收后同键同哈希仍幂等返回 `200` 原回执，同键异哈希返回 `409`）；`env.DB.batch()` 标量子查询校验 `fileId + fieldId`，不匹配触发 `NOT NULL` 整批原子回滚 | `migrations/0001_init.sql`、`worker/src/routes/public.ts` | `tests/public-routes.test.ts`（72h 快照复用 `fileId` 新旧记录共存、停收后幂等重放回执、跨字段篡改 `fileId` 整批回滚零脏行） | 
| 必改契约 3 | Cloudflare D1 三大 SQL 陷阱免疫：批量回收站移入/恢复、当页附件查询、孤儿文件清理统一采用 `json_each(?)`（突破 100 绑定参数上限）；关键词检索采用 `instr(answers_json, ?) > 0`（突破 `LIKE` 50 字节约 16 汉字崩溃上限）；列表采用先分页查 `submissions` 主表再回挂当页附件的两步查询 | `worker/src/routes/admin.ts` | `tests/admin-routes.test.ts`（25+ 汉字长企业名精确检索、150 条记录单次批量移入回收站与恢复）、`tests/ac-redlines.test.ts` | 
| 必改契约 4 | 扫码页首次加载、提交后刷新、`pageshow`（`e.persisted === true`）后退恢复均保持输入框与附件列表 100% 空白，仅顶部提示条提供手动恢复 24h 草稿或调出 72h 快照重报；混合文件字段并排渲染独立 `accept="image/*"` 与 `accept=".pdf,application/pdf"` 双触发器；未收到服务端 HTTP `201` 与 `fileId` 前锁定总提交；提交成功瞬间 `cancel()` 500ms 草稿防抖定时器；编辑任意字段或附件立即旋转 `Idempotency-Key` | `src/fill/FillPage.tsx`、`src/fill/DualFileUpload.tsx`、`src/fill/storage.ts` | `tests/frontend-and-export.test.tsx` | 
| 必改契约 5 | 管理台严格只读（无任何修改企业答卷内容接口或编辑控件）；Excel 始终导出为单个 `.xlsx` 文件，内含 `数据汇总`（扁平一企一行、`=+-@` 前缀与控制字符后接公式符全部纯文本化防公式注入、前导零与 18 位信用代码强制文本、仅 `number` 题写数值且空值保持 `null`）与 `附件索引`（一附件一行独立下载超链接）双工作表；附件打包采用 `fflate` `ZipPassThrough` 免二次压缩，前置 `{三位序号}_{行内附件序号}_` 并按 `<= 250 MB` 自动分卷 | `src/admin/AdminPage.tsx`、`src/admin/AnswerDrawer.tsx`、`src/admin/exporters.ts`、`src/admin/utils/export-core.ts` | `tests/export-utils.test.ts`、`tests/frontend-and-export.test.tsx`（ExcelJS 二进制重加载逐格核验）、`tests/admin-routes.test.ts` | 
| 必改契约 6 | `/admin/api/*` 强制通过 `jose` 远程 JWKS 校验 `Cf-Access-Jwt-Assertion`（RS256 签名、`iss`、`aud`、`exp` 及 `payload.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase()`），生产源码零环境变量绕过分支，缺配置严格 Fail-Closed；写接口校验同源 `Origin`；附件下载响应必带 `nosniff`、`sandbox` CSP 与 `private, no-store`，且回收站内记录的附件允许管理员正常查验；`wrangler.jsonc` 关闭 `workers_dev` / `preview_urls` 并绑定双速率限制器 | `worker/src/middleware/access.ts`、`worker/src/middleware/rate-limit.ts`、`worker/src/routes/admin.ts`、`wrangler.jsonc` | `tests/access-and-ratelimit.test.ts`（含伪造签名、错误邮箱、缺省配置、跨域 `Origin` 拦截与限流 `429`）、`tests/ac-redlines.test.ts` | 
| 反过度设计红线 | 严禁添加 D1 容量硬熔断器（如满 8GB 返回 `503`）、严禁审查图片像素宽高或拦截 64KB EXIF 大图、严禁将 Excel 按 1000 行拆分为多个碎片文件、严禁引入 `@formily/*`、`pdf.js` 或冗余 `claimToken` 连坐校验 | 全局源码与 `package.json` | `tests/ac-redlines.test.ts` 自动化静态扫描全量通过 | 

## 4. 视觉素材与界面文案克制规范执行记录

1. **写实图像与机构标识应用**：

   * 提取 `itei-design-system` 官方透明底标识 `public/itei-logo.png`（`10,674 B`），严格放置于 `56px` 顶栏左侧白色 45° 斜切底块（`--slash: 24px`）内，保持原始宽高比，不拉伸、不变色。

   * 生成符合科研院所工业精密计量与传感器校准实验室场景的写实摄影横幅 `public/itei-banner.webp`（`1400×420`，`44,414 B`），仅在桌面宽屏（`>= 768px`）下以 `loading="lazy"` 呈现克制视觉锚点；在手机扫码视口（`< 768px`）下通过样式隐藏且不阻塞首屏渲染，兼顾桌面端机构庄重感与移动端弱网极速打开。

   * 全项目未引入任何未经请求的装饰性 SVG 插画或自绘图形 Logo。

2. **界面文字克制与反噪音清理**：

   * 移除所有装饰性章节编号（如 `01 / 02`、`一、/ 二、`）、凑数状态徽章、与顶栏重复的页面级副标题，以及仅复述控件表面含义的说明文案。

   * 仅保留用户完成操作所必需的字段标题、必填星号、上传格式与 `20 MB` 体积约束、收集起止状态、幂等回执编号与明确的操作反馈。

   * 全站统一采用科研院所第三人称机构用语（`本所`、`填报单位`），零 Emoji、零感叹号；所有校验与网络异常统一以 `错误：` 前缀给出可定位原因。

## 5. 自主裁定的未尽工程细节（补充决策清单）

针对需求文档中未显式规定但直接影响线上可靠性、数据一致性与微信端可用性的边界场景，作出以下 8 项自主工程决策：

1. **视觉设计系统与政企深蓝主色的分层融合及浅色主题锁定**：

   * 将 `itei-design-system` 品牌规范（顶栏 `--brand-navy: #044470`、`3px` 藏蓝 + `2px` 天蓝双底线、`0~2px` 锐利圆角、零悬浮阴影、去竖线三线表、`tabular-nums` 等宽数字）与架构方案指定的政企深蓝 `#1f4f82`（用于主操作按钮、焦点态与关键交互高亮）结合。

   * 在 `index.html` 根节点固定 `data-theme="light"`，防止企业填报人员手机开启系统深色模式时，微信内置 WebView 半自动反色导致白底表单文字对比度失真。

2. **跨页导出期间的一致性快照上界锚定（`maxSeq`）**：

   * `GET /admin/api/v1/submissions` 在游标 `cursor` 之外增加 `maxSeq` 查询参数。客户端启动 Excel 导出或附件分卷 ZIP 打包时，以首请求锁定的最大 `seq` 作为全量分页遍历上界，防止管理员导出期间恰好有新企业提交涌入导致跨页游标漂移或主表与附件索引不一致。

3. **全链路 `Asia/Shanghai`（`UTC+8`）时区确定性**：

   * Cloudflare Workers 边缘运行时默认时区为 `UTC`。为避免跨时区偏差，回执日期前缀（`F{YYMMDD}-...`）、R2 对象月度路径（`uploads/{yyyy-mm}/...`）、管理台“今日新增”自然日零点统计、截止时间设置及 Excel 导出时间列全部显式基于 `UTC+8` 偏移计算，不依赖节点或浏览器本地时区。

4. **Cloudflare Static Assets 路由穿透与 API `404` JSON 兜底**：

   * Cloudflare Static Assets 默认静态优先策略会拦截导航请求并剥离 Access 上下文。因此在 `wrangler.jsonc` 中显式配置 `run_worker_first: ["/api/*", "/admin/api/*"]`，并在 `worker/src/index.ts` 中对未匹配具体路由的 `/api/*` 与 `/admin/api/*` 直接返回 JSON `404`，杜绝错误 API 路径回退返回 `200 index.html` 造成前端 JSON 解析异常；同时在 Access 鉴权层显式拒绝不含 `email` 字段的 Service Token。

5. **`FixedLengthStream` 运行时同构兼容封装**：

   * `FixedLengthStream` 是 Cloudflare `workerd` 专有全局流构造器，标准 Node.js / Vitest 环境未内置。`worker/src/utils/stream-upload.ts` 封装了 `createFixedLengthStream`：生产环境直接调用原生 `globalThis.FixedLengthStream`，Node 测试环境回退至严格校验总字节数的 `TransformStream`（流提前截断或超出 `Content-Length` 均抛出流异常），实现生产零缓冲直通与本地单元测试同构验证。

6. **用户编辑与弱网重试的 `Idempotency-Key` 生命周期切分**：

   * 若同一表单生命周期始终复用固定幂等键，用户在服务端返回业务校验错误后修改内容再提交会误触 `409 Conflict`。因此前端设定：只要用户修改任一字段值或增删任一附件，立即旋转生成全新 `Idempotency-Key`；仅在表单内容未发生任何改动而因弱网超时/5xx 再次点击提交时保留原 `Idempotency-Key`，确保弱网重放与停收临界点重试精准拿回原回执。

7. **回收站软删除与 48 小时孤儿附件清理的引用隔离**：

   * `POST /admin/api/v1/files/cleanup-orphans` 严格以 `NOT EXISTS (SELECT 1 FROM submission_files sf WHERE sf.file_id = files.id)` 且上传超过 48 小时作为物理清理条件。移入回收站（`is_deleted = 1`）的答卷仍保留 `submission_files` 关联行，其 R2 物理附件不会被当成孤儿误删，保障管理员在回收站抽屉内随时预览/核验附件并在恢复记录后无缝还原。

8. **跨平台构建缓存与云盘同步保护**：

   * `vite.config.ts` 与 `vitest.config.ts` 不写入任何特定操作系统的绝对缓存路径，统一使用标准 `node_modules/.vite` 以同时兼容 Windows 本地开发、Linux 容器与 GitHub Actions；`.gitignore` 同时忽略目录与符号链接形态的 `node_modules`、`dist/`、`.wrangler/` 及 `.dev.vars`，防止海量依赖小文件阻塞云盘同步。

## 6. 实跑验证结果与构建产物明细

在代码仓库根目录实际执行全套验证命令，结果如下：

1. **静态类型检查（`npm run typecheck` -> `tsc --noEmit`）**：`0` 错误，`0` 警告。

2. **自动化测试套件（`npm test` -> `vitest run`）**：`8` 个测试文件共 `33` 项测试用例全部通过（不含任何 `.skip` 或 `.todo`），标准错误流 `0` 警告。

3. **生产前端打包（`npm run build` -> `tsc --noEmit && vite build`）**：1538 个模块编译通过，按扫码首屏与后台重型依赖完成分包：

| 构建产物文件 | 原始体积 | Gzip 体积 | 加载时机说明 | 
| ----- | ----- | ----- | ----- | 
| `dist/index.html` | 0.85 kB | 0.51 kB | SPA 入口，锁定 `zh-CN` 与 `data-theme="light"` | 
| `dist/assets/index-*.css` | 12.87 kB | 3.22 kB | `itei-design-system` 设计变量与响应式布局样式 | 
| `dist/assets/index-*.js` | 103.56 kB | 29.72 kB | 扫码填报首屏主逻辑与同构校验器 | 
| `dist/assets/AdminPage-*.js` | 26.81 kB | 9.36 kB | 访问 `/admin` 时懒加载的管理工作台逻辑 | 
| `dist/assets/vendor-fflate-*.js` | 5.61 kB | 2.60 kB | 管理员点击打包附件 ZIP 时动态加载 | 
| `dist/assets/vendor-qrcode-*.js` | 25.78 kB | 10.02 kB | 管理员打开投放二维码弹窗时动态加载 | 
| `dist/assets/vendor-exceljs-*.js` | 940.20 kB | 269.87 kB | 管理员点击导出汇总 Excel 时动态加载，扫码端零加载 | 
| `dist/assets/vendor-antd-*.js` | 885.36 kB | 278.70 kB | Ant Design 5 基础组件包 | 

## 7. 首次上线配置与换表维护清单

### 7.1 Cloudflare 资源初始化与部署步骤

1. 创建 D1 数据库并替换 `wrangler.jsonc` 中的 `database_id`：

   * `npx wrangler d1 create itei-form-prod`

   * `npx wrangler d1 migrations apply itei-form-prod --remote`

2. 创建私有 R2 存储桶（保持不开启 Public Access，不绑定公开自定义域名）：

   * `npx wrangler r2 bucket create itei-form-files`

3. 在 Cloudflare Zero Trust -> Access -> Applications 中为 `form.sensor-cloud.org/admin*` 创建 Self-hosted 应用（Session Duration 建议 `8h`），添加仅放行唯一管理员邮箱的 Allow 策略，获取 Team Domain 与 Application Audience (`AUD`) 标签。

4. 写入 Worker 生产环境机密变量：

   * `npx wrangler secret put ADMIN_EMAIL`

   * `npx wrangler secret put CF_ACCESS_TEAM_DOMAIN`

   * `npx wrangler secret put CF_ACCESS_AUD`

5. 在 GitHub 仓库 `scstriker/qr-form` 的 `Settings -> Secrets and variables -> Actions` 中配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`；推送 `main` 分支后，`.github/workflows/deploy.yml` 将自动依次执行 `npm ci`、`npm run typecheck`、`npm test`、`npm run build`、远端 D1 迁移与 `wrangler deploy`。

### 7.2 日后更换正式调查问卷的单文件操作规程

整套系统在路由、校验、数据库 JSON 存储、管理端汇总表与双工作表导出层均无任何业务字段名硬编码。日后切换正式业务表单时：

1. 仅编辑 `shared/template.ts` 中的 `FORM_TEMPLATE`（更新 `templateId`、`defaultSlug`、`title`、`subtitle` 与 `fields` 数组，保留至少一个文本字段标记 `isPrimaryLabel: true` 作为管理台主标识与 ZIP 文件名前缀）。

2. 若新专题启用全新的 `defaultSlug`，在远端 D1 的 `collection_config` 表插入对应 `slug` 初始配置行（或在 `migrations/` 新增一条 `INSERT OR IGNORE INTO collection_config` 迁移脚本）。

3. 运行 `npm test && npm run build` 并推送 `main` 分支，前端填报界面、前后端 Zod 同构校验、后台在线表列头及 Excel 导出列头即自动同步生效。