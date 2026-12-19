# ITEIForm 去 AI 味（De-Slop）、适老化交互重构与统一身份接入工作记录

* **创建与完成日期**：2026-12-19

* **生产基线分支 / 提交**：`main` & `codex/medical-equipment-collection` @ `59fd40b03d1e70e04181fdcf563f8369ded2c41a`（Worker `itei-form` Version `51a0a637-d825-4fae-9e11-3ffb7b4fe627`，域名 `https://form.sensor-cloud.org`）

* **重构工作分支**：`refactor/de-slop-senior-ux`

* **开发模式**：`Goal + Swarm + TDD`（目标矩阵驱动 + 3 路并行子任务契约审校与隔离原型 + 红灯先行/绿灯实现/边界重构 + 6 批次原子提交）

* **当前状态**：6 个原子批次全部完成并通过全量门禁（`tsc --noEmit` 0 错误、18 套测试文件 `108/108` 用例全绿、`vite build` 生产构建通过、全仓零明文机密泄漏、桌面端零横向滚动条）

## 一、外部开源政务设计系统与兄弟仓库检索依据

1. **日本数字厅设计系统（DADS v2.18.4, `digital-go-jp`）**

   * 排版规范（`https://design.digital.go.jp/dads/foundations/typography/`）：正文与表单控件基准字号 **`>= 16px`**，原则上**禁止 `< 14px` 字号**；字重严格收敛为 **`400`（常规）与 `700`（加粗）两档**；正文行高 `1.65`（`16px / 26px`）以降低 45–65+ 中老年专家阅读疲劳。

   * 输入框无障碍规范（`https://design.digital.go.jp/dads/components/input-text/accessibility/`）：禁止把核心合规规则仅放在随打字消失的 `placeholder` 中；CJK 中文长文本表单避免硬编码 HTML `maxlength` 属性静默截断粘贴与输入法合成文本，改用接近上限时的字数提示与明确错误反馈。

2. **英国政府设计系统（GOV.UK Design System v6.0, `alphagov/govuk-frontend`）**

   * `CHANGELOG.md` v6.0.0（`https://github.com/alphagov/govuk-frontend/blob/main/CHANGELOG.md`）：

     * PR `#6417`（Remove 14 from the type scale）：移除 `14px`（`govuk-body-xs`），确立 **`16px` 最小字号下限**（完整落地于 `AnswerDrawer`、`PublishModal` 与后台登录卡片）。

     * PR `#6646`（Update tag colours and remove borders）：去除状态标签细碎描边，改为**无边框高对比浅底色块标签**。

     * PR `#7169` & `#7021`：修复小尺寸内联单选按钮与窄输入框挤压折行——彻底废除浮层内 `size="small"` 按钮与紧凑单选。

     * PR `#7178` & `#7168`：强制输入辅助与状态文本满足显式高对比度。

     * `Date input` 结构化日期时间模式：废除跨浏览器表现不一的原生 `<input type="datetime-local">`，改用结构化北京时间日期（`type="date"`）与时间（`type="time"`）双控件 + 一键清空。

   * 表单核对与回执模式（`check-answers`、`confirmation-pages`）：核对页每个区块提供独立“修改”回跳入口并显式标注未填选填项为“未填写”；提交成功页主推凭证留存（复制 + 打印保存），将重置入口降级并强制二次确认。

3. **美国联邦网站设计系统（USWDS, `uswds/uswds`）、英国司法部后台规范（MOJ Design System）与 GitHub Primer**

   * 表格与按钮组（`https://designsystem.digital.gov/components/table/`、`button-group/`）：桌面端消除横向滚动条；避免并排堆叠多个深色主按钮；严禁将破坏性操作无确认地紧贴在常规查看动作旁。

   * 后台筛选与页签计数（`https://design-patterns.service.justice.gov.uk/patterns/filter-a-list/`、`https://primer.style/product/components/underline-nav/guidelines/`）：将记录数直接合入状态切换项（`有效记录 (N)` / `回收站 (N)`），将低频存储容量与孤儿文件清理收纳进顶栏按需气泡面板。

4. **所内统一身份体系（`scstriker/ITEINav` — `iteinav-identity` Service Binding 规范）**

   * 对照 `ITEINav/identity/src/index.ts` 与 `identity/src/auth.ts`：采用**选项 1（独立 Worker `form.sensor-cloud.org` + `IDENTITY` / `AUTH_SERVICE` 双 Service Binding）**，无需修改一行 `ITEINav` 仓库代码即可共享 `iteinav-identity` 成员库（`disableCookieCache: true` 每次直查 `AUTH_DB`，账号停用或会话吊销 0 秒实时生效），同时保持 `/`、`/?side=*` 与 50 MB `.zip` 流式直传 R2 的外部免登录公开填报能力。

## 二、全部锁定设计决策清单（第一期 Q1\~Q11 + 第二期增量需求 Q1\~Q5）

1. **全局字号/对比度/去装饰基线**：全站仅允许 `14px / 16px / 18px / 24px` 4 档字号与 `400 / 700` 2 档字重；主交互控件高度统一 `44px`（工具栏次级下限 `38px`）；输入框强边框 `#738294`（对比度 `3.93:1 >= 3:1`），辅助文字 `#435363`（对比度 `7.91:1` 达 AAA）；清零左侧装饰竖条、虚线空框与双平行空横线。

2. **管理后台去卡片化与零横向滚动 7 列表格**：删除顶部 4 张 KPI 白卡与常驻存储容量框；计数并入 `有效记录 (N)` / `回收站 (N)` + `今日新增 N`；收集状态与附件空间收拢至顶栏；工具栏单行左右对齐（搜索框 `296px` 占位符零截断）；表格收敛为桌面端**零横向滚动 7 列**，删除行内红色直删按钮，移至详情抽屉底栏与勾选批量栏并强制 `Popconfirm` 二次确认；导出统一为简洁 `导出 Excel ▾` 下拉菜单 + `打包下载附件`。

3. **后台接入 `ITEINav` 统一身份账号与唯一管理员白名单（增量需求 1）**：

   * `wrangler.jsonc` 新增 `IDENTITY`（`entrypoint: "IdentityDirectory"`）与 `AUTH_SERVICE` 双服务绑定，以及 `LOGIN_LIMIT`（`7103`，单 IP 每 60 秒 10 次防爆破限流）。

   * 登录链路（`POST /admin/api/v1/auth/login`）：管理员在 `/admin` 内置适老化登录卡片（`>= 16px`、`44px` 高、支持密码显隐切换）输入授权邮箱与密码 -> Worker 通过 `IDENTITY.getAccountByEmail` 解析出对应 `username` 与激活状态 -> 经内部 `AUTH_SERVICE` 调用 `iteinav-identity` 验密 -> **强制校验应用级唯一白名单 `ADMIN_EMAIL`（当前锁定唯一管理员 `sunzhen@instrnet.com`，其他 `ITEINav` 有效成员尝试登录将立即吊销上游临时会话并返回 `403 错误：当前账号无本系统管理后台权限`）** -> 下发同源 `HttpOnly; SameSite=Lax; Path=/`（HTTPS 下含 `__Secure-` 与 `Secure`）会话 Cookie，无缝兼容详情抽屉及导出 Excel 内的附件直链下载。

   * 双模兼容与实时停用：每次 `/admin/api/*` 请求实时调用 `IDENTITY.getAccountBySession` 校验激活状态（兼容保留 `Cf-Access-Jwt-Assertion` 校验 + `IDENTITY.getAccountByEmail` 实时封禁拦截）；顶栏展示当前登录邮箱与 `退出登录` 按钮，会话过期（`401`）在任意操作处平滑退回登录卡片；全仓零明文密码入 Git。

4. **第 1/3 步、医院侧原文保留与回执页适老化**：第 1 步三主体单行三列等高并排（未选前隐藏登记框与 `下一步`；`?side=*` 进入时锁定专属标题并折叠为切换条）；医院侧严格保留 7 个字段原始标题逐字不改，固定展示 `攻关装备 1` 卡片头，选 `暂未配置` 时隐藏 `品牌及装机年份`（提交自动清空）并将 `该装备存在哪些问题` 标为选填；第 3 步提供分节“修改”直跳，回执页主推复制与打印保存并对“重新填报”设二次确认。

5. **企业端第 2 步示例随屏滚动、动态水平视线对齐与高对比突出高亮（增量需求 2）**：

   * **吸顶防遮挡与缩放断点下探**：动态测量 `.itei-header-wrap` 吸顶总高度并写入 `--itei-sticky-top`（页眉高度 + `16px` 安全间距），根治右侧示例面板顶部被遮挡 `30px` 的缺陷（同步惠及医疗机构端）；双栏展开断点从 `1024px` 下探至 `>= 860px`，适配 Windows 笔记本 `125% / 150%` 缩放视口，确保示例面板随页面滚动始终停留在屏幕右侧。

   * **聚焦 + 滚动（Scroll-Spy）双驱动与动态水平对齐**：当光标聚焦任一输入框时精确锁定该字段；未聚焦打字而上下滚动页面时，按视口阅读焦点线自动识别当前题目并自动切换 `整机示例 / 配套部件示例`；同时计算左侧激活输入控件与右侧对应 `tr[data-guide-key] td`（示例具体内容格）的垂直坐标差，自动组合外层面板 `translateY` 位移（下移对齐）与内部滚动区 `scrollTop` + 动态底部垫高（上滚对齐），使**示例具体内容与左侧正在填写的空白框始终保持同一水平视线对齐**。

   * **高对比配对高亮与全字段补齐**：右侧激活示例行采用 `2px solid #044470` 深海蓝实线强外框 + `#e6f1f9` 浅蓝底色 + 顶部深蓝反白标签 `当前对应示例`，非激活示例行自动降噪为浅灰次级态，左侧当前填写块同步点亮 `#0b73b8` 外框与浅蓝底衬；补齐整机配套子表 `证明材料（选填）` 示例与底部 `证明材料压缩包（选填）`（`evidenceZip`）示例，做到企业端每一道空白项 100% 有具体示例对应。

## 三、WCAG 2.2 对比度与桌面端布局实测指标

### 3.1 色彩对比度数学核验（sRGB 相对亮度公式）

| 令牌 / 状态对 | 前景色 | 背景色 | 实测对比度 | WCAG 2.2 判定 | 用途 | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `--ink` | `#1a1a1a` | `#ffffff` / `#f4f7fa` | **17.40:1 / 16.19:1** | AAA（`>= 7.0:1`） | 标题、正文、表单标签、表格主文字 | 
| `--ink-muted` | `#435363` | `#ffffff` / `#f4f7fa` | **7.91:1 / 7.35:1** | AAA（`>= 7.0:1`） | 辅助说明、非激活降噪示例行、计数提示 | 
| `--ink-placeholder` | `#5b6b7a` | `#ffffff` | **5.48:1** | AA（`>= 4.5:1`） | 输入框与多行框格式范例 `placeholder` | 
| `--border-strong` | `#738294` | `#ffffff` / `#f4f7fa` | **3.93:1 / 3.65:1** | SC 1.4.11（`>= 3.0:1`） | 所有输入框、单选卡、登录卡与浮层边框 | 
| `.itei-guide-active-badge` | `#ffffff` | `#044470` | **9.82:1** | AAA（`>= 7.0:1`） | 激活示例行反白角标：`当前对应示例` | 
| `--status-active-*` | `#0f5132` | `#d1e7dd` | **7.21:1** | AAA（`>= 7.0:1`） | 无边框标签：`收集中`、`有效记录`、`医疗机构` | 
| `--status-danger-*` | `#842029` | `#f8d7da` | **7.08:1** | AAA（`>= 7.0:1`） | 无边框标签：`已暂停`、`回收站` | 
| `--status-info-*` | `#044470` | `#e6f1f9` | **8.86:1** | AAA（`>= 7.0:1`） | 激活示例行高亮底色与企业主体标签 | 

## 四、六批次 Goal + Swarm + TDD 执行与提交台账

| 批次 | Commit SHA | 先行红灯（RED）基线 | 绿灯实现（GREEN）结果 | 核心变更文件 | 
| ----- | ----- | ----- | ----- | ----- | 
| **Batch 1** | `43a2984` | `tests/de-slop-senior-ux.test.tsx` 3 项断言失败（检出违规字号/字重、低对比度边框与装饰线条） | `tsc` 0 错误，15 套测试 `83/83` 全绿 | `src/styles/itei-tokens.css`、`src/theme/antd-theme.ts`、`src/styles/app.css`、`src/components/AppShell.tsx`、`tests/*` | 
| **Batch 2** | `a776c56` | 5 项填报端交互测试红灯（双行分组卡、遮罩弹窗、下拉菜单、静默截断、删除清空相邻错误） | `tsc` 0 错误，15 套测试 `88/88` 全绿 | `shared/template.ts`、`src/fill/FillPage.tsx`、`src/fill/ZipFileUpload.tsx`、`tests/*` | 
| **Batch 3** | `5a32807` | 2 项核对与回执测试红灯（缺少分节修改回跳、打印保存入口及重置二次确认） | `tsc` 0 错误，15 套测试 `90/90` 全绿 | `src/fill/ReceiptView.tsx`、`src/fill/FillPage.tsx`、`tests/*` | 
| **Batch 4** | `b84ad9b` | 2 项管理后台与 GOV.UK v6 浮层测试红灯（KPI 卡片/容量框残留、行内红色直删、`size="small"` 与 `datetime-local`） | `tsc` 0 错误，15 套测试 `92/92` 全绿，Chromium 实测 `0px` 横向溢出 | `src/admin/AdminPage.tsx`、`src/admin/AnswerDrawer.tsx`、`src/admin/PublishModal.tsx`、`src/styles/app.css`、`tests/*` | 
| **Batch 5** | `b6ba1ab` | `admin-session-auth`（6 项）+ `admin-login-ux`（5 项）共 11 项红灯（缺少 `IDENTITY`/`AUTH_SERVICE`/`LOGIN_LIMIT`、无登录与会话路由、401 未渲染登录卡） | `tsc` 0 错误，17 套测试 `103/103` 全绿，全仓零明文密码泄漏 | `wrangler.jsonc`、`shared/schema-types.ts`、`worker/src/types.ts`、`worker/src/middleware/*`、`worker/src/routes/admin-auth.ts`、`worker/src/routes/admin.ts`、`worker/src/index.ts`、`src/admin/AdminPage.tsx`、`src/styles/app.css`、`tests/*` | 
| **Batch 6** | `c361b64` | `tests/batch6-scroll-align.test.tsx` 5 项红灯（`1024px` 断点折叠、缺 `evidence`/`evidenceZip` 示例、无徽章降噪高亮、无动态吸顶与水平对齐位移） | `tsc` 0 错误，18 套测试 `108/108` 全绿，`vite build` 生产拆包构建通过 | `shared/template.ts`、`src/fill/FillPage.tsx`、`src/styles/app.css`、`tests/batch6-scroll-align.test.tsx`、`docs/ITEIForm-去AI味与适老化重构记录.md` | 

## 五、生产上线前统一身份配置、边缘策略与备份时序规范

仓库 `.github/workflows/deploy.yml` 配置了 `on: push: branches: [main]` 自动执行远端 D1 迁移与 Worker 部署。将 `refactor/de-slop-senior-ux` 合并发布至 `main` 时，须按以下顺序执行：

1. **确认线上 `iteinav-identity` 账号与 `itei-form` 唯一管理员 Secret**：

   * 确认同 Cloudflare 账号下 `iteinav-identity` Worker 已部署且处于 `AUTH_MODE=session`，并在 `ITEINav` 成员库中确保已创建激活唯一授权账号 `sunzhen@instrnet.com`（用户名 `sunzhen`）。

   * 将 `itei-form` 的 Worker Secret `ADMIN_EMAIL` 更新为 `sunzhen@instrnet.com`（若 `ITEINav` 生产域名非默认 `https://nav.sensor-cloud.org`，同步设置 `ITEINAV_AUTH_ORIGIN`）。

   * 若采用本系统内置邮箱密码登录页直登（免二次收验证码），在 Cloudflare Zero Trust 控制台中移除或旁路旧版针对 `form.sensor-cloud.org/admin*` 的外层 Access `302` 拦截应用。

2. **先备份远端 D1，再合并推送 `main`**：

   * 先推送特性分支 `git push -u origin refactor/de-slop-senior-ux`，并在合并 `main` **之前**执行 `npx wrangler d1 export itei-form-prod --remote --output=".wrangler/backups/itei-form-prod-pre-deslop-$(Get-Date -Format yyyyMMdd-HHmmss).sql"` 校验非空快照。

   * 随后 `--ff-only` 快进合并至 `main` 并 `git push origin main` 触发 GitHub Actions 发布，最后核验公开表单 `200`、未携带会话访问 `/admin/api/v1/overview` 返回 `401`（零未授权放行）以及 `/admin` 登录页正常加载。