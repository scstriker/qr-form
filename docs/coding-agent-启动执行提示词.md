# ITEIForm 最终版（v2.1）—— Coding Agent 全栈实现启动提示词

> **使用方法**：
>
> 1. 新建空项目目录（注意：**不要放入旧版 v1.1 文档**，防止 Agent 串入复杂的多级审批状态机），将《`ITEIForm-最终版架构与实施方案.md`》保存为 `docs/ITEIForm-最终版架构与实施方案.md`。
> 2. 将下方代码块内的完整启动提示词及**执行关键字**发送给你的 Coding Agent（Claude Code / Cursor / Codex CLI / Windsurf）。

---

## 配套快速启动关键字（可直接粘贴在会话首行）

`[MODE: TDD_FULLSTACK] [STACK: CF_WORKER_HONO_D1_R2_REACT18_ANTD5] [DATA_MODEL: APPEND_ONLY_M2M_FILES] [SECURITY: ZERO_BYPASS_CF_ACCESS_MAGIC_BYTES]`

---

```prompt
你现在是 ITEIForm 项目的首席全栈工程师。请严格依据 `docs/ITEIForm-最终版架构与实施方案.md`（v2.1 定稿版），从零完整实现“企业扫码填报与实时汇总在线表单系统”。

## 一、必须逐条兑现的架构红线与 6 项生产级技术契约

1. **纯 Cloudflare Serverless 单体架构与技术基线**：
   - 单一 Cloudflare Worker 承载 Static Assets（SPA）、Hono API、D1（SQLite）、私有 R2 与 Rate Limiting Binding。
   - 前端锁定 `React 18` + `TypeScript 5.x`（禁用 TS 7 预览版）+ `Vite 6`（`build.target: ['es2020', 'chrome90', 'safari14']`）+ `Ant Design 5.x`（政企深蓝 `#1f4f82` 主题，界面克制清爽）。
   - 管理端按需动态加载（`import()`）`exceljs`、`fflate`、`qrcode`，减小手机扫码填报页的首屏体积。

2. **唯一固化模板槽位（`shared/template.ts`）**：
   - 有且仅有一套固化在代码仓库中的表单模板，不建拖拽器、不引入 `@formily/*`、不做条件跳题。
   - 现在请先在 `shared/template.ts` 中实现一套结构清晰、注释完整的【全题型演示占位模板】（覆盖 `text`、`textarea`、`number`、`radio`、`checkbox`、`select`、`date` 及同时支持图片与 PDF 的 `file` 题型，将“企业全称”设为 `isPrimaryLabel: true`）。确保日后仅需替换 `shared/template.ts` 一个文件，表单渲染、Zod 同构校验、后台在线表列头与 Excel 导出列头即可 100% 自动同步。

3. **【必改契约 1】R2 二进制流式上传 + `FixedLengthStream` 首块魔数校验**：
   - `POST /api/v1/files` 严禁使用 `req.formData()` 或 `req.arrayBuffer()` 缓冲整包！前端必须通过 `XHR.send(file)` 直接发送原始二进制（元数据走 Header `X-Form-Slug`、`X-Field-Id`、`X-File-Name`）。
   - Worker 先核查 `collection_config` 处于开放期及 `Content-Length` 在 `1 ~ 20,000,000` 字节之间；随后读取流首块前 16 字节校验真实魔数（PDF `%PDF-`、PNG `89 50 4E 47 0D 0A 1A 0A`、JPEG `FF D8 FF`、WebP `RIFF....WEBP`），通过 `new FixedLengthStream(contentLength)` 将已读首块与剩余流直通写入 `env.FILES_BUCKET.put()`。
   - **严禁审查图片像素宽高或拦截 64KB EXIF 大图**（防止企业手机拍营业执照被误杀 `415`）；公开端 `/api/v1/*` **严禁暴露任何文件读取路由**（彻底杜绝 CVE-2026-111646 类遍历漏洞）。

4. **【必改契约 2】多对多附件关联表 `submission_files` + `env.DB.batch()` 原子幂等提交**：
   - 数据库建 `collection_config`、`submissions`、`files`、`submission_files(submission_seq, file_id, ordinal)` 四张表（严禁在 `files` 表用单外键绑定答卷，确保 72h 快照重报复用 `fileId` 时不夺走原记录附件）。
   - `POST /api/v1/form/:slug/submit` 必须先计算请求原文 SHA-256 `payload_hash` 并查询 `Idempotency-Key`：同键同哈希（即使已停收）直接幂等返回 `200` 原回执；同键异哈希返回 `409`。新键通过 `env.DB.batch()` 在同一事务内插入 `submissions` 与 `submission_files`（若 `fileId` 不存在或 `field_id` 不匹配，使子查询返回 `NULL` 触发 `NOT NULL` 约束回滚整批）。

5. **【必改契约 3】Cloudflare D1 专属 SQL 铁律（防线上报错）**：
   - **批量状态更新与批量查附件**：一律使用 `SELECT value FROM json_each(?)`，绝不拼接动态数量的 `(?,?,...)`（避开 D1 单语句 100 绑定变量上限）。
   - **中文关键词搜索**：一律使用 `instr(answers_json, ?) > 0`，绝不使用 `LIKE '%...%'`（避开 D1 `LIKE` 50 字节约 16 汉字崩溃上限）。
   - **分页查询**：先分页查 `submissions` 主表，再用 `json_each` 查本页关联附件并在内存拼装，绝不 `LEFT JOIN submission_files` 后直接 `LIMIT`。

6. **【必改契约 4】微信双上传按钮 + 默认全空白 + 防幽灵草稿**：
   - 打开 `/f/:slug`（含首次进入、提交后刷新、`pageshow.persisted` 后退返回）所有输入框和附件列表初始必须**全空白**；仅在顶部显示提示条供用户手动点击恢复 24h 草稿或调出 72h 快照修改重报（一旦用户修改任何字段或附件，立即作废旧 `Idempotency-Key`；提交成功瞬间必须 `cancel()` 未触发的 500ms 草稿防抖定时器）。
   - 当 `file` 字段同时支持 `image` 和 `pdf` 时，前端必须并排渲染**“上传图片”**（`accept="image/*"`，保留 iOS HEIC 自动转码）与**“上传 PDF / 文件”**（`accept=".pdf,application/pdf"`）两个独立按钮；XHR 进度 100% 不代表完成，必须收到 HTTP `201` 拿到 `fileId` 后才允许点击总提交。

7. **【必改契约 5】只读管理台 + 单文件双 Sheet Excel + `ZipPassThrough` 免压缩分包**：
   - `/admin` 复刻 SurveyKing（卷王）投放二维码面板、实时扁平汇总大表、右侧详情抽屉（图片 `<img>` 预览、PDF 下载查看，管理员在回收站内也可正常查验附件）、回收站软删除与恢复、48h 孤儿文件一键清理；**后台严格只读，严禁提供编辑企业答卷单元格的接口或 UI**。
   - **Excel 导出**：始终导出为**单个** `.xlsx` 文件（严禁按 1000 行拆成多个 Excel 文件）！含两个工作表：**Sheet 1 `数据汇总`**（扁平一企一行，文本/前导零/长编码强制写字符串，以 `=+-@` 开头字符串纯文本写入防公式注入，仅 `number` 题写数值类型）；**Sheet 2 `附件索引`**（每附件独占一行，含可点击绝对下载链接与 URL 文本）。
   - **ZIP 打包**：使用 `fflate` 的 `ZipPassThrough`（零压缩直通），归档文件名格式 `{三位序号}_{行内附件序号}_{净化后主标识}_{净化后原文件名}`（过滤 `/ \ : * ? " < > |` 控制字符），总大小超 `250 MB` 时自动按每卷 `<= 250 MB` 分包下载。

8. **【必改契约 6】Access 单管理员零绕过鉴权 + 安全头 + Rate Limit**：
   - `/admin/api/*` 使用 `@hono/cloudflare-access` 或 `jose` 校验 `Cf-Access-Jwt-Assertion`（核验 RS256 签名、`iss`、`aud`、`exp` 及 `payload.email.toLowerCase() === env.ADMIN_EMAIL.toLowerCase()`），写操作核验同源 `Origin`。
   - **生产源码中严禁出现 `DEV_BYPASS_ACCESS` 等任何环境变量绕过开关**（单元测试通过注入合法测试密钥对生成的测试 JWT 或 Hono 子路由测试桩验证）；未配置 Access 变量时严格 Fail-Closed 返回 `401/403`。
   - 所有附件响应必带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'; frame-ancestors 'none'`、`Cache-Control: private, no-store`。

## 二、分阶段 TDD 执行流程（请完整编写全部代码，禁止省略或留 TODO）

1. **阶段 1（契约与工具测试先行）**：初始化工程配置（`package.json`、`tsconfig.json`、`vite.config.ts`、`wrangler.jsonc`），实现 `shared/*`、`stream-upload.ts`、`receipt.ts`，用 `vitest` 测试魔数嗅探（含首块跨 chunk 边界与伪造后缀拒绝）、Zod 同构校验、ZIP 文件名净化与 Excel 单元格防公式注入逻辑。
2. **阶段 2（D1 迁移与 Hono 后端）**：编写 `migrations/0001_init.sql` 及 `worker/src/*` 全部中间件和路由。编写后端集成测试验证：流式上传、同键幂等（含停收后取回原回执与同键异文 `409`）、72h 重报复用 `fileId` 多对多共享及软删隔离、150 条记录 `json_each` 批量移入回收站、25 汉字 `instr` 搜索、Access 鉴权拦截。
3. **阶段 3（扫码填报前端 `src/fill/`）**：完成移动/桌面自适应填报页、双按钮上传卡片、草稿/快照双提示条与防抖取消机制、回执页。
4. **阶段 4（类卷王管理后台 `src/admin/` 与 CI 交付）**：完成投放面板、扁平汇总表、详情抽屉、回收站、双 Sheet `ExcelJS` 导出、`ZipPassThrough` 分包下载及 `.github/workflows/deploy.yml`。最后实跑 `npm run typecheck`、`npm test`、`npm run build` 确保全部绿灯通过，并输出简明的《Cloudflare 首次开通（D1/R2/Access/RateLimit）与正式模板替换说明》。

现在请立即开始阶段 1 的编码与测试。
```