# ITEIForm（v2.1）— 企业扫码填报与实时汇总在线表单系统

机械工业仪器仪表综合技术经济研究所（ITEI）在线征集与实时汇总系统，采用单一 Cloudflare Worker（Static Assets + Hono API + Cloudflare D1 + 私有 R2 + Cloudflare Access + Rate Limiting）无服务器架构，部署域名为 `https://form.sensor-cloud.org`。

## 核心能力与生产契约

1. **唯一固化模板（`shared/template.ts`）**：单文件驱动填报页渲染、前后端同构 Zod 校验、管理后台扁平大表列头、双 Sheet Excel 列头及附件 ZIP 自动重命名。
2. **微信双按钮二进制流式上传（`FixedLengthStream`）**：图片（`accept="image/*"`）与 PDF（`accept=".pdf,application/pdf"`）双按钮独立触发，前端 `XHR.send(file)` 直传原始二进制流，Worker 首块 16 字节魔数核验通过后直写私有 R2，公开端零文件读取路由。
3. **默认全空白与本机双缓存防呆**：首屏及微信后退返回（`pageshow.persisted`）均保持 100% 空白；支持 24 小时未交草稿手动恢复（提交成功即时 `.cancel()` 防抖定时器）与 72 小时已交快照同设备手动调出重报（`submission_files` 多对多关联无损复用已传附件）。
4. **只读管理工作台与双通道本地导出**：`/admin` 懒加载隔离 `exceljs`、`fflate`、`qrcode`；D1 查询全量采用 `instr()` 与 `json_each()`；导出单个双工作表 `.xlsx`（`数据汇总` + `附件索引`）与 `ZipPassThrough` 免重压缩 `<= 250 MB` 自动分卷 `.zip`。
5. **零绕过单管理员鉴权**：`/admin/api/*` 强制通过 `jose` 校验 `Cf-Access-Jwt-Assertion` RS256 签名、`iss`、`aud` 与唯一 `ADMIN_EMAIL`，写接口强制校验同源 `Origin`，无任何环境变量鉴权绕过分支。

## 本地开发与验证命令

```bash
npm ci
npm run typecheck
npm test
npm run build
```

## Cloudflare 首次开通（D1 / R2 / Access / RateLimit）与正式模板替换说明

### 1. 开通 D1 数据库与私有 R2 存储桶

```bash
npx wrangler d1 create itei-form-prod
npx wrangler r2 bucket create itei-form-files
```

- 将终端返回的 `database_id` 填入 `wrangler.jsonc` 的 `d1_databases[0].database_id`。
- 保持 `itei-form-files` R2 桶为完全私有（禁止开启 `r2.dev` 公共访问）。

### 2. 配置 Cloudflare Zero Trust Access 单管理员策略

1. 在 Cloudflare Zero Trust -> **Access** -> **Applications** 新建 **Self-hosted** 应用：
   - Application domain：`form.sensor-cloud.org`，Path：`admin*`（覆盖 `/admin` 与 `/admin/api/*`，保持公开扫码端 `/f/*` 与 `/api/v1/*` 免登录直达）。
2. 添加 **Allow** 策略，Include 选择 **Emails** 并填入唯一管理员邮箱。
3. 将 Team Domain（`https://<team>.cloudflareaccess.com`，末尾不带 `/`）、Application Audience（AUD）Tag 与管理员邮箱填入 `wrangler.jsonc` 的 `vars`。

### 3. 核对 Rate Limiting 绑定并首次发布

`wrangler.jsonc` 已配置 `UPLOAD_LIMIT`（`namespace_id: "7101"`，30 次/60 秒）与 `SUBMIT_LIMIT`（`namespace_id: "7102"`，15 次/60 秒）。执行首次远程迁移与部署：

```bash
npx wrangler d1 migrations apply itei-form-prod --remote
npx wrangler deploy
```

### 4. 替换正式业务征集模板（`shared/template.ts`）

1. 修改 `shared/template.ts` 中的 `FORM_TEMPLATE`（建议同步更新 `templateId` 与 `defaultSlug`，并将“企业全称”字段标记为 `isPrimaryLabel: true`；需保留前导零或超 15 位的编码使用 `type: 'text'`，算术指标使用 `type: 'number'`）。
2. 若线上 D1 已初始化过旧 `slug`，执行一次配置同步：

```bash
npx wrangler d1 execute itei-form-prod --remote --command \
  "UPDATE collection_config SET slug = '新defaultSlug', title = '新表单标题', updated_at = unixepoch() WHERE id = 1;"
```

3. 执行 `npm run typecheck && npm test && npm run build` 验证通过后运行 `npx wrangler deploy`。
