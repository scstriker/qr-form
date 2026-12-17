# ITEIForm — 高端医疗装备产品征集与汇总系统

机械工业仪器仪表综合技术经济研究所（ITEI）高端医疗装备产品在线征集与汇总系统，采用单一 Cloudflare Worker（Static Assets + Hono API + Cloudflare D1 + 私有 R2 + Cloudflare Access + Rate Limiting + Cron Triggers）无服务器架构，部署域名为 `https://form.sensor-cloud.org`。

## 核心业务能力与生产契约

1. **单二维码、单页三步动态分流填报（`shared/template.ts`）**
   - 公开填报页按**“填报信息 → 产品信息 → 核对提交”**三步引导：
     - **整机企业（`whole`）**：填写整机主产品（短板产品 / 创新产品 + 7 项核心技术指标），并可按需添加 `0 ~ 30` 项折叠式配套部件子表单（关键零部件、关键材料、关键元器件［芯片级别］、关键试剂、关键耗材）。
     - **零部件企业（`part`）**：填写独立申报产品、所属环节、**必填配套整机**及 7 项核心技术指标。
   - 页内前后步骤切换完整保留当前输入；切换企业类型或删除已填配套项前均需二次确认；前后端共用同构 Zod 校验器（`256 KiB` JSON 载荷上限，错误自动展开并滚动聚焦至具体字段如 `subforms.1.intl`）。
2. **零本地草稿缓存与幂等提交防重**
   - 填报端不向 `localStorage` / `sessionStorage` 写入任何草稿或已交答案快照，初始化时自动清理历史遗留本地缓存；刷新页面、浏览器后退恢复（`pageshow`）及提交成功后均立即清空内存态，彻底杜绝共用设备串表。
   - 提交请求携带会话级 `Idempotency-Key` 与载荷 SHA-256 摘要，弱网超时重试原键幂等返回同一回执号。
3. **单份可选 `<= 50 MB` 真实结构核验 ZIP 与 `5.00 GB` 项目总配额**
   - 每份提交可选上传 **1 个 `.zip` 证明材料压缩包**（上限 `50,000,000` 字节 / `50.00 MB`）：前端基于 `File.slice`、服务端基于 `XHR.send(file)` + `FixedLengthStream` 执行有界内存真实 ZIP 容器结构核验（LFH、Central Directory、EOCD / ZIP64 签名与偏移边界一致性，不限制包内文件类型，拒绝空包、截断包或改后缀伪造文件），公开端零文件读取接口。
   - D1 单语句条件原子预留项目总附件配额（`5,000,000,000` 字节 / `5.00 GB`），三态文件生命周期（`uploading` / `ready` / `deleting`）严格防并发超额；当附件总配额已满时，无附件纯文本填报仍可正常提交。
   - 支持 Cron 定时任务与后台手动一键回收超过 **24 小时**未绑定答卷的零引用上传文件。
4. **严格只读管理工作台与整机/部件双独立工作簿导出**
   - `/admin` 实时展示 `5.00 GB` 项目附件已用、预留与剩余容量，支持有效记录/回收站切换、企业类型筛选（全部 / 整机企业 / 零部件企业）、长关键词检索（`instr()` 匹配）及主产品与配套部件层级只读详情抽屉（支持直接下载核验原始 `.zip`）。
   - 提供两个独立 Excel 导出通道（动态加载 `exceljs`，全部文本字段显式设置 `@` 文本格式并净化公式前缀，多行指标开启自动换行，零合并单元格）：
     - **`导出整机侧`**：生成 `高端医疗装备产品征集表-整机侧.xlsx`（先输出 1 行整机自身，再按顺序逐行展开配套部件并重复公共列，附本侧 `附件索引` 工作表）。
     - **`导出部件侧`**：生成 `高端医疗装备产品征集表-部件侧.xlsx`（仅含独立零部件企业记录，每份提交 1 行，绝不混入整机配套项，附本侧 `附件索引` 工作表）。
   - **`打包下载附件`**：使用 `fflate` `ZipPassThrough`（零重压缩）保留企业原始 `.zip` 包本身，按 `{补零提交编号}_{企业名称}_{原文件名}` 规范命名并以 `<= 250 MB` 自动分卷下载。
5. **零绕过单管理员鉴权**
   - `/admin/api/*` 强制通过 `jose` 校验 `Cf-Access-Jwt-Assertion` RS256 签名、`iss`、`aud` 与唯一 `ADMIN_EMAIL`，写操作强制核验同源 `Origin`，无任何环境变量鉴权绕过分支。

## 本地开发与验证命令

```bash
npm ci
npm run cf:migrate:local
npm run typecheck
npm test
npm run build
```

## Cloudflare 部署与增量迁移说明

### 1. 创建或核对 D1 数据库与私有 R2 存储桶

```bash
npx wrangler d1 create itei-form-prod
npx wrangler r2 bucket create itei-form-files
```

- 将 `database_id` 填入 `wrangler.jsonc` 的 `d1_databases[0].database_id`。
- 保持 `itei-form-files` R2 存储桶完全私有（关闭 `r2.dev` 公共访问）。

### 2. 配置 Cloudflare Zero Trust Access 单管理员策略

1. 在 Cloudflare Zero Trust → **Access** → **Applications** 创建 **Self-hosted** 应用，保护 `form.sensor-cloud.org/admin*`（公开填报路径 `/f/*` 与 `/api/v1/*` 保持免登录访问）。
2. 配置 **Allow** 策略仅放行唯一管理员邮箱，并将 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、`ADMIN_EMAIL` 写入 `wrangler.jsonc` 的 `vars`。

### 3. 执行数据库增量迁移与发布

`migrations/0002_medical_equipment_upgrade.sql` 支持在既有生产库上无损升级外键表结构（放宽单文件上限至 `50 MB`、新增 `status` / `expires_at` 三态配额列，完整保留既有 `slug`、收集开关与历史提交记录）：

```bash
npm run typecheck && npm test && npm run build
npx wrangler d1 migrations apply itei-form-prod --remote
npx wrangler deploy
```
