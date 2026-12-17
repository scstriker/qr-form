# ITEIForm 企业扫码填报与实时汇总系统｜v2.0 最终实施方案

* **版本与定位**：v2.0 编码定稿版（基于 v1.1 方案与 `javahuang/SurveyKing` 调研收敛）
* **部署域名与基础设施**：`https://form.sensor-cloud.org`，纯 Cloudflare Serverless 架构（单 Worker + Static Assets + D1 + R2 + Access）
* **核心业务闭环**：管理员开启收集并下载二维码 → 企业微信扫码或电脑打开直链（默认全空白）→ 填写表单并上传 PDF/图片附件 → 实时追加写入 D1/R2 → 单一管理员在后台实时查看类卷王（SurveyKing）扁平在线汇总大表、预览附件、回收站剔除废票，并随时下载 `.xlsx` 汇总表与标准化命名的附件 `.zip` 包。

---

## 一、v1.1 → v2.0 核心架构决策与收敛对照

| 决策维度 | v1.1 原方案 | v2.0 定稿方案 |
| --- | --- | --- |
| **部署栈与外部依赖** | 单 Cloudflare Worker + Static Assets + D1 | 单 Cloudflare Worker + Static Assets + **D1（结构化答卷） + R2（PDF/图片附件）**；不引入任何外部服务器，接受未备案域名在微信内的默认外链提示页 |
| **模板管理机制** | 支持多模板多版本快照、动态分组键与重复组配置 | **有且仅有唯一固定模板，固化于代码仓库**（`shared/template.ts`），收到真实模板后一次性精确映射，无多模板切换复杂度 |
| **题型与校验边界** | 规划主从重复组、复杂聚合规则及状态对账 | **扁平表单 + 基础控件校验（必填/长度/数值范围/枚举选项） + PDF/图片附件上传**；不做声明式条件显隐，不做复杂专用校验器，不做 Excel 粘贴弹窗 |
| **重复提交与数据状态** | `company_key` 自动分组 + `included/pending/excluded/locked` 多级裁决状态机 | **仿 SurveyKing（卷王）Append-Only 扁平入库**：一次提交即一条记录，服务端不做同企判重或自动归并；仅设 `active`（有效）与 `deleted`（回收站软删除）两态 |
| **企业端初态与改错** | 提交即删草稿，改错需全表盲填 | **打开页面默认全空白**；支持 24h 本机未交草稿手动恢复、72h 已交快照同设备手动调出修改重报（重报产生新行并携带 `previous_receipt` 供管理员参考） |
| **管理端核心体验** | 仅看回执流水，停收清零待核并锁定后才允许导出 Excel；多管理员 `owner_id` 隔离 | **单一管理员（Cloudflare Access 邮箱认证）+ 卷王式实时在线扁平汇总表**；后台严格只读不可改企业单元格数据，人工数据清洗在下载后的 `.xlsx` 中完成 |

---

## 二、SurveyKing（卷王 `javahuang/SurveyKing` · MIT）模块吸收与裁剪边界

本项目采用 React + TypeScript + Ant Design 技术体系，合法吸收 `javahuang/SurveyKing`（MIT 协议）中成熟的交互范式与模块设计，同时剥离在本项目单模板场景下属于冗余负担的重型引擎：

### 2.1 引入与复刻的核心模块

1. **投放与二维码面板（投放页交互）**
   * 顶部一键切换\*\*“收集中 / 暂停收集”\*\*状态开关、配置可选自动截止时间及首屏填报公告。
   * 浏览器本地生成高清二维码 PNG（含表单标题与可复制直链 `https://form.sensor-cloud.org/f/{slug}`）。
2. **填报端容器与附件上传基础件**
   * 统一题号编排、必填红星标识、字段辅助说明；提交校验失败时自动平滑滚动并聚焦首个错误字段。
   * **附件上传卡片**：支持点击选择或拖拽上传 PDF 与图片（JPG/PNG/WebP），展示上传进度条、图片本地缩略图、PDF 文件名与体积标签、一键移除重传。
   * **回执结果页**：展示提交成功图标、唯一回执号、提交时间（北京时间）、“复制回执”及“清空本机缓存”按钮。
3. **管理端实时在线汇总工作台（数据管理页交互）**
   * **统计概览顶栏**：实时显示有效收集总份数、今日新增份数、附件占用空间、回收站份数及当前收集状态。
   * **扁平在线汇总大表**：左侧固定系统列（递增序号 `seq`、提交时间、回执号 `receipt`、关联前序回执 `previous_receipt`），中部按 `shared/template.ts` 字段顺序平铺业务列，附件列显示可点击文件标签；支持全文关键词搜索、时间排序、**自定义表头列显隐**。
   * **单行详情抽屉（Answer Drawer）**：点击任意行滑出右侧只读抽屉，完整展示该条填报内容，并支持**图片灯箱预览与 PDF 内嵌在线阅读**。
   * **软删除回收站（Recycle Bin）**：支持单选/多选测试数据或明显作废的旧重报记录移入回收站，主表与导出立即排除；支持在回收站标签页一键恢复误删记录。
   * **双通道导出器**：随时导出有效记录 `.xlsx`；随时按规范命名批量打包下载有效附件 `.zip`（支持按序号区间分卷打包以防浏览器内存溢出）。

### 2.2 明确剥离的模块

* 不引入 `@formily/*` 动态联动引擎与可视化拖拽建表器（`SurveyEditor`）。
* 不引入公开查询已交答卷接口（杜绝外部穷举窥探其他企业数据）。
* 不引入后台单元格在线编辑功能（保证服务端数据 100% 为企业原始提交凭证）。
* 不引入多租户 RBAC 账号密码系统（统一交由 Cloudflare Access 单管理员策略托管）。

---

## 三、技术栈基线与附件安全流式架构

### 3.1 技术选型基线

* **前端工程**：`React 18` + `TypeScript 5.x` + `Vite 6`
  * 构建兼容目标：`build.target: ['es2020', 'chrome90', 'safari14']`，确保政企办公内网浏览器及 iOS/Android 微信内置 WebView 稳定运行，不使用激进预览版编译器或高版本专属 CSS 特性。
* **UI 与核心工具库**：
  * `antd`（Ant Design 5.x，按需加载 Table、Drawer、Upload、Form、Modal、Alert 等组件，主题主色定制为政企深蓝 `#1f4f82`，控件圆角收敛，界面清爽克制）。
  * `zod`（前后端同构 Schema 数据校验）。
  * `exceljs`（管理端动态 `import()` 按需加载，浏览器本地合成 `.xlsx`）。
  * `fflate`（管理端动态按需加载，浏览器流式打包附件 `.zip`）。
  * `qrcode`（管理端本地生成二维码 PNG，不调外部第三方制码 API）。
* **服务端运行时**：Cloudflare Workers + `Hono` + Cloudflare D1（SQLite） + Cloudflare R2（对象存储）。

### 3.2 附件上传安全隔离设计（Cloudflare R2）

1. **流式直传与文件头魔数校验**：
   * 用户选择文件后立即触发 `POST /api/v1/files` 单文件上传（默认单文件上限 `20 MB`，单字段最大附件数由 `template.ts` 定义）。
   * Worker 检查 `Content-Length` 并读取文件头部字节校验真实魔数（Magic Bytes）：仅放行 PDF（`%PDF-`）、JPEG（`FF D8 FF`）、PNG（`89 50 4E 47`）、WebP（`RIFF....WEBP`），拒绝伪造后缀的可执行脚本。
   * 校验通过后直接将请求流写入 `env.FILES_BUCKET`（键路径：`uploads/{yyyy-mm}/{fileId}.{ext}`），并在 D1 `files` 表记录元数据，向前端返回随机 UUID `fileId`。
2. **公开端“只写不读”防滥用原则**：
   * 公开路由 `/api/v1/*` **绝不开放任何文件读取/下载接口**，彻底杜绝公开二维码被恶意当作免费匿名图床。
   * 填报人在提交前预览已选图片或 PDF 时，前端直接使用本地内存 `URL.createObjectURL(file)`。
   * 仅通过 Cloudflare Access 认证后的管理员路由 `GET /admin/api/v1/files/:fileId` 可从 R2 流式读取附件用于在线预览与打包下载。

---

## 四、数据模型与模板固化契约

### 4.1 唯一模板定义契约（`shared/template.ts`）

收到正式业务原表前，先使用覆盖全部支持题型的占位模板跑通全链路；收到正式原表后仅需替换 `shared/template.ts` 中的字段数组：

```typescript
export type FieldType =
  | 'text'       // 单行文本（企业名称、信用代码、联系人、编码等）
  | 'textarea'   // 多行长文本（简介、备注等）
  | 'number'     // 数值（支持整数/小数位数、最小值/最大值、单位后缀展示）
  | 'radio'      // 单选
  | 'checkbox'   // 多选（导出 Excel 时以顿号或分号拼接为单格文本）
  | 'select'     // 下拉单选
  | 'date'       // 日期（YYYY-MM-DD）
  | 'file';      // 附件（PDF / 图片，支持设定 maxCount 与 maxSizeMB）

export interface FieldSchema {
  id: string;              // 稳定字段英文/拼音键，如 "companyName"
  label: string;           // 题目标题
  section?: string;        // 所属分节标题（可选，用于长表单视觉分组）
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  unit?: string;           // 数值单位展示，如 "万元"、"台"
  min?: number;
  max?: number;
  precision?: number;      // 小数位数，0 表示整数
  maxLength?: number;
  options?: { label: string; value: string }[];
  accept?: ('pdf' | 'image')[];
  maxCount?: number;       // 附件最大个数，默认 1
  maxSizeMB?: number;      // 单附件最大体积，默认 20
  excelColumn: string;     // 在线汇总表与导出 Excel 的列标题
  isPrimaryLabel?: boolean;// 标记为主标识列（如企业名称），用于打包附件自动重命名
}

export interface FormTemplate {
  templateId: string;
  defaultSlug: string;
  title: string;
  subtitle: string;
  fields: FieldSchema[];
}
```

### 4.2 D1 数据库表结构（`migrations/0001_init.sql`）

```sql
-- 1. 收集全局控制单行表
CREATE TABLE IF NOT EXISTS collection_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  notice TEXT NOT NULL DEFAULT '',
  is_open INTEGER NOT NULL DEFAULT 1,
  closes_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- 2. 企业提交答卷扁平表（Append-Only，一次提交占一行）
CREATE TABLE IF NOT EXISTS submissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt TEXT NOT NULL UNIQUE,
  request_key TEXT NOT NULL UNIQUE,
  previous_receipt TEXT,
  answers_json TEXT NOT NULL,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  client_ua TEXT,
  submitted_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_submissions_status_seq ON submissions(status, seq DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_submitted_at ON submissions(submitted_at DESC);

-- 3. 附件元数据与 R2 索引表
CREATE TABLE IF NOT EXISTS files (
  file_id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  field_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  submission_seq INTEGER REFERENCES submissions(seq),
  uploaded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_files_submission_seq ON files(submission_seq);
CREATE INDEX IF NOT EXISTS idx_files_orphan ON files(submission_seq, uploaded_at);
```

---

## 五、端到端交互、防呆兜底与回退机制

### 5.1 企业填报端（`/f/:slug`）

1. **默认全空白铁律**：每次打开链接，表单所有输入框初始值一律为空白，绝不自动静默填入缓存数据，防止共用电脑串表。
2. **双层本机存储防呆提示条**：
   * **24 小时未交草稿（Draft）**：用户输入后 500ms 防抖写入 `localStorage`（键含 `templateId` 与 `slug`）。意外关闭或微信切聊天重进时，顶部展示浅蓝提示条：`检测到本机有未提交的填写草稿（保存于 XX:XX）：[恢复草稿] ｜ [丢弃]`。
   * **72 小时已交快照（Snapshot）**：提交成功后清除未交草稿，将已交答案及附件元数据写入 `last_submitted`（保留 72 小时）。重开页面时顶部展示提示条：`本机曾于 [时间] 成功提交（回执号：XXX）：[调出上次内容修改重报] ｜ [清除本机记录]`。点击调出后修改并重新提交，自动生成新 `Idempotency-Key` 并将旧回执号填入 `previousReceipt`。
3. **跨端填写辅助**：针对部分企业 PDF 附件存放在办公电脑而微信扫码在手机的场景，首屏头部提供醒目的\*\*“复制电脑端填写链接”\*\*按钮（支持一键复制或长按文本框复制）。
4. **请求级幂等防重**：点击“提交”时锁定表单载荷与随机 UUID `Idempotency-Key`。若弱网超时未收到响应，提示“网络未确认，请点击重试”，重试沿用同一 `Idempotency-Key`；服务端命中 `UNIQUE(request_key)` 直接幂等返回原回执号（HTTP 200），绝不因弱网连点产生重复行。

### 5.2 单一管理员后台（`/admin`）

1. **双重身份防线**：Cloudflare Zero Trust Access 拦截 `/admin` 与 `/admin/api/*`（仅限单一管理员邮箱验证码登录）；Worker 中间件校验 `Cf-Access-Jwt-Assertion` JWT 签名、AUD 与管理员邮箱（本地开发模式下支持环境变量显式开启 `DEV_BYPASS_ACCESS=true`）。
2. **Excel 导出防错契约**：
   * 随时可导出当前全部 `status = 'active'` 记录（按 `seq` 游标每页 200 条拉取）。
   * **单元格类型安全**：回执号、电话、统一社会信用代码、含前导零编码（如 `0012`）及所有文本字段一律强制写为字符串类型；对以 `=`、`+`、`-`、`@` 开头的字符串禁用公式解析（纯文本写入），严防丢零与 CSV/Excel 公式注入；仅 `type === 'number'` 且有值的字段写为数值单元格（未填留空，填 `0` 保 `0`）。
   * 附件列写入文件名列表，并附带管理员鉴权预览超链接 `https://form.sensor-cloud.org/admin/api/v1/files/{fileId}`。
3. **附件标准化重命名打包（ZIP）**：
   * 打包下载时自动按 `{三位补零seq}_{主标识字段净化值}_{字段标签}_{原文件名}` 重命名（例如：`005_甲企业有限公司_营业执照_scan.pdf`），同名冲突自动加序号后缀。
   * 当待打包附件总体积超过 `300 MB` 时，自动提示并支持按每 50 条记录分卷下载 `.zip`，防止浏览器标签页内存耗尽。

---

## 六、API 接口契约

| 作用域 | 方法与路径 | 请求要点 | 响应要点 |
| --- | --- | --- | --- |
| **公开** | `GET /api/v1/form/:slug` | 无 | `{ title, subtitle, notice, isOpen, closesAt, serverTime }`（若已停收或过截止点，`isOpen` 返回 `false`） |
| **公开** | `POST /api/v1/files` | `multipart/form-data`（`file`, `fieldId`, `slug`） | 校验收集开启状态、体积与魔数后写 R2 与 D1，返回 `201 { fileId, originalName, sizeBytes, mimeType }` |
| **公开** | `POST /api/v1/form/:slug/submit` | Header: `Idempotency-Key`<br>Body: `{ answers, previousReceipt? }` | Zod 严格校验字段与关联 `fileId` 存在性；首次写入返回 `201`，同键重试返回 `200`，正文均为 `{ receipt, seq, submittedAt }` |
| **管理** | `GET /admin/api/v1/overview` | Access JWT | `{ config, stats: { activeCount, todayCount, deletedCount, totalAttachmentBytes, orphanFileCount } }` |
| **管理** | `PATCH /admin/api/v1/config` | Body: `{ title?, notice?, isOpen?, closesAt? }` | 更新收集开关、公告或截止时间，返回最新 `config` |
| **管理** | `GET /admin/api/v1/submissions` | Query: `status=active\|deleted`, `q?`, `cursor?`, `limit=50\|200` | 返回分页记录列表（含关联 `files` 元数据数组）、筛选命中总数及 `nextCursor` |
| **管理** | `POST /admin/api/v1/submissions/status` | Body: `{ seqs: number[], status: 'active' \| 'deleted' }` | 批量移入回收站或从回收站恢复，返回更新行数 |
| **管理** | `GET /admin/api/v1/files/:fileId` | Access JWT（支持 `?download=1`） | 从 R2 流式返回二进制文件，附 `Content-Type`、`Content-Disposition` 与 `Cache-Control: private, no-store` |
| **管理** | `POST /admin/api/v1/files/cleanup-orphans` | Access JWT | 清理上传超 48 小时且未绑定任何 `submission_seq` 的孤儿 R2 对象与 D1 记录 |

---

## 七、Cloudflare 部署与交付清单

### 7.1 `wrangler.jsonc` 标准配置

```jsonc
{
  "name": "itei-form",
  "main": "worker/src/index.ts",
  "compatibility_date": "2026-10-20",
  "workers_dev": false,
  "preview_urls": false,
  "routes": [
    { "pattern": "form.sensor-cloud.org", "custom_domain": true }
  ],
  "assets": {
    "directory": "./dist",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*", "/admin/api/*"]
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "itei-form-prod",
      "database_id": "REPLACE_WITH_D1_DATABASE_ID",
      "migrations_dir": "migrations"
    }
  ],
  "r2_buckets": [
    {
      "binding": "FILES_BUCKET",
      "bucket_name": "itei-form-files"
    }
  ],
  "vars": {
    "CF_ACCESS_TEAM_DOMAIN": "https://REPLACE_TEAM.cloudflareaccess.com",
    "CF_ACCESS_AUD": "REPLACE_WITH_ACCESS_AUD_TAG",
    "ADMIN_EMAIL": "REPLACE_WITH_ADMIN_EMAIL"
  }
}
```

### 7.2 核心验收用例清单（Acceptance Criteria）

* **AC-01 默认空白与双缓存隔离**：提交一份数据后刷新页面，所有输入框必须为空；顶部出现 72h 快照提示条，手动点击后才回填数据，修改重交后后台变为 2 行记录且新行 `previous_receipt` 指向旧行回执。
* **AC-02 弱网幂等防重**：使用相同 `Idempotency-Key` 并发或连续发送两次提交请求，D1 `submissions` 表仅新增 1 行，两次响应返回相同 `receipt`。
* **AC-03 附件魔数拦截与只写不读**：将 `.exe` 或 `.html` 改后缀为 `.pdf` 上传必须返回 `415/400` 拒绝；未携带管理员 Access 凭证直接请求任何文件读取路径均无法获取已传文件。
* **AC-04 在线汇总表与回收站闭环**：提交后 `/admin` 在线汇总表立即可见新行，右侧抽屉可正常预览图片与 PDF；移入回收站后主表和导出的 `.xlsx` 不含该行，从回收站恢复后重新出现。
* **AC-05 Excel 类型保真与防注入**：输入含前导零文本 `0012`、超长数字信用代码及以 `=SUM(1,2)` 开头的文本，导出 `.xlsx` 用 Excel/WPS 打开后前导零不丢失、长数字不变成科学计数法、`=SUM(1,2)` 纯文本显示不触发公式求值，数值列可直接求和。
* **AC-06 停收即刻阻断**：后台关闭收集开关或到达 `closes_at` 整秒后，公开填报页显示已截止提示，绕过前端直接调用 `POST /api/v1/files` 或 `POST /api/v1/form/:slug/submit` 均返回 `410 Gone`。