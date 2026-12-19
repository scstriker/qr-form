# ITEIForm 去 AI 味（De-Slop）与适老化交互重构工作记录

* **创建与完成日期**：2026-12-19

* **生产基线分支 / 提交**：`main` & `codex/medical-equipment-collection` @ `59fd40b03d1e70e04181fdcf563f8369ded2c41a`（Worker `itei-form` Version `51a0a637-d825-4fae-9e11-3ffb7b4fe627`，域名 `https://form.sensor-cloud.org`）

* **重构工作分支**：`refactor/de-slop-senior-ux`

* **开发模式**：`Goal + Swarm + TDD`（目标矩阵驱动 + 3 路并行子任务契约审校 + 红灯先行/绿灯实现/实机视觉重构 + 4 批次原子提交）

* **当前状态**：4 个原子批次全部完成并通过全量门禁（`tsc --noEmit` 0 错误、15 套测试文件 92/92 用例全绿、`vite build` 生产构建通过、Chromium 1440px/1280px 实机渲染零横向滚动条）

## 一、外部开源与政务设计系统检索依据

1. **日本数字厅设计系统（DADS v2.18.4, `digital-go-jp`）**

   * 排版规范（`https://design.digital.go.jp/dads/foundations/typography/`）：正文与表单控件基准字号 **`>= 16px`**，原则上**禁止 `< 14px` 字号**；字重严格收敛为 **`400`（常规）与 `700`（加粗）两档**；正文行高 `1.65`（`16px / 26px`）以降低 45–65+ 中老年专家阅读疲劳。

   * 输入框无障碍规范（`https://design.digital.go.jp/dads/components/input-text/accessibility/`）：禁止把核心合规规则仅放在随打字消失的 `placeholder` 中；CJK 中文长文本表单避免硬编码 HTML `maxlength` 属性静默截断粘贴与输入法合成文本，改用接近上限时的字数提示与明确错误反馈。

2. **英国政府设计系统（GOV.UK Design System v6.0, `alphagov/govuk-frontend`）**

   * `CHANGELOG.md` v6.0.0（`https://github.com/alphagov/govuk-frontend/blob/main/CHANGELOG.md`）：

     * PR `#6417`（Remove 14 from the type scale）：移除 `14px`（`govuk-body-xs`），确立 **`16px` 最小字号下限**（完整落地于 `AnswerDrawer` 与 `PublishModal`）。

     * PR `#6646`（Update tag colours and remove borders）：去除状态标签细碎描边，改为**无边框高对比浅底色块标签**。

     * PR `#7169` & `#7021`：修复小尺寸内联单选按钮与窄输入框挤压折行——彻底废除浮层内 `size="small"` 按钮与紧凑单选。

     * PR `#7178` & `#7168`：强制输入辅助与状态文本满足显式高对比度。

     * `Date input` 结构化日期时间模式：废除跨浏览器表现不一的原生 `<input type="datetime-local">`，改用结构化北京时间日期（`type="date"`）与时间（`type="time"`）双控件 + 一键清空。

   * 表单核对与回执模式（`check-answers`、`confirmation-pages`）：核对页每个区块提供独立“修改”回跳入口并显式标注未填选填项为“未填写”；提交成功页主推凭证留存（复制 + 打印保存），将重置入口降级并强制二次确认。

3. **美国联邦网站设计系统（USWDS, `uswds/uswds`）与英国司法部后台规范（MOJ Design System, `alphagov/moj-frontend`）**

   * 表格与按钮组（`https://designsystem.digital.gov/components/table/`、`button-group/`）：桌面端消除横向滚动条；避免并排堆叠多个深色主按钮；严禁将破坏性操作无确认地紧贴在常规查看动作旁。

   * 后台筛选与低频收纳（`https://design-patterns.service.justice.gov.uk/patterns/filter-a-list/`）：将低频存储容量与孤儿文件清理收纳进顶栏按需气泡面板，仅在异常阈值时自动展开告警。

4. **GitHub Primer（`primer/react`）与 WCAG 2.2 量化对比度**

   * `UnderlineNav` / 页签计数模式（`https://primer.style/product/components/underline-nav/guidelines/`）：将记录数直接合入状态切换项（`有效记录 (N)` / `回收站 (N)`），废除顶部大号 KPI 装饰白卡。

## 二、Grilling Round 1 & Round 2 全部锁定决策清单（Q1 \~ Q11）

 1. **Q1（全局字号/对比度/去装饰基线 — 锁定）**：全站仅允许 `14px / 16px / 18px / 24px` 4 档字号（清零 `12px/13px/15px`）与 `400 / 700` 2 档字重；主交互控件高度统一 `44px`（工具栏次级下限 `38px`）；输入框强边框 `#738294`（白底对比度 `3.93:1 >= 3:1`），辅助文字 `#435363`（白底对比度 `7.91:1` 达 AAA）；删除选中卡片左侧 `inset 3px` 竖条、提示条 `border-left: 4px` 竖条、虚线空框与双平行空横线。

 2. **Q2（管理后台区域 1\~4 顶部减负 — 锁定方案 A）**：彻底删除顶部 4 张 KPI 白卡与整行常驻存储容量框；计数并入 `有效记录 (N)` / `回收站 (N)`（旁附 `今日新增 N`）；收集状态并入顶栏右侧 `● 收集中 · 收集设置与二维码`；附件容量收拢至顶栏 `附件空间（已用 ...）` 气泡面板（白话按钮 `清理过期未提交附件（N）`，为 `0` 时禁用；仅使用率 `>= 80%` 或待清理项 `> 0` 时在列表上方自动展开提示条）。

 3. **Q3（管理后台区域 5\~6 工具栏与表格 — 锁定）**：工具栏单行左右对齐，搜索框加宽至 `296px` 完整显示 `搜索单位、科室、产品或回执号`；表格从 `1,608px` 9 列收敛为桌面端**零横向滚动 7 列**（取消 `fixed: 'left' | 'right'` 根治 `附件状` 截断，并将医院科室职称移至单位副行、多装备汇总改为 `XXX（共 N 项装备）`）；移除表格行内红色 `移入回收站` 按钮，改为详情抽屉底栏与勾选批量栏配合 `Popconfirm` 二次确认。

 4. **Q4（第 2 步去弹窗化与提示语分层 — 锁定）**：彻底删除遮罩 `Modal`，桌面端 `>= 1024px` 升级为 `1240px` 宽左表单（`~62%`）+ 右 `sticky` 常驻可收起 `填写参考示例`（`~38%`）双栏对照，窄屏自动退化为顶部无遮罩内联折叠卡；短修饰语并入标题同行（如 `指标名称（核心技术参数，可分行）`、`证明材料（选填）`），格式示例移入框内高对比度 `placeholder`（`#5b6b7a`，`5.48:1`），全表仅保留“国际当前先进指标水平”1 行已备案型号硬性提示。

 5. **Q5（第 1 步同行三主体与全链路同型治理 — 锁定）**：`整机企业 | 零部件企业 | 医疗机构` 桌面端单行三列等高并排，未选前隐藏下方登记框与 `下一步`；部件与子表 5 类 `所属环节` 改为 `44px` 平铺单选卡片；移除 CJK 文本硬 `maxLength` 静默截断，改为达 `85%` 上限时显示字数计数、超限时红字警示与明确校验报错；修复删除子表/装备时误清空相邻项校验错误的索引偏移缺陷。

 6. **Q6（扫码直达 `?side` 行为 — 锁定）**：带 `?side=hospital|whole|part` 进入时锁定专属顶栏标题并默认折叠三主体选择卡，展示 `当前填报主体：XXX` + `切换填报主体` 按需展开按钮；统一首页 `/` 进入时第 1 步标题保持《高端医疗装备征集与需求调研》稳定不跳变，进入第 2 步后切换专属标题。

 7. **Q7（右侧常驻参考栏交互 — 锁定）**：桌面端默认展开（可点“收起示例”），窄屏默认折叠；删去蓝色长免责声明框，简化为单行 `以下为格式示意，请结合实际数据填写。`；整机侧提供 `[整机示例 | 配套部件示例]` 切换并随左侧输入框聚焦自动联动高亮对应示例行。

 8. **Q8（医院侧标题与暂未配置联动 — 用户覆盖修正锁定）**：**严格保留医院侧全部 7 个字段原始标题原文逐字不改**；单项也固定显示 `攻关装备 1` 卡片头消除新增项时的布局跳变；选择 `暂未配置` 时**彻底隐藏 `品牌及装机年份`**（提交时自动归一化为空字符串防止残留旧值）并将 `该装备存在哪些问题` 标为 `（选填）`。

 9. **Q9（后台导出与附件上传极简化 — 用户覆盖修正锁定）**：拒绝过度设计，后台导出统一为简洁固定的 **`导出 Excel ▾` 下拉菜单**（`导出整机侧 / 导出部件侧 / 导出医院侧`）+ `打包下载附件` 次级按钮（筛选 `医疗机构` 时自动隐藏）；前端 `ZipFileUpload` 简化为单按钮 `选择 ZIP 压缩包` + 单行说明 `选填，限 1 个 .zip 文件，最大 50 MB`。

10. **Q10（`AnswerDrawer` 与 `PublishModal` — 用户指定按 `govuk-frontend` v6.0 `CHANGELOG.md` 改造）**：两个二级浮层加宽至 `760px`，执行严格 **`16px` 字号下限**（清零 `size="small"` 与 `< 16px` 文本），采用无边框高对比色块标签；`AnswerDrawer` 顶部仅保留 `关闭`，底部独立放置带 `Popconfirm` 的 `移入回收站`；`PublishModal` 采用 `44px` `2x2` 不折行渠道单选卡与结构化北京时间日期 + 时间双输入框。

11. **Q11（分支、分批开发与交付物 — 锁定）**：切出 `refactor/de-slop-senior-ux` 分支，按 4 个原子 Batch 完成 TDD 开发与提交，交付本工作记录文档、完整代码压缩包 `.zip` 及 Coding Agent 同步与安全部署提示词。

## 三、WCAG 2.2 对比度与桌面端 7 列宽度预算实测表

### 3.1 色彩对比度数学核验（sRGB 相对亮度公式）

| 令牌 / 状态对 | 前景色 | 背景色 | 实测对比度 | WCAG 2.2 判定 | 用途 | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `--ink` | `#1a1a1a` | `#ffffff` / `#f4f7fa` | **17.40:1 / 16.19:1** | AAA（`>= 7.0:1`） | 标题、正文、表单标签、表格主文字 | 
| `--ink-muted` | `#435363` | `#ffffff` / `#f4f7fa` | **7.91:1 / 7.35:1** | AAA（`>= 7.0:1`） | 辅助说明、副行元数据、计数提示 | 
| `--ink-placeholder` | `#5b6b7a` | `#ffffff` | **5.48:1** | AA（`>= 4.5:1`） | 输入框与多行框格式范例 `placeholder` | 
| `--border-strong` | `#738294` | `#ffffff` / `#f4f7fa` | **3.93:1 / 3.65:1** | SC 1.4.11（`>= 3.0:1`） | 所有输入框、单选卡、折叠卡与浮层边框 | 
| `--status-active-*` | `#0f5132` | `#d1e7dd` | **7.21:1** | AAA（`>= 7.0:1`） | 无边框标签：`收集中`、`有效记录`、`医疗机构` | 
| `--status-danger-*` | `#842029` | `#f8d7da` | **7.08:1** | AAA（`>= 7.0:1`） | 无边框标签：`已暂停`、`回收站` | 
| `--status-info-*` | `#044470` | `#e6f1f9` | **8.86:1** | AAA（`>= 7.0:1`） | 无边框标签：`整机企业`、`零部件企业` | 
| `--status-neutral-*` | `#334155` | `#eef2f6` | **9.20:1** | AAA（`>= 7.0:1`） | 无边框标签：`历史记录` | 

### 3.2 管理后台实机渲染尺寸核验（无头 Chromium 156 实测）

* **工具栏高度**：`1440px` 视口实测 `61px`（严格单行），`1280px` 视口实测 `61px`（严格单行），搜索框 `296px` 占位符零截断。

* **7 列表格横向溢出**：勾选列（`48px`）+ `编号`（`68px`）+ `填报单位`（自适应 `>= 196px`，含医院科室职称副行）+ `填报主体`（`116px`）+ `申报产品 / 攻关装备`（自适应 `>= 210px`）+ `联系人 / 专家`（`168px`）+ `提交时间 / 附件`（`184px`）+ `操作`（`108px/156px`），在 `1440px` 与 `1280px` 视口下实测 `scrollWidth - clientWidth = 0px`（**零横向滚动条，零表头截断**）。

## 四、四批次 Goal + Swarm + TDD 执行与提交台账

| 批次 | Commit SHA | 先行红灯（RED）基线 | 绿灯实现（GREEN）结果 | 核心变更文件 | 
| ----- | ----- | ----- | ----- | ----- | 
| **Batch 1** | `43a2984` | `tests/de-slop-senior-ux.test.tsx` 3 项断言失败（检出 `12px/13px/15px`、`500/600` 字重、`#8fa1b3` 边框对比度不足及 `inset 3px` / `dashed` 装饰） | `tsc` 0 错误，全量 15 套测试 `83/83` 全绿 | `src/styles/itei-tokens.css`、`src/theme/antd-theme.ts`、`src/styles/app.css`、`src/components/AppShell.tsx`、`tests/public-routes.test.ts`、`tests/de-slop-senior-ux.test.tsx` | 
| **Batch 2** | `a776c56` | 新增 5 项填报端交互测试红灯（双行分组卡、弹窗遮罩说明、`<select>` 下拉、静默截断、删除清空相邻错误） | `tsc` 0 错误，全量 15 套测试 `88/88` 全绿 | `shared/template.ts`、`src/fill/FillPage.tsx`、`src/fill/ZipFileUpload.tsx`、`tests/de-slop-senior-ux.test.tsx`、`tests/frontend-and-export.test.tsx`、`tests/hospital-demand-survey.test.tsx`、`tests/zip-upload-component.test.tsx` | 
| **Batch 3** | `5a32807` | 新增 2 项核对与回执测试红灯（缺少分节修改回跳、打印保存入口及重置二次确认） | `tsc` 0 错误，全量 15 套测试 `90/90` 全绿 | `src/fill/ReceiptView.tsx`、`src/fill/FillPage.tsx`、`tests/de-slop-senior-ux.test.tsx`、`tests/frontend-and-export.test.tsx`、`tests/zip-upload-component.test.tsx` | 
| **Batch 4** | `490ef1a` | 新增 2 项管理后台与 GOV.UK v6 浮层测试红灯（KPI 卡片/容量框残留、行内红色直删、`size="small"` 与 `datetime-local`） | `tsc` 0 错误，全量 15 套测试 `92/92` 全绿，`vite build` 成功，Chromium 实测 `0px` 横向溢出 | `src/admin/AdminPage.tsx`、`src/admin/AnswerDrawer.tsx`、`src/admin/PublishModal.tsx`、`src/styles/app.css`、`tests/*`、`docs/ITEIForm-去AI味与适老化重构记录.md` | 

## 五、生产上线前备份时序修正规范（规避 GitHub Actions 竞态）

仓库 `.github/workflows/deploy.yml` 配置了 `on: push: branches: [main]` 自动执行远端 D1 迁移与 Worker 部署。因此后续将 `refactor/de-slop-senior-ux` 合并发布至 `main` 时，必须严格遵守以下不可逆顺序：

1. 先在本地推送特性分支 `git push -u origin refactor/de-slop-senior-ux`（不会触发 `main` 自动部署）。

2. **在合并与推送 `main` 之前**，先执行远端生产库备份 `npx wrangler d1 export itei-form-prod --remote --output=".wrangler/backups/itei-form-prod-pre-deslop-$(Get-Date -Format yyyyMMdd-HHmmss).sql"` 并校验备份文件非空（注：本次重构为纯前端 UI 与交互升级，无新增 SQL 迁移文件，零数据结构破坏风险）。

3. 确认备份落盘完成后，再快进合并至 `main` 并 `git push origin main` 触发 GitHub Actions 自动构建发布，最后执行线上 HTTP 状态、公开表单 `template.version` 与 `/admin/api/v1/overview` 未授权拦截冒烟核验。