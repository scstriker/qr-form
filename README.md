# ITEIForm — 高端医疗装备征集与需求调研系统

机械工业仪器仪表综合技术经济研究所（ITEI）高端医疗装备产品征集与临床需求调研在线系统，采用单一 Cloudflare Worker（Static Assets + Hono API + Cloudflare D1 + 私有 R2 + Cloudflare Access + Rate Limiting + Cron Triggers）无服务器架构，部署域名为 `https://form.sensor-cloud.org`。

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
3. **企业侧单份可选 `<= 50 MB` 真实结构核验 ZIP 与 `5.00 GB` 项目总配额**
   - 企业侧每份提交可选上传 **1 个 `.zip` 证明材料压缩包**（上限 `50,000,000` 字节 / `50.00 MB`）：前端基于 `File.slice`、服务端基于 `XHR.send(file)` + `FixedLengthStream` 执行有界内存真实 ZIP 容器结构核验（LFH、Central Directory、EOCD / ZIP64 签名与偏移边界一致性），公开端零文件读取接口。
   - D1 单语句条件原子预留项目总附件配额（`5,000,000,000` 字节 / `5.00 GB`），三态文件生命周期（`uploading` / `ready` / `deleting`）严格防并发超额；支持 Cron 定时任务与后台手动一键回收超过 **24 小时**未绑定答卷的零引用上传文件。
4. **严格只读管理工作台与整机 / 部件 / 医院三独立工作簿导出**
   - `/admin` 实时展示 `5.00 GB` 项目附件已用、预留与剩余容量，支持有效记录/回收站切换、填报主体筛选（全部类型 / 整机企业 / 零部件企业 / 医疗机构）、关键词检索（`instr()` 匹配）、多通道二维码生成弹窗（统一首页 / 医院侧直达 / 整机直达 / 部件直达）及纯只读详情抽屉。
   - 提供三个严格隔离的独立 Excel 导出通道（动态加载 `exceljs`，全部文本字段显式设置 `@` 文本格式并净化公式前缀，多行文本开启自动换行，零合并单元格）：
     - **`导出整机侧`**：生成 `高端医疗装备产品征集表-整机侧.xlsx`（先输出 1 行整机自身，再按顺序逐行展开配套部件并重复公共列，附本侧 `附件索引` 工作表）。
     - **`导出部件侧`**：生成 `高端医疗装备产品征集表-部件侧.xlsx`（仅含独立零部件企业记录，每份提交 1 行，附本侧 `附件索引` 工作表）。
     - **`导出医院侧`**：生成 `高端医疗装备需求调研表.xlsx`（仅含医疗机构临床需求调研记录，前 13 列 `A1:M1` 与《高端医疗装备需求调研表.xlsx》原表逐字逐列一致，按“一个装备一行”自动展开并连续编号 `1..N`，第 `14~16` 列附提交编号、回执号与提交时间供审计溯源）。
   - **`打包下载附件`**：使用 `fflate` `ZipPassThrough`（零重压缩）保留企业原始 `.zip` 包本身，按 `{补零提交编号}_{单位名称}_{原文件名}` 规范命名并以 `<= 250 MB` 自动分卷下载。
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

1. **配置 Cloudflare Zero Trust Access 与 Worker Secrets**
   - 在 Cloudflare Zero Trust 创建 Self-hosted 应用保护 `form.sensor-cloud.org/admin*`（公开填报路径 `/`、`/f/*` 与 `/api/v1/*` 保持免登录访问），Allow 策略仅放行唯一管理员邮箱。
   - 通过 `npx wrangler secret put` 注入 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD`、`ADMIN_EMAIL`（勿写入 `wrangler.jsonc` 明文 `vars`）。
2. **备份生产库并应用增量迁移与发布**
   - `migrations/0002_medical_equipment_upgrade.sql` 与 `migrations/0003_hospital_demand_survey.sql` 支持在既有生产库上平滑增量升级：
   ```bash
   npx wrangler d1 export itei-form-prod --remote --output=.wrangler/backups/pre-upgrade.sql
   npm run typecheck && npm test && npm run build
   npx wrangler d1 migrations apply itei-form-prod --remote
   npx wrangler deploy
   ```
