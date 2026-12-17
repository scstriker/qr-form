# ITEIForm v2.0 —— Coding Agent 全栈实现启动提示词

> **使用方法**：新建空项目目录（如 `mkdir itei-form && cd itei-form`），将《`ITEIForm-v2.0-架构与实施方案.md`》放入项目根目录下的 `docs/ITEIForm-v2.0-架构与实施方案.md`，然后将下方分割线内的全部提示词发送给你的 Coding Agent（Claude Code / Cursor / Codex 等）。

---

```prompt
你现在是 ITEIForm 项目的首席全栈工程师。请严格遵循项目内 `docs/ITEIForm-v2.0-架构与实施方案.md` 的全部架构约束、数据模型与验收标准，从零构建一套生产级可用的“企业扫码填报与实时汇总在线表单系统（v2.0）”。

## 一、不可逾越的架构红线（务必逐条遵守）

1. **纯 Cloudflare 单体 Serverless 部署栈**：
   - 单一 Cloudflare Worker 同时承载前端 Static Assets（SPA）、Hono 后端 API、Cloudflare D1（SQLite）和 Cloudflare R2（附件对象存储）。
   - 严禁引入外部数据库、Redis、对象存储或第三方制码/统计外链服务。
2. **技术栈基线锁定**：
   - 前端：`React 18` + `TypeScript 5.x`（禁止使用 TS 7 预览版）+ `Vite 6`（`build.target: ['es2020', 'chrome90', 'safari14']`）+ `Ant Design 5.x`（主色调定制为政企深蓝 `#1f4f82`，风格克制严谨，严禁花哨渐变或大圆角营销风）。
   - 校验与工具：前后端共用 `zod`；管理端动态按需加载 `exceljs`（导出 `.xlsx`）、`fflate`（打包附件 `.zip`）、`qrcode`（本地生成高清二维码 PNG）。
   - 后端：`hono` 运行于 Cloudflare Workers。
3. **唯一固定模板槽位设计**：
   - 有且仅有一套固化在代码仓库中的表单模板 `shared/template.ts`（不要开发可视化拖拽建表器，不要引入 `@formily/*`，不要设计多模板数据库表）。
   - 由于正式业务原表将在稍后替换接入，你现在必须在 `shared/template.ts` 中编写一份结构清晰、注释完备的【全题型演示占位模板】（覆盖 `text`、`textarea`、`number`、`radio`、`checkbox`、`select`、`date` 以及支持 PDF/图片的 `file` 题型，并将“企业全称”标记为 `isPrimaryLabel: true`），确保未来只需修改 `shared/template.ts` 一个文件即可无缝切换为真实业务表，在线汇总表列头、表单渲染、Zod 校验与 Excel 导出列全部自动由 `shared/template.ts` 驱动。
4. **扁平 Append-Only 数据模型（仿 SurveyKing 卷王数据流）**：
   - 一次提交就是 `submissions` 表中的一行扁平记录，服务端**不做**同企自动判重、**不设** `included/pending/locked` 复杂状态机，仅设 `active`（有效汇总）与 `deleted`（回收站软删除）两态。
   - **管理后台严格只读**：在 `/admin` 的实时在线汇总大表和详情抽屉中，严禁提供修改企业已填单元格内容的编辑功能（数据清洗由管理员下载 `.xlsx` 后在本地完成），后台仅允许切换收集开关/截止时间/公告、查看与搜索、预览下载附件、移入回收站与从回收站恢复。
5. **企业端防呆与附件安全**：
   - **打开默认全空白**：不论 `localStorage` 中是否有 24h 未交草稿或 72h 已交快照，打开 `/f/:slug` 时所有输入框初始必须为空，仅允许通过顶部提示条由用户主动点击恢复或调出重报（调出 72h 快照修改重报时，自动附带 `previousReceipt` 并发起新请求）。
   - **附件公开端“只写不读”**：`POST /api/v1/files` 必须校验文件大小与文件头真实魔数（Magic Bytes：仅允许 `%PDF-`、JPEG、PNG、WebP）并流式写入 R2；严禁在 `/api/v1/*` 暴露任何公开读取文件的接口（填报端本地预览一律用 `URL.createObjectURL`），仅 `/admin/api/v1/files/:fileId` 在校验管理员身份后可流式读取 R2。
6. **单一管理员鉴权**：
   - `/admin/api/*` 必须经过 Cloudflare Access JWT 验证中间件（使用 Web Crypto API 拉取并缓存 `CF_ACCESS_TEAM_DOMAIN/cdn-cgi/access/certs` 公钥验签，核对 `CF_ACCESS_AUD` 与 `ADMIN_EMAIL`）。
   - 为保证本地开发与自动化测试闭环，仅当显式设置环境变量 `DEV_BYPASS_ACCESS === 'true'` 时允许本地跳过 JWT 校验，生产默认严格拦截（配置缺失时 fail-closed 返回 401/403）。

## 二、目录结构要求

请按以下标准工程结构组织代码：
- `shared/`
  - `schema-types.ts`：字段 Schema 类型与 API DTO 类型定义
  - `template.ts`：【唯一模板固化文件】所有字段、校验属性与 Excel 列名定义
  - `validator.ts`：由 `FormTemplate` 动态构建前后端同构 Zod Schema 的纯函数
- `migrations/`
  - `0001_init.sql`：`collection_config`、`submissions`、`files` 三张表及索引，附默认 `id=1` 初始配置种子数据
- `worker/src/`
  - `index.ts`：Hono 主应用入口、统一 JSON 错误处理、`Cache-Control: no-store` 头设置
  - `middleware/access.ts`：Cloudflare Access 单管理员 JWT 验签中间件
  - `utils/magic-bytes.ts`：PDF/JPEG/PNG/WebP 二进制魔数校验与回执号生成器（时间戳前缀 + Crockford Base32 高熵随机串）
  - `routes/public.ts`：公开表单状态读取、流式附件上传 R2、带 `Idempotency-Key` 幂等提交
  - `routes/admin.ts`：概览统计、收集配置修改、分页/搜索汇总查询、回收站状态切换、R2 附件预览下载、48h 孤儿附件清理
- `src/`
  - `main.tsx`、`App.tsx`（路由：`/f/:slug` 与根路径 `/` 渲染公开填报端，`/admin` 渲染管理工作台）
  - `fill/`：企业扫码填报页（含微信/手机端单列自适应、电脑端宽屏卡片、“复制电脑端填写链接”、24h 草稿条、72h 快照重报条、受控附件上传卡片、提交回执结果页）
  - `admin/`：类卷王管理后台（含投放开关与二维码 PNG 下载弹窗、统计概览卡片、支持列显隐与搜索的扁平在线汇总大表、右侧详情及图片/PDF 内嵌预览抽屉、回收站 Tab、本地 `ExcelJS` 安全导出器、本地 `fflate` 标准化重命名分卷 ZIP 打包器）
- `tests/`
  - 使用 `vitest` 编写核心单元与集成测试
- `.github/workflows/deploy.yml`：GitHub Actions 部署流水线（`typecheck` → `test` → `build` → `wrangler d1 migrations apply --remote` → `wrangler deploy`）

## 三、开发推进步骤（采用 TDD 与里程碑自检）

请不要只输出伪代码或省略实现，按以下 4 个阶段完整编写所有源码并逐步运行命令自检：

### 阶段 1：工程初始化、共享契约与核心测试先行
1. 初始化 `package.json`、`tsconfig.json`、`vite.config.ts`、`wrangler.jsonc` 及 `.dev.vars.example`。
2. 实现 `shared/schema-types.ts`、`shared/template.ts`、`shared/validator.ts` 与 `worker/src/utils/magic-bytes.ts`。
3. 编写单元测试覆盖：Zod 同构校验（必填、数值精度与上下限、选项合法性）、PDF/PNG/JPEG/WebP 魔数识别与伪造后缀拦截、Excel 防公式注入文本净化逻辑。

### 阶段 2：Hono Worker 后端与 D1/R2 路由完整实现
1. 编写 `migrations/0001_init.sql` 并通过本地 Wrangler/Miniflare 或 SQLite 验证语法。
2. 完整实现 `worker/src/middleware/access.ts`、`routes/public.ts`、`routes/admin.ts` 与 `worker/src/index.ts`。
3. 编写接口集成测试，重点验证：
   - 相同 `Idempotency-Key` 重试只写 1 行并返回相同 `receipt`；
   - 收集开关关闭（`is_open = 0`）或已过 `closes_at` 时上传附件和提交均返回 `410`；
   - 回收站状态切换与孤儿文件清理逻辑正确；
   - 未授权请求访问 `/admin/api/*` 被 `401/403` 拒绝。

### 阶段 3：企业扫码填报前端（`src/fill/`）
1. 实现适配手机微信竖屏（字号 >= 16px 防 iOS 自动缩放，触控区 >= 44px）与桌面端浏览器的填报界面。
2. 严格落实“打开默认全空白”、500ms 防抖 24h 草稿手动恢复条、72h 快照重报条（自动带 `previousReceipt`）、`URL.createObjectURL` 本地附件预览、提交失败平滑滚动定位首错、弱网超时原 `Idempotency-Key` 重试交互。

### 阶段 4：卷王式管理后台与本地 Excel/ZIP 导出（`src/admin/`）
1. 实现二维码投放控制面板（一键停收/开收、截止时间设置、本地生成高清二维码 PNG 下载与直链复制）。
2. 实现实时扁平在线汇总大表（含“有效数据”与“回收站”双 Tab、关键词检索、列显隐配置、点击行展开右侧详情抽屉并内嵌预览 PDF 与图片）。
3. 实现 `ExcelJS` 导出模块（前导零保留、以 `=+-@` 开头字符串强制纯文本防公式注入、数值列写数字类型、附件列附管理员预览链接）与 `fflate` 附件标准化重命名打包模块（格式 `{3位序号}_{主标识字段}_{字段名}_{原文件名}`，超 300MB 支持按 50 条分卷下载）。
4. 执行完整构建与检查：`npm run typecheck`、`npm test`、`npm run build`，确保零报错，最后输出一份简明的《本地联调、Cloudflare 首次开通（D1/R2/Access）与真实模板替换指南》。

现在请开始第 1 阶段的工作，先检查环境并创建完整的工程文件。
```