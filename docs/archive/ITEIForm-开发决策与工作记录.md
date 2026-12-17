# ITEIForm 企业扫码填报与汇总｜开发决策与工作记录

2026 年 12 月 17 日 · v1.1 编码交接版 · 开发模式为从头开始

**决定采用一个独立的企业填报网站。** 负责人选定模板、发布批次，系统生成二维码和电脑直链。企业填报人用微信扫码即可免登录录入基本信息和多行明细，核对后取得回执。负责人停收、处理重报、锁定结果，在电脑导出一份 Excel。

| 决策 | 首版做法 |
|---|---|
| 项目与入口 | 暂定 ITEIForm，拟用 `form.sensor-cloud.org`。对外一批一码，对内管理页单独认证 |
| 技术路线 | React + TypeScript + React Hook Form + Zod，单 Cloudflare Worker 承载 Static Assets、Hono 与 D1，GitHub Actions 发布 |
| 复用方式 | 参考 Sundew 的模板快照、FormNow 的工程结构和 ODK 的明细导出。自建企业填报与核报逻辑 |
| 统计口径 | 默认按企业汇总，也可按工厂。同一批内每个报送单位只计一份完整报表。技术重试复用回执，主动补报交负责人选择 |
| 第一个里程碑 | 真机扫码，提交两家企业三行明细，后台核报，导出并回读 2 家、3 行、16 台 |
| 当前进度 | 方案与文档完成，已验证精简 SQL 模型。正式模板待提供，网站开发、微信实测与云端部署在后续阶段 |

**本轮最重要的补充**　先问清“一行代表谁，数据属于哪一期，补报能否覆盖原报”。如果一家企业的两个工厂各报一份，按法人统计是 1 家，按工厂统计是 2 个报送单位。两份是否都能计入，由发布前确定的统计对象决定。详见 1.4、3.5 和 4.5。

**阅读顺序**　负责人先看第一章、第四章的样表和第九章的里程碑。开发者按第二章的选型、第三至七章的实现契约以及第八章的验收用例推进。第十章记录本次检索、验证和提交。

## 一、产品定义与填报流程

**验收从汇总表开始。** 假设甲企业填了两条产品，乙企业填了一条。系统应交付 2 行企业记录、3 行产品明细，且能从每行追到原始回执。甲企业断网重试不增加记录。甲企业主动补报后，负责人能选择哪份计入汇总，并说明原因。这是第一版需要跑通的完整业务。

### 1.1 三个角色，一条收集流程

| 角色 | 实际操作 | 完成标志 |
|---|---|---|
| 模板维护人（开发者） | 依据原表定义字段、重复组、单位、校验和输出列，用两家虚构企业试填 | 负责人核对一份样表和一份预期汇总表 |
| 收集负责人 | 在后台选模板版本，录入批次名称、用途、截止时间和联系渠道，预览后发布 | 获得一张二维码、一条可复制的 HTTPS 链接 |
| 企业填报人 | 微信扫码或电脑打开链接，填写企业信息，按需增加明细，核对后提交 | 页面显示回执号和提交时间，可复制回执 |
| 收集负责人 | 查看已收、待核、计入和明细数，停收后处理重报，锁定并导出 | 工作簿与后台数字一致，能复查取舍 |

第一版按**一批一码、一批一版、每个报送单位至多一份有效报表**设计。一张公码可以转发，企业免注册。链接只定位批次。提交人自报企业信息，公码没有核验企业身份的能力。没有应报名单时只展示已收数据，缺报数和完成率留空。

### 1.2 功能需求

| 编号 | 行为与结果 | 验收 |
|---|---|---|
| FR-001 | 负责人预览模板，发布时固化字段、汇总规则及版本。新模板建新批，旧码保持原意。 | AC-001 |
| FR-002 | 管理端下载二维码 PNG、复制直链。企业打开后直接看到标题、用途、截止时间和首组字段。 | AC-002 |
| FR-003 | 企业填写文本、长文本、数值、日期、单选、多选及可重复明细。可增删明细、回看核对、定位错误并返回修改。 | AC-003 |
| FR-004 | 个人设备可选择“在本机暂存 24 小时”，重开同一微信或浏览器可续填。共享电脑默认关闭，提供清空操作。 | AC-004 |
| FR-005 | 正式提交以服务端回执为准。超时可重试，成功后只清除本次提交对应的草稿和待发送副本。主动更正发起新提交，原报保留。 | AC-005 |
| FR-006 | 负责人可搜索企业、按状态筛选、查看回执与重复组、选定计入版本或排除无效报送，操作留痕。 | AC-006 |
| FR-007 | 负责人可提前停收，系统按截止点停收。待核清零后可锁定批次，导出可复算的 Excel。 | AC-007、AC-008 |
| FR-008 | 发布前区分试填和正式批次，声明统计期、报送单位、分组字段及填报说明。允许复制批次设置，数据隔离。 | AC-012、AC-013 |
| FR-009 | 首版更正使用一份完整新报表。核对页说明采用新报后将整份替换，负责人能看到缺少的旧明细。 | AC-014 |
| FR-010 | 在收集中可延长截止时间并留痕。停收后不再打开原批，锁定后的更正另立关联批次。 | AC-015 |
| FR-011 | 模板声明零申报、空值、重复项及合计规则。统计期和统计单位与提交时间分别展示。 | AC-016 |
| FR-012 | 按锁定快照导出，校验回执、明细、合计与输出列。按同一口径重导时业务数据一致。 | AC-017 |
| NFR-001 | 微信 iOS、微信 Android 和桌面浏览器均可完成真实填报，弱网重试保留内容。 | AC-009 |
| NFR-002 | 公开访问者只能读取公开模板和提交。批量数据、裁决与导出只对授权负责人开放。 | AC-010 |
| NFR-003 | 按免费档验证单批 1,000 份样本，核对开销，并能在隔离库恢复同一批次。 | AC-011 |
| NFR-004 | 管理端并发操作不能覆盖已完成裁决，批次权限逐请求判定，日志和对外导出只含所需字段。 | AC-018、AC-019 |
| NFR-005 | 同设备多份草稿、微信切后台或回退时不得串报，断网重试与成功状态可辨认。 | AC-020 |

### 1.3 模板未到时的默认决定

先用虚构的“企业及产品信息采集”打通全流程。收到原表后，优先核对统计对象、企业识别字段、明细层级、单位精度、合计规则和输出样式。若一家公司可按工厂分别报送，应在发布前把分组键改成“企业标识＋工厂编码”。已经发布的历史批次保留原口径。

本期只实现模板配置、填报、核对、汇总。可视化拖拽、微信授权、跨设备同步、附件、短信、AI 识表和审批流均留到出现真实需求再排期。第一版允许把**空白链接**转到电脑，手机上已经输入的内容只在原浏览器中续填。

### 1.4 发码前最容易漏掉的八件事

| 实际场景 | 本版决定 | 如何落地 |
|---|---|---|
| 总公司和两家工厂都来填 | 先定清楚一行代表谁 | 批次声明企业或工厂。按工厂报送时，同一法人、两个厂区计 2 个报送单位。要统计企业数另按法人键去重 |
| 12 月提交的是上年度数据 | 统计期、填报窗口、收到时间分开 | 统计期写进首屏、核对页、批次快照与 Excel。跨年提交不得自动改变统计期 |
| 群里试扫码留下了测试数据 | 试填和正式各有批次、地址和回执 | 首屏醒目标注“试填，数据不计入正式汇总”。复制成正式批次仅复制配置，清空截止点待重新指定，重新生成二维码 |
| 企业内部多人分头填，用同一个公码各报一半 | 由企业指定一名汇总人整份提交 | 首屏列出需提前准备的资料和预计明细规模，明确“请汇齐本单位全部明细后一次提交”。公码不承担部门协同 |
| 企业只想修改一个数字 | 首版更正仍需完整报送 | 更正页提示“请重新填写全部明细。采用本次报送后，上一份未列出的明细将不再计入”。负责人可比对差异，保留原报或采用更正 |
| 企业没有该类产品 | 先确认模板是否允许零申报 | 允许时提供显式“本期无此项”，保留主表一行、明细零行。原样例至少一行，不允许以空白行代替零申报 |
| 到期后仍有人要求补填 | 延期和补正分开 | 在截止前可延长。已停收则开关联批次，旧批次继续可查，新旧工作簿不自动相加 |
| 收到 100 份就想算回收率 | 区分份数、有效报送单位数与应报单位数 | 公码自报先展示数量。后续若提供冻结名单，按“名单内已计入的唯一报送单位数 ÷ 应报单位数”统计，分母为零显示“无可用分母” |

**二维码发布物**同时包含发起单位、批次名称、统计期、截止时间（北京时间）、可复制的同域直链、联系渠道和填报口径。对已经发出的纸质通知，延期后的截止时间以网页为准，由负责人另行通知。每次预览用试填标记，正式码下载前确认批次和地址。草稿、关闭页与已锁定页面均不得静默跳到其他批次。

**首版边界**保留公开收集模式。实名邀请、名单催报、企业内多人协作和跨设备取回草稿只在正式需求出现时增设。若必须核验来源，先切换为定向邀请并定义核验方式，不能把公码自报直接当作已核验身份。

## 二、GitHub 比选与架构决策

**ADR-001 · 采纳自建轻量应用。** 固定模板由开发者维护。首期最费工的是企业明细、重报裁决和指定列序的汇总。现成平台能省下的主要工作是题库与拖拽编辑器，本期恰好用不到。把工程投入放在同一套数据从手机到工作簿的准确传递上。

### 2.1 哪种方案值得做

| 路线 | 现有免费部署栈 | 一企多行及 Excel | 主要工作与取舍 | 决定 |
|---|---|---|---|---|
| React Hook Form + Zod + D1 | 完全沿用 | 直接按字段字典生成 | 自写发布、回执、核报和导出，可单人维护 | **首选** |
| Fork Sundew | 已是单 Worker + D1 | 扩展答案类型、控件、校验、汇总和导出 | 保留编辑器才有明显收益，还要调整认证和路由 | 需要运营人员自行设计问卷时重评 |
| SurveyJS Form Library + 自建后端 | 可用 | 有动态面板，仍需自写企业裁决及工作簿 | 省复杂跳题与矩阵，增加主题和渲染适配 | 真表有大量跨题条件时优先试用 |
| TDuck / DWSurvey / OpnForm | 另配常驻服务和数据库 | 试导出后还要适配业务口径 | 适合直接交付通用问卷工作台 | 单位提供现成环境时考虑 |
| ODK Central + Web Forms | 另配服务器 | 具备重复组与关联导出 | 适合标准化调查、多轮外业、复杂离线采集 | 借用数据组织方式 |

**最接近成品的是 [Sundew](https://github.com/diet103/sundew)。** 它已有二维码、发布快照、收件箱、CSV 和汇总。但[答案类型](https://github.com/diet103/sundew/blob/main/shared/schema.ts#L113-L118)只接受字符串、字符串数组和数字，无法直接表达两行「型号＋数量」。[提交体](https://github.com/diet103/sundew/blob/main/src/worker/routes/fill.ts#L13)只带 answers，[提交处理](https://github.com/diet103/sundew/blob/main/src/worker/routes/fill.ts#L58-L96)重新查当时的发布版本。企业可能上午打开、下午提交。本项目让批次锁定版本，客户端也带版本，服务端拒绝错版。此处已足以决定自建范围。

### 2.2 实现索引

优先看能改变设计决策的源码。下表的授权信息限对应仓库或所列组件。标为“参考”的项目仅取思路，落地时以锁定版本的 LICENSE 为准。

| Cloudflare 项目 | 可直接检查的实现 | 采用或舍弃 |
|---|---|---|
| [Sundew](https://github.com/diet103/sundew/blob/main/shared/visibility.ts) · MIT | 同一份条件规则用于呈现和校验 | 借发布快照、共享规则 |
| [FormNow](https://github.com/hasseeee/formnow/blob/main/wrangler.jsonc) · MIT | React、Hono、D1、静态资源与 [公开路由](https://github.com/hasseeee/formnow/blob/main/src/worker/routes/public.ts) | 最接近既有工程骨架。公码端去掉按填报人查询历史的能力 |
| [smart-survey](https://github.com/fjcanyue/smart-survey/blob/main/backend/src/services/database.js) · MIT | surveys.json 和 results.data 分存，前端用 [SurveyJS](https://github.com/fjcanyue/smart-survey/blob/main/frontend/package.json) | 采用模板与答案分离，省去 AI 出题、OAuth 与 Creator |
| [CloudyForms](https://github.com/halcycon/cloudyforms/blob/main/worker/src/db/schema.sql) · MIT | forms、form_responses、草稿及组织权限 | 借 JSON 存储，按单一收集团队精简 |
| [AP-Forms-Template](https://github.com/Yamada078/AP-Forms-Template/blob/main/app/wrangler.jsonc) · MIT | 发布版本、稳定链接、时间窗与协作 | 借开关时间，省去多人实时协作 |
| [survey-cloudflare](https://github.com/guodayi-cmu/survey-cloudflare/blob/main/functions/api/submit.js) · 参考 | 中文填报、[固定列导出](https://github.com/guodayi-cmu/survey-cloudflare/blob/main/functions/api/export.csv.js) | 借续填体验，导出列改由模板声明 |
| [FormForge](https://github.com/Arpita34/FormForge/blob/main/api/src/routes/public.ts) / [SurveySketch](https://github.com/Parthparmar57/SurveySketch/blob/main/api/src/routes/responses.ts) · 参考 | Hono 共用校验、公开提交和后台查询 | 分离读写权限 |
| [cloud-form](https://github.com/FatahChan/cloud-form/blob/main/wrangler.jsonc) / [cloudflare-survey-example](https://github.com/ryanzen9/cloudflare-survey-example/blob/main/functions/api/route.js) · 参考 | D1 与文件存储 | 真表出现附件才引入 R2 |
| [Survey-Tool](https://github.com/danjiangzhidian/Survey-Tool/blob/main/worker.js) · 参考 | Worker、KV、XLSX | 借单页操作。唯一约束与多表核对保留在 D1 |
| [forms-cloudflare-worker](https://github.com/chengmatt416/forms-cloudflare-worker/blob/main/packages/worker/wrangler.toml) · AGPL-3.0 | HeyForm 移植与 GraphQL | 适合对话式问卷，长明细更适合分节核对 |
| [FormBucket](https://github.com/momardia54/FormBucket/blob/main/website/src/content/docs/guides/schema.md) / [form-backend](https://github.com/LiangZhenDong/form-backend/blob/main/wrangler.toml) / [worker-forms](https://github.com/dillonmohr8777/worker-forms/blob/main/schema.sql) · MIT | 接收、校验或存储 HTML 表单 | 单层报名可直接评估，缺少本项目的完整核报流程 |

| 中文系统、调查平台与数据工具 | 对本项目的价值 |
|---|---|
| [TDuck 前端](https://github.com/TDuckCloud/tduck-front) 与 [表单组件](https://github.com/TDuckCloud/tduck-survey-form) · MIT | 学习模板预览、发布与回收。整套系统采用 Vue、Spring Boot、MySQL，社区版与商业版按功能分别核对 |
| [DWSurvey](https://github.com/wkeyuan/DWSurvey) · AGPL-3.0 | 中文问卷流程对照，社区 V7 与商用 V8 分开判断，微信内打开网页已满足首期入口 |
| [问卷星球](https://github.com/BUAASE-Slime/Questionnaire-Planet) / [问卷猫](https://github.com/shanghaobo/wjcat-release) · 参考 | Vue + Django，借问卷发布、统计和导出流程 |
| [questionnaire_web](https://github.com/chenbz777/questionnaire_web) · MIT | Vue 问卷渲染与自增表格，参考增删行操作 |
| [问卷星工具包](https://github.com/wjxcom/wjx-ai-kit) | 可接问卷星已有服务，依赖其 API 和账号，适合作为外部平台对照 |
| [LimeSurvey](https://github.com/LimeSurvey/LimeSurvey) · GPL-2.0-or-later | 成熟问卷与二维码分发，运行环境为 PHP + SQL |
| [Formbricks](https://github.com/formbricks/formbricks/blob/main/docker/docker-compose.yml) / [OpnForm](https://github.com/OpnForm/OpnForm/blob/main/docker-compose.yml) | 社区核心 AGPL，另有商业模块。两套自托管配置均引入 PostgreSQL 和 Redis |
| [HeyForm](https://github.com/heyform/heyform) · AGPL-3.0 | 对话式短表参考，常规[开发环境](https://docs.heyform.net/open-source/local-development)另需数据库和 Redis |
| [ODK Central](https://github.com/getodk/central) / [Enketo](https://github.com/enketo/enketo) / [KoboToolbox](https://github.com/kobotoolbox/kpi) | 借 [ODK 公开链接与重复组导出](https://docs.getodk.org/central-submissions/)，一个主对象对应多个子对象，靠键关联 |
| [NocoDB](https://github.com/nocodb/nocodb) / [Baserow](https://github.com/baserow/baserow) | 一行一记录时可快速收集。企业主表、明细和重报选择仍需专门建模。NocoDB 仓库标注 Sustainable Use License |
| [yudao-univer](https://github.com/yudaocode/yudao-univer) | 原表格式高度复杂时评估套表能力。手机端坚持字段化输入 |

### 2.3 组件选择

- **表单**用 [React Hook Form](https://github.com/react-hook-form/react-hook-form/blob/master/src/useFieldArray.ts) 的 useFieldArray 管理行，用 [Zod](https://github.com/colinhacks/zod) 校验模板和提交结构，均为 MIT。每种字段映射到一个原生或 shadcn/ui 控件。业务规则共用纯函数。
- **备选渲染器**有 [SurveyJS](https://github.com/surveyjs/survey-library) 的动态面板、[RJSF](https://github.com/rjsf-team/react-jsonschema-form) 的对象数组、[JSON Forms](https://github.com/eclipsesource/jsonforms) 的独立 UI Schema、[Formily](https://github.com/formilyjs/formily) 的复杂联动。若改为标准 JSON Schema，优先评估 RJSF。SurveyJS 的 [Form Library 与 Creator 授权分开](https://surveyjs.io/licensing)，当前只考虑 MIT 渲染库。
- **工作簿**沿用 ITEIAnnual 已使用的 [ExcelJS](https://github.com/exceljs/exceljs#browser)，在管理端按需加载，支持多表和样式。只需新建简表时可评估 [write-excel-file](https://github.com/catamphetamine/write-excel-file)。二维码在管理端用 [qrcode](https://github.com/soldair/node-qrcode) 本地生成，避免将批次链接送到外部制码服务。

## 三、技术设计与微信体验

### 3.1 现有基础（Existing Architecture）

启动包提供开发约定、模板、设计系统和部署手册。当前为新项目，尚无应用代码、云资源或生产数据。以下路径是拟建结构。

| 依据 | 本项目沿用的部分 | 本次调整 |
|---|---|---|
| 启动包 TechStack/webapp.md、Application Tech Stack.md | React 19、TypeScript 7、Vite 8、Tailwind CSS 4、shadcn/ui | 版本作为目标基线，首次建项以锁文件和构建验证具体版本 |
| CloudDelopyment 目录落地手册，第 1–6 章 | 单 Worker、Static Assets、Hono、D1、同域 API | 使用手册中的 SQLite 路线，省去外置 PostgreSQL。首版无需 R2、Resend 或企业登录 |
| [ITEIAnnual 配置](https://github.com/scstriker/ITEIAnnual/blob/main/wrangler.jsonc)、[发布流水线](https://github.com/scstriker/ITEIAnnual/blob/main/.github/workflows/deploy-cloudflare.yml)、[依赖](https://github.com/scstriker/ITEIAnnual/blob/main/package.json) | 自定义子域、禁用默认入口、main 推送部署、Vitest、浏览器生成 Office 文件 | 增加 D1 迁移和核报测试。复用 GitHub Actions 这一条发布链，关闭重复的 Workers Builds 触发器 |
| [ITEINav 当前说明](https://github.com/scstriker/ITEINav/blob/develop/README.md) | 内部导航只挂管理页链接 | 企业直接扫码，门户统一登录不作为启动依赖 |

### 3.2 运行结构与代码分工

手机与电脑访问同一网址。静态资源提供界面，浏览器首次读取批次定义，重新回到前台时刷新收集状态与截止时间，在本地完成录入和核对。正式提交调用一次 Hono API，将一整份答案写入 D1。管理员经 Access 登录，按批读取并在电脑生成工作簿。

| 计划目录 | 负责的内容 | 关键约束 |
|---|---|---|
| `templates/` | 每版一份 JSON、字段字典、合成样例和预期导出 | 固定字段 ID 与单位。发布时保存完整快照 |
| `shared/` | 模板解析、答案校验、企业键规范化、汇总纯函数 | 浏览器和 Worker 用同一套规则，服务端最终判定 |
| `src/fill/` | 填报、核对、暂存、提交、回执 | 按字段类型注册控件，不加载管理模块 |
| `src/admin/` | 发布、二维码、检索、核报、锁定与导出 | ExcelJS 和二维码库分开动态加载 |
| `worker/src/`、`migrations/` | Hono 路由、管理员身份校验、D1 查询、迁移 | 公开写和管理读分路由。数据库保证唯一性 |
| `design/itei/`、`tests/` | 设计令牌、控件适配、测试数据及浏览器用例 | 引入启动包 tokens.css，以 CSS 变量覆盖默认控件样式 |

### 3.3 企业端交互

| 页面 | 微信和手机网页 | 电脑网页 |
|---|---|---|
| 打开与基本信息 | 直接展示第一组输入框，顶部显示批次、发起单位、截止时间和用途。底部提供下一步 | 同一章节顺序，左侧可跳转章节，右侧最多两列短字段 |
| 重复明细 | 每条明细纵向排列，标题显示“产品 2 · 型号”。收起已填项，新增后聚焦首字段，删除可撤销 | 一行一条，可用 Tab 连续录入。长文本独占一行 |
| 核对与提交 | 展示企业名称、明细条数、单位和逐项内容。点“修改”回到原字段，保留其他输入 | 展示同一数据，可从错误摘要跳转。提交期间禁用重复点击 |
| 结果 | 只在收到回执后展示“已提交”、时间、回执号和联系渠道；超时显示“尚未确认，请重试” | 同样可复制回执。另起补报时提示原报保留，负责人核对后计入 |

- 按 ITEI 规范使用 56 px 页眉、手机 16 px 侧距、桌面 24 px 侧距与最高 1,200 px 内容宽。深蓝页眉使用文字标识，正文白底、1 px 分隔、控件圆角至多 2 px。错误文案带“错误”和纠正方法，焦点环 2 px。
- 手机触控高度至少 44 px，输入字号至少 16 px。采用可见标签、原生日期与选择控件。编码用文本框保留前导零，数值用 inputmode 引导键盘。中文输入法组词期间不强制格式化。视口缩短时将底栏移回文档流，给安全区留白，首错滚动到键盘上方。
- 以批次、版本和随机草稿 ID 隔离存储。选择暂存后，输入停顿 500 ms、切节、页面[转入后台](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event)时写入；重开先询问是否恢复，24 小时从末次修改算起，到期在下次读取时删除。[本地存储](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage)不可用时持续显示“仅本次页面有效”。成功、主动清除或版本不符时终止自动恢复。
- 只用普通 HTTPS 和同页跳转，不接微信 JS-SDK。二维码旁印可复制网址与联系人。微信与系统浏览器的存储可能隔离，换端前明确提醒。首屏脚本、字体和样式同域提供，不依赖远程字体、第三方统计或在线表格。手机长表给出“复制电脑填写链接”，仅复制空白地址，复制受限时展示可长按文本。
- [Tailwind 4](https://tailwindcss.com/docs/compatibility) 与 [Vite 默认构建目标](https://vite.dev/guide/build)涉及 Chrome 111、Safari 16.4 等现代浏览器基线。微信版本号不能代替内核实测。首屏布局和关键按钮另写简单 CSS 保底，先在目标真机验证，再决定是否需要降低脚本编译目标。

### 3.4 收集负责人视角

管理页第一屏显示批次、状态、截止时间、已收份数、待核份数、计入报送单位数和有效明细数。下方按企业列出回执时间与状态。同组可并排查看新旧报送的变化，默认突出发生变化的字段。停收后选择采用的回执或整组排除，填写原因。锁定前预览输出列与行数。桌面端下载正式工作簿，手机管理页以查看和停收为主。

### 3.5 恢复、回退与补正

1. 每份草稿独立保存版本号、修订号、最后修改时间和阶段。恢复列表只显示标题和时间，选择后才展示内容。另一窗口已修改时提示重新加载或另存副本。成功只删除本次草稿，其他草稿继续可用。
2. 发送前锁定提交体与随机键。连接中断、从微信聊天返回或恢复页面时，先更新批次状态，再给出“重试上次提交”。不能在恢复页面时自动发出原本没有确认的内容。成功后浏览器回退不得重放提交，也不能把已清除的答案重新显示在共享设备上。
3. 录入阶段区分“仅本页”“已暂存本机”“上次提交未确认”“已收到报送”。本机暂存的 24 小时是应用恢复期限。存储被系统清理时明确说明没有可恢复草稿，云端没有副本。
4. 审核差异按模板声明的稳定明细键匹配。没有可靠键时并排显示两份完整明细、条数及分项合计，避免把重新排序误判成内容修改。减项或合计下降需确认原因，不能自动拼接新旧两份。

## 四、模板、数据与汇总契约

### 4.1 拿到原表后的操作

先做一张映射表。每行记录“原表工作表及单元格 → 字段 ID → 所属对象 → 类型、单位、必填和精度 → 输出列 → 汇总方法”。合并表头转为章节，空白续行转为重复组，公式列由系统计算。用原表中的两份脱敏样本逐格对照。首版由开发者把配置随代码发布，收集负责人在后台选择已经校验的版本。

下面的示例只用于验证结构。批次提供的标题、用途、截止时间、发起单位与联系渠道另存，发布时与模板一起冻结。首次截止时间保留原值，当前截止时间可按第五章规则延长。

```json
{
  "templateId": "enterprise-demo",
  "version": 1,
  "groupBy": "companyName",
  "fields": [
    {"id":"companyName","label":"企业全称","type":"text","required":true,"maxLength":120,"column":"企业全称"},
    {"id":"products","label":"产品明细","type":"repeat","minRows":1,"maxRows":50,"sheet":"产品明细",
     "fields":[
       {"id":"model","label":"型号","type":"text","required":true,"column":"型号"},
       {"id":"qty","label":"数量","type":"integer","required":true,"min":0,"unit":"台","aggregate":"sum","column":"数量（台）"}
     ]}
  ]
}
```

模型只需支持一层重复组。字段 ID 稳定，标签可改；改变单位、约束或统计含义时升版。枚举存选项代码，导出按快照还原中文。未填数值为空，明确填 0 保留 0。金额按约定精度保存为最小单位的整数。只有声明可求和且单位一致的列才合计。模板校验拦截重复字段、缺失分组键和重复输出列。

### 4.2 D1 数据结构与写入规则

| 表 | 关键字段与约束 |
|---|---|
| batches | id、随机唯一 slug、mode、period、reporting_unit、group_fields、owner_id、source_batch_id、revision、template_id、version、schema_json、title、purpose、issuer、contact、initial_closes_at、closes_at、locked_at、retention_until、state。快照在发布后只读 |
| submissions | 自增 seq、唯一 receipt、batch_id、version、request_key、payload_hash、original_company_key、company_key、company_name、answers_json、detail_count、received_at、status。唯一键 (batch_id, request_key)，索引 (batch_id, company_key)、(batch_id, seq) |
| audit_events | 事件号、batch_id、操作人、动作、涉及回执、前后状态、理由、时间。发布、停收、裁决、锁定与发起导出均记录 |

批次从草稿进入收集中，手动或到时停收，核对完成后锁定。时间用 UTC 秒，界面和工作簿用北京时间。提交时用数据库时间判断，截止整秒起拒绝新报。到时即使后台无人操作也生效。锁定后答案和裁决保持只读，下一轮收集另开批次。

**区分两种重复。**

1. 网络重试使用同一个随机 request_key 和同一提交体。服务端对含版本和答案的完整请求体原始 UTF-8 字节计算 SHA-256，客户端缓存首次序列化文本并逐字节重发，同键同内容返回原回执，同键不同内容报冲突。先查已成功记录，再判断截止。首次写入用带批次、版本和时间条件的 INSERT…SELECT，并由唯一索引处理并发。无新增行时再查该键，区分已入库与已停收。
2. 企业补报使用新键。按发布时冻结的字段组合分组。统一社会信用代码去首尾空格并转大写；示例按企业全称做 NFKC 规范化和首尾去空格，保留原文。首份计入，同一企业分组的后续回执待核，绝不自动覆盖。相似名称只供人工检索。名称相同但主体不同，负责人核实后可拆分分组键并记理由。

同组至多一份计入。用条件唯一索引兜底。停收后在同一个 [D1 batch 事务](https://developers.cloudflare.com/d1/worker-api/d1-database/)中先排除该组旧选择，再计入指定回执并记审计。限定回执必须属于同组，校验批次仍可裁决。条件不符要主动触发失败或保证整批语句均不生效，零行更新本身不会触发回滚。锁定条件直接检查没有待核记录。

### 4.3 可复验的最小 SQL

以下片段是本次本地 SQLite 验证采用的精简模型，省略发布元数据和审计字段。生产迁移按上表补齐。SQLite 和 D1 统一用[带序号的占位符](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)。?1 至 ?8 依次绑定批次、回执、幂等键、摘要、有效分组键、答案 JSON、版本、本地试验时间。线上将 ?8 换成 unixepoch()，只绑定前七项。

```sql
CREATE TABLE batches(
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL,
  closes_at INTEGER NOT NULL
);
CREATE TABLE submissions(
  seq INTEGER PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES batches(id),
  receipt TEXT NOT NULL UNIQUE, request_key TEXT NOT NULL, payload_hash TEXT NOT NULL,
  company_key TEXT NOT NULL, answers_json TEXT NOT NULL, status TEXT NOT NULL,
  UNIQUE(batch_id, request_key)
);
CREATE INDEX by_company ON submissions(batch_id, company_key);
CREATE UNIQUE INDEX one_included ON submissions(batch_id, company_key)
  WHERE status='included';
```

```sql
INSERT INTO submissions(batch_id,receipt,request_key,payload_hash,company_key,answers_json,status)
SELECT ?1,?2,?3,?4,?5,?6,
  CASE WHEN EXISTS(SELECT 1 FROM submissions WHERE batch_id=?1 AND company_key=?5)
       THEN 'pending' ELSE 'included' END
FROM batches WHERE id=?1 AND version=?7 AND state='open' AND ?8<closes_at
ON CONFLICT(batch_id,request_key) DO NOTHING;
```

### 4.4 Excel 交付与对账

锁定后按 seq 游标分页读取计入记录。工作簿命名为「批次名_v版本_锁定日期.xlsx」。显示批次、模板版号、锁定时点和口径。导出前检查每页完整、记录数与后台相等。失败保留重试入口，避免下载缺页文件。

| 工作表 | 粒度与列序 | 对账方式 |
|---|---|---|
| 汇总 | 一批一行。已收、待核、排除、计入企业、有效明细、模板指定合计 | 已收＝待核＋排除＋计入。仅计入记录参与业务合计 |
| 企业主表 | 一份有效回执一行。回执号、企业全称、提交时间、模板主字段、明细数 | 主表行数＝计入报送单位数；企业全称只输出一次 |
| 产品明细 | 每条明细一行。回执号、行号、型号、数量（台）。有多个重复组时每组独立一张表 | 每行回执号回指主表，主表明细数之和＝明细行数 |

示例甲初报 A1 两行数量 2、3，乙 B1 一行数量 7，甲更正 A2 两行数量 4、5。A1 网络重试一次。停收前应为已收 3、待核 1、暂计 2 家、3 行、12 台。选用 A2 后锁定，应为已收 3、排除 1、计入 2 家、3 行、**16 台**。主表只含 A2 和 B1，原报 A1 留在后台。

编码、电话、回执号和用户文本一律写字符串单元格；以等号开头的型号照原文保存。数值仅由通过校验的数值字段生成。合计在本地计算后写值，避免公式重算差异。企业级指标只从主表汇总，杜绝与明细连接后重复计数。

### 4.5 报送口径、冻结与导出一致性

- **实体键。** 单字段示例使用 groupBy。多字段模板使用有序 groupFields，按固定顺序将规范化后的值序列化为 JSON 数组，禁止用简单拼接形成键。分组字段必填。原始企业名称、原始键与更正后有效键分别留存。人工合并或拆分须同步处理受影响分组和审计记录。
- **重复明细。** 只有原表明确唯一组合时才校验重复行。例如型号相同但规格不同的记录可以并存。模板可指定唯一字段组并定位冲突的两行。默认仅提示完全相同行，保留填报人判断，不自动去重。
- **数值。** 明确必填、最小值、最大小数位、单位和合计方法。比例应以合计分子除以合计分母，分母为零留空并标注原因，避免对各企业百分比直接平均。空白、0 和“不适用”分别建模。零申报开关关闭时沿用 minRows；开启且明确勾选时，服务端要求对应数组为空，拒绝既选无产品又带产品行的矛盾数据。
- **时间与并发。** 默认状态依次为 draft、open、closed、locked。有效状态以持久状态和数据库截止时间共同决定。到期后的首次管理写操作可将 open 持久化为 closed。延期只能在有效 open 状态且未到原截止点时执行。管理动作按批次 revision 条件写入，修订递增、业务变更、操作回执及审计同事务完成。生产表增加操作去重键、请求摘要和结果。两个窗口同时裁决时只有首个成功。
- **锁定与导出。** 锁定时冻结模板摘要、统计期、分组口径、有效记录数、明细数、业务合计与批次修订号。锁定后禁止增删改业务行，审计独立追加。导出事件固定批次、修订号和输出列白名单。页内与跨页 seq 严格递增，回执唯一；末页同时核对行数、逐组明细数和合计。任何一项不符，终止并提示重取。重导以有序单元格内容和类型比对，忽略文件生成时间等元数据。
- **补正。** 来源批次和后续批次用 source_batch_id 关联。补正结果单独导出，原汇总保持不变。需要替代正式成果时，按原批与补正批相同统计期、单位、模板口径逐一核对有效键，形成单独修订清单并人工确认。首版不做自动跨批合并。

## 五、接口契约

公开 API 前缀为 `/api/v1`，管理 API 前缀为 `/admin/api/v1`。同源 HTTPS、JSON。批次的 slug 用不可预测的随机串，内部 id 只用于管理。管理接口统一检查 Access 身份，公开接口只返回填报必需的字段。

| 区域 | 方法与相对路径 | 输入与结果 |
|---|---|---|
| 公开 | GET /forms/:slug | 返回公开批次信息、版本、字段快照和是否可填。已停收则仅显示状态和联系渠道 |
| 公开 | POST /forms/:slug/submissions | 请求头 Idempotency-Key，正文含 version 和 answers。首次成功 201，同键重试 200，均只返回 receipt 和 receivedAt |
| 管理 | GET /templates、GET /batches | 列出可用模板版本和已有批次，返回状态与基本信息 |
| 管理 | POST /batches | 传模板 ID、版本、标题、用途、发起单位、联系渠道、截止点、试填标志、统计期、报送单位与分组字段，可带来源批次 ID，创建草稿，返回 id 与预览 |
| 管理 | POST /batches/:id/publish | 保存快照、激活入口，返回固定 URL。重复点击返回同一链接 |
| 管理 | GET /batches/:id/submissions | 支持状态、游标与条数。企业关键词经下列 POST 搜索，不进网址。结果含批次总数、筛选命中数、摘要和 nextCursor |
| 管理 | POST /batches/:id/search | 正文传企业关键词、状态和游标。只读，分页结构同列表 |
| 管理 | POST /batches/:id/extend | 提交新截止点、理由和 expectedRevision。仅原截止前、尚未停收且截止点后移时允许，保持原二维码 |
| 管理 | GET /batches/:id/submissions/:receipt | 仅返回指定批次内的原始报送和相关裁决记录 |
| 管理 | POST /batches/:id/close | 提前停收。已到期的批次直接按停收状态处理 |
| 管理 | POST /batches/:id/review | 停收后传分组、选中回执或全部排除、必要的分组纠正和理由。返回最新统计 |
| 管理 | POST /batches/:id/lock | 条件满足才锁定，返回锁定时间和各项总数 |
| 管理 | POST /batches/:id/exports | 仅已锁定可发起，记录操作人，返回导出事件 ID、快照和对账总数 |
| 管理 | GET /batches/:id/exports/:eventId/rows | 按同一批次和事件校验，按 seq 升序每页最多 50 份有效答案，返回 nextCursor，末页为 null |

提交示例对应第四章的 A2。Idempotency-Key 由浏览器在确认提交时生成随机 UUID，与待发送正文一起保留到拿到回执。若用户选择本地暂存，也保存这对数据，恢复时先展示“上次提交未确认”，由填报人点击后原样重试。改动内容后明确作为新报送生成新键。

```json
{
  "version": 1,
  "answers": {
    "companyName": "甲企业",
    "products": [{"model":"0012","qty":4},{"model":"=A1","qty":5}]
  }
}
```

| 情况 | 处理 |
|---|---|
| 400 / 413 / 422 | 请求格式错误、超过初始 64 KiB 上限、字段不合格。校验错误返回 path 和 message，如 products.1.qty，前端定位到第二条数量 |
| 401 / 403 / 404 | 管理身份无效、无权操作、找不到批次。公开端不提供其他企业的状态或原文 |
| 409 / 410 | 409 表示版本不一致、同键异文或待核未清，410 表示停收。页面保留当前输入和联系渠道 |
| 429 / 5xx / 断网 | 显示重试入口，遵循 Retry-After。原键重发，禁止直接显示提交成功 |

批次详情由 GET /batches/:id 返回状态、当前截止点及 revision。发布、延期、停收、裁决、锁定都带 expectedRevision 和唯一操作号。相同操作号及请求体重试返回原结果，复用操作号改内容或版本过期均返回 409。操作号按批次、操作人和动作隔离，重放前重新校验权限。版本冲突要求刷新对照，禁止静默覆盖。

提交成功仅表明已收件，回执不能证明已纳入最终统计。公开响应不透露是否与其他报送重复。停收页仍允许对本机已经发出的未确认请求重试以取回原回执，新增提交被拒绝。

所有接口响应附请求标识。答案、草稿和授权响应使用 Cache-Control: no-store。静态文件以构建哈希缓存。列表、导出分页和最终统计各有明确用途，搜索筛选不改变整批导出的范围。

## 六、权限与数据管理

**公开入口**只开放空白模板和提交。持有公码、企业名称、统一社会信用代码或回执号均无权读取已报数据。企业更正以新回执报送，负责人按已知联系渠道核对疑似冲突。若正式任务要求只接受指定名单，改为逐企随机邀请链接，并将邀请绑定企业及批次。

**管理入口**统一放在 /admin 下，Cloudflare Access 自托管应用覆盖 /admin 及全部子路径，包含 /admin/api/v1。核对[父路径与通配符规则](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)，单独的 /admin/* 不覆盖 /admin。仅向指定邮箱开放 [Access 邮箱验证码](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)。Worker 用[团队公钥验证身份](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)，检查 Cf-Access-Jwt-Assertion 签名、签发者、受众、有效期和管理员名单。配置缺失时拒绝管理操作。管理写请求校验 Origin，并限定 JSON。

**数据处理**采用字段白名单、参数化 SQL、文本渲染和显式单元格类型。首批先用合成数据。正式收集前，由负责人依据真实字段确认单位允许的托管位置、访问人、收集用途与保存期。要求境内存储的批次直接使用单位认可的境内环境。联系人等非统计字段按需采集，默认从对外工作簿中移除。

**运行记录**只写请求标识、批次、操作类型、耗时、状态码与 D1 读写指标。正文和身份令牌不入日志，导出文件及备份不进 Git。公开提交按批次和来源短期限流，考虑同一企业多人共享出口，禁止用 IP 判定一企一份。先观察异常量，再决定是否增加人机验证。

**保留与清理**按批次记录到期日。负责人确认归档文件可恢复后，依批准期限清理原报、在线副本和离线备份，记录操作者与数量。正式数据不进入开发库。

### 6.1 一批一负责人，导出按列授权

Access 判断谁能进入管理端。应用再按已验证身份匹配批次 owner_id，覆盖列表、详情、搜索、裁决、导出事件和每页数据。第一版只设批次负责人，创建人即负责人。其他已登录人员无法通过替换批次号、回执号或导出事件号读取数据。运维移交通过受控变更完成，记录新旧负责人和时间。

发布前给每列标明用途、是否必需、是否可导出。新增字段默认不进入对外工作簿。示例中显式配置 column 的三个业务字段即为演示版对外列，正式版本按负责人核定的映射清单生成白名单。排除的列也不得传到导出分页接口，避免只在 Excel 隐藏。模板配置不接受可执行脚本、任意公式或 HTML。日志不记录搜索关键词、企业名称或请求正文。二维码、页面标题和分享链接不含企业标识、草稿、答案或管理令牌。

正式发码前核对用途、统计期、对接人、允许的存储位置、保留期限和授权范围。试填只用虚构数据。恢复备份时先在隔离环境中核对已删除或到期的批次，避免旧备份重新开放已停止的收集。

## 七、Cloudflare 免费版部署

### 7.1 单域名与发布链

拟用 Worker 名 `itei-form`，数据库 `itei-form-prod`，入口 `form.sensor-cloud.org`。二维码固定指向 `https://form.sensor-cloud.org/f/{slug}`，管理入口为 `/admin`。选用自有子域，后续更换托管地点仍可保留纸质二维码。以下为建项时使用的配置示意，域名及资源尚未创建。

```json
{
  "name": "itei-form",
  "main": "worker/src/index.ts",
  "compatibility_date": "2026-10-20",
  "workers_dev": false,
  "preview_urls": false,
  "routes": [{"pattern":"form.sensor-cloud.org","custom_domain":true}],
  "assets": {
    "directory":"./dist",
    "binding":"ASSETS",
    "not_found_handling":"single-page-application",
    "run_worker_first":["/api/*","/admin/api/*"]
  },
  "d1_databases": [{
    "binding":"DB",
    "database_name":"itei-form-prod",
    "database_id":"<创建 D1 后填入>",
    "migrations_dir":"migrations"
  }]
}
```

1. **本地联调。** 使用 npm 锁文件和项目内 Wrangler。创建迁移，执行 `npx wrangler d1 migrations apply itei-form-prod --local`，只写入合成数据。Vite 开发代理同时覆盖两条 API 前缀。构建后用 Wrangler 本地联调刷新深链接，检查未知 API 返回 JSON 404。
2. **首次开通。** 确认子域未占用，运行 `npx wrangler d1 create itei-form-prod`，回填 ID。配置 Access、团队域、AUD、管理员名单，确认公开路径不被全域策略拦截。测试使用独立子域与独立库，测试码不得指向生产批次。
3. **持续发布。** GitHub Actions 只在 main 推送或手动触发时部署，串行执行。PR 仅做校验。仓库 Secrets 保存 CLOUDFLARE_API_TOKEN 和 CLOUDFLARE_ACCOUNT_ID。令牌限定目标账号及区域，授予所需的 Worker 发布、域名绑定、D1 迁移权限。预览和测试分支不读取生产凭证。
4. **流水线顺序。** npm ci → typecheck → Vitest 和本地迁移测试 → Vite build → Wrangler dry-run → 生产备份与兼容性迁移 → deploy → 探活。正式迁移用 `npx wrangler d1 migrations apply itei-form-prod --remote`。先加字段，待旧版本退出后再清理。探活验证静态深链、公开模板、匿名管理被拒及错误路由，不向正式批次塞测试答案。
5. **备份与回退。** 活动期间每日、迁移前和锁定后导出 SQL，示例为 `npx wrangler d1 export itei-form-prod --remote --output=backup.sql`。备份在受控目录立即加密，按批次日期留存，定期导入隔离库核对行数、回执与合计。前端或 Worker 故障恢复上一个通过验证的版本。数据误改先在隔离库复核备份，按回执修复；整库时间点恢复前先停写并保全最新数据。

官方依据包括 [自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)、[静态资源路由](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)、[版本预览开关](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/)、[D1 CLI](https://developers.cloudflare.com/d1/cli-commands/) 与 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)。

### 7.2 用量与容量

| 免费层项目 | 官方额度 | 对本方案的影响 |
|---|---|---|
| [静态资源](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) | 直接由静态资源服务响应的请求免费且不限次数 | 图片、字体、填报页资源直接命中，只有 API 先运行 Worker |
| [Workers](https://developers.cloudflare.com/workers/platform/limits/) | 账号每天 100,000 次动态请求，每次 HTTP 请求 CPU 10 ms | 留意同账号下其他工具的用量。Excel 在管理员电脑生成 |
| [D1 读写](https://developers.cloudflare.com/d1/platform/pricing/) | 每日读 500 万行、写 10 万行，账号总存储 5 GB | 索引也消耗写入和存储。日额度北京时间 08:00 重置 |
| [D1 限制](https://developers.cloudflare.com/d1/platform/limits/) | 免费版单库 500 MB，最多 10 库，时间点恢复 7 天 | 首期一个生产库，测试库隔离。长期归档另存 |

按 1,000 份、每份平均 20 KiB、每份打开一次并成功提交一次、不计前台恢复触发的状态刷新试算，公开链路约 **2,000 次动态请求**，答案正文约 **19.53 MiB**。每条新报在主表写 1 行，加上回执、幂等键、企业索引、游标索引、条件唯一索引，全部首报时约 **6,000 行写入**。这组数未计重试、限流、管理查询、备份、索引体积和其他工具。实际以 D1 meta.rows_read、meta.rows_written、库大小和 Worker CPU 计量为准。测满 50 行明细与最大载荷，检查提交和导出分页都落在预算内。

### 7.3 大陆微信放量条件

[Cloudflare 中国网络](https://developers.cloudflare.com/china-network/)是 Enterprise 另购服务。免费账号绑定自有域名后，仍需用实际收件地区的网络测到提交成功。此前 MDES 默认域名曾在大陆访问不畅，因此在开发第一阶段就验证这项风险。

- 先在测试子域完成预检。发码前用拟正式子域和独立合成试填批次复测，测试数据不得进入正式批次。微信 iOS、Android 各测办公 Wi-Fi、移动、联通、电信，共 8 组。每组冷启动扫码 5 次，共 40 次。记录设备、系统、微信版本、地区、网络、时间、首字段可输入耗时、提交至回执耗时及失败阶段。
- 建议试点门槛为总计至少 39 次完整成功，整体 P90 首字段可填不超过 5 秒、提交至回执不超过 3 秒。计时从微信开始打开链接算起，排除人工填写时间。用成功样本按升序第 ⌈0.9n⌉ 个取值，另报失败数。门槛是工程目标。
- 未达标先按域名连接、静态资源、模板 API、提交 API 分段排查。若问题持续出在网络接入，正式收集改用单位已有合规境内入口，保留域名和路径，迁移 Hono 处理逻辑与 SQLite 数据，替换 D1 适配层及管理认证。切换前暂停收集，核对回执和总数后再发码。备用入口不可用时继续内部试点。

### 7.4 试点现场与故障处理

1. 发码前以试填批次演练微信扫码、长按识别群内图片、点击群内直链、复制到桌面和纸张扫码。核对网址、统计期、截止点与收集人。准备一条纯文字通知，含完整链接和负责人联系方式。
2. 上线前在目标环境以 50 份虚构数据模拟集中截止，按 10 个并发、5 轮运行。强制一部分回包丢失后重试。目标为最终 50 个不同回执、无重复计入、无数据丢失。核对失败阶段、Worker CPU 与 D1 实际读写。容量试验和微信真机试验各自留表。
3. 值守时按请求标识区分“没打开”“内容没保存”“提交未确认”“已收到但需更正”。前两项提供直链和联系渠道。未确认先原键重试，已收到的更正按整份报送处理。不要让企业在群里发送填好的表单截图。
4. 若集中提交期间持续不可用，在原截止前决定是否延长，网页和通知同步更新。旧批已停收时启用关联批次。恢复后按回执逐份对账，再出正式工作簿。

## 八、验收清单

以下均为产品验收用例，初始状态为 **NOT RUN**。本地 SQL 模型试验只验证部分规则，结果单列于工作记录。

| 验收 | 对应需求 | 给定条件与操作 | 预期与验证方式 |
|---|---|---|---|
| AC-001 | FR-001 | 发布 v1，保持旧页打开，再发布 v2，尝试给旧批次发 v2 | 旧码仍显示 v1，错版返回 409，旧答案按原标签导出。集成测试 |
| AC-002 | FR-002 | 扫描打印版和屏幕版 PNG，在电脑粘贴原链接并刷新 | 同批次同题序，首屏无登录、无模板选择页。真机与桌面人工检查 |
| AC-003 | FR-003 | 录 3 行，删中行，末行输负数并绕过前端提交，再改为 0 | 保留首末行，错误定位到新第 2 行。服务端拒绝负数，接受 0。组件及 API 测试 |
| AC-004 | FR-004 | 开启暂存后切微信聊天、杀进程重开、模拟存储被拒和超时 | 同设备同浏览器有记录时提示恢复，拒绝存储时提示，过期、清除及成功后无可恢复内容。真机与时钟模拟 |
| AC-005 | FR-005 | 同键并发两次，模拟已写库但回包丢失，截止后重发原包，再以同键改值 | 仅一条记录，成功重试均为原回执，改值报 409。D1 集成测试 |
| AC-006 | FR-006 | 按第四章先报 A1、B1，再报 A2。停收后按企业搜索并选 A2 | 保持 3 份原报，裁决前待核 1，裁决后只计 A2、B1，保留理由和操作者。端到端测试 |
| AC-007 | FR-007 | 分别在截止前一秒、整秒和手动停收后新报。带待核记录尝试锁定 | 仅截止前且仍开放的成功。待核未清不能锁定，锁定后裁决不可改。数据库集成测试 |
| AC-008 | FR-007 | 导出 A2、B1，回读 XLSX，再用 Excel 与 WPS 打开 | 2 家、3 行、16 台；0012 保留，=A1 为文本。模拟分页中断，不生成半份工作簿 |
| AC-009 | NFR-001 | 执行第七章 40 次真机试点，另测桌面 Edge、Chrome、Safari 与 360 px 窄屏 | 达到试点门槛。中文输入无跳字，软键盘不遮挡、无整页横滚，弱网重试保留已填内容。录屏与计时 |
| AC-010 | NFR-002 | 匿名访问管理页与 API，用错误受众令牌请求数据，再以授权身份导出 | 未授权者拿不到答案，合法身份才可导出。检查响应、日志与导出审计 |
| AC-011 | NFR-003 | 1,000 份合成报送，包含满行与长文本样本。备份并恢复至隔离库 | 无超额或 CPU 错误，逐份回执、校验摘要、企业数、明细和合计一致。记录实测资源消耗 |
| AC-012 | FR-008 | 试填收三份，复制设置并创建正式批，分别扫新旧码 | 正式批从零开始，两个地址不同；旧码仍显示试填标志，导出无串批。端到端测试 |
| AC-013 | FR-008 | 同一法人两个工厂，按企业和按工厂各建一批，在下一年提交上年数据 | 企业模式 1 组，工厂模式 2 组，统计年度不变。检查页面、分组键和工作簿 |
| AC-014 | FR-009 | A1 两条明细，更正只报一条。负责人分别演练保留原报和采用更正 | 企业看到整份替换提示，负责人看到缺行。两种结果分别为 2 行或 1 行，不拼接。端到端测试 |
| AC-015 | FR-010 | 截止前延长两天，原二维码重开；再提前停收并尝试延期 | 旧码显示新时间，留存原时间与操作记录。停收后拒绝延期，补正另开关联批次。时钟测试 |
| AC-016 | FR-011 | 对比空白、0、无产品、无产品却有明细。比例样本 1/2 与 1/8 | 默认模板拒空。允许零申报时保留单位，明细为 0 行；矛盾值拒绝。比例合计 2/10＝20%。规则测试 |
| AC-017 | FR-012 | 锁定后修改模板库标签，模拟分页重复、遗漏，随后正常重导 | 异常导出不落文件。两次正常输出的列序、类型、有效回执和合计一致，均使用旧标签。回读测试 |
| AC-018 | NFR-004 | 管理员在两个窗口用同一修订号分别选 A1、A2，成功请求再发一次 | 仅一项生效，另一项 409，原操作重放返回原结果。审计只增加一次，强制审计失败时整组回滚。集成测试 |
| AC-019 | NFR-004 | 两名合法负责人分别创建批次，交叉请求详情、核报和导出页；检查合法导出 | 无权方看不到记录且无副作用。未授权导出列既不在分页响应也不在工作簿中。检查日志无搜索正文 |
| AC-020 | NFR-005 | 在同一手机创建两份草稿，提交第一份后回退；模拟提交中断后切回微信 | 第二份未被误删，第一份不再回显。未确认请求需主动重试，同键取回原回执。真机与浏览器测试 |

## 九、下一阶段开发计划

按一名全栈开发者、一个主表和一层明细、无需外部系统对接估算，**首个可试填版本约 4 人日，首轮完整试点约 10 人日**。本轮按增加批次隔离、并发裁决和导出核对，将试点由 8 人日调整为 10 人日。估算包含一个正式模板的常规映射，等待模板、场地和网络协调的时间另计。真实模板到达前即可用合成样例开工。

| 顺序 | 人日 | 先写的失败用例 | 最小交付及完成标准 |
|---|---:|---|---|
| G1 入口与连通性 | 1 | 深链接刷新失败、API 返回 HTML、管理路径匿名可读 | 先走本地入口和写入。可用测试子域、独立测试 D1 与 Access 后，再用两台手机分别扫码验证。外部条件不足时继续本地 G2 至 G5 |
| G2 模板与手机录入 | 1.5 | 删中行串值、空值变零、键盘挡住数量框 | 共用模板、移动单列、电脑表格、核对页、可选暂存。先过 AC-003、AC-004、AC-016、AC-020 |
| G3 发布与提交 | 1.5 | 旧页错版、回包丢失重报、截止后新写入 | 能发布合成批次、生成二维码和直链、提交并取得回执。过 AC-001、AC-002、AC-005、AC-012、AC-013 |
| G4 管理与核报 | 2.5 | 重报覆盖首报、未核完仍能锁定、越权查询 | 完成收件列表、裁决、审计与锁定。过 AC-006、AC-007、AC-010、AC-014、AC-015、AC-018、AC-019 |
| G5 汇总与套用原表 | 2 | 企业指标按明细重复累加、编码丢零 | 样例工作簿回读通过 AC-008、AC-017，原表到达后按第四章确认字段和计算规则 |
| G6 试点与恢复 | 1.5 | 微信切后台丢内容、分页缺行、备份无法还原 | 执行 AC-009、AC-011，对照原表抽查两家，记录真机和恢复证据，再扩大发放 |

每个目标走“失败用例 → 最小实现 → 验收通过 → 重构”。每次提交聚焦一个目标，更新关联的需求、技术说明和验收状态。建议首批邀请 3 至 5 家熟悉的企业试填，至少覆盖一家多产品企业和一家用电脑完成填报的企业。

## 十、本次工作记录

### 10.1 已完成的调查

1. 解读启动包中的开发流程、技术栈、设计令牌、文档模板和 21 页 Cloudflare 落地手册。按既有 ITEI 项目核对单域部署、GitHub Actions、浏览器 Office 导出及门户接入方式。
2. 分三路调查完整问卷应用、Cloudflare 原生实现、表单渲染及 Excel 组件。另作七组 GitHub 仓库检索，每组首屏最多 30 项。七组共返回 148 条，按仓库名去重后 147 个原始命中。另一路 17 组检索返回 275 条，去重 241 个原始命中。两组有交叉，分开记录。
3. 七组查询词为 `问卷调查 stars:>50`、`问卷星 stars:>10`、`form builder self-hosted stars:>300`、`cloudflare d1 forms`、`survey form react stars:>100`、`企业填报`、`xlsform web`，均加 `archived:false`。补搜包含 cloudflare d1 survey、form builder cloudflare workers、问卷 微信及表单收集等。剔除代填脚本、抓取器、镜像及无关结果。
4. 以能否复用现有部署、表达重复明细、控制发布版本、按指定口径汇总为筛选条件。重点回看最接近候选的类型定义、提交路由、表结构和部署清单。项目索引覆盖此次可检索且有决策价值的实现，搜索结果会随时间与排名变化。
5. 核对 43 个 GitHub 仓库的 51 个不同页面或文件路径，其中包含 2 个已有 ITEI 项目。另附 21 个平台和组件说明链接。源码链接指向核查时的分支，正式引入依赖时保存版本号与许可证。

### 10.2 初版已执行的验证（v1.0）

| 检查 | 结果与证据 |
|---|---|
| 启动包校验器 | 初始化时按预期报缺少 PRD、TECH_SPEC 和 ACCEPTANCE。补齐后通过必需文件与基础追溯检查 |
| 需求追溯 | 7 条功能需求、3 条非功能需求，映射到 11 条验收用例。对照编号检查双向关系 |
| 数据试验 | SQLite 3.55.0 内存库执行第四章两段 SQL，配合测试脚本共 15 项断言通过。覆盖首次写入、同键重试、同键异文、第二企业、补报、错版、截止点、截止后重试、批次隔离、核对前统计、重复计入约束、提前停收、待核阻止锁定、锁定成功、核对后统计 |
| 对账结果 | 已收 3 份，初始 1 份待核、暂计 12 台。选 A2 后待核清零、排除 1 份，最终 2 家、3 行、16 台 |
| 本地容量与恢复 | 在精简模型上补建批次游标索引。生成 1,000 家虚构企业，每份 50 条明细、数量从 1 到 50，另用测试备注补足每份 JSON 至 20 KiB。原库共 5,161 个 4 KiB 页，约 20.16 MiB。SQL 转储恢复到独立内存库后，1,000 个回执及逐份 SHA-256 全部匹配，50,000 行合计 1,275,000。此值只描述本地样本 |
| 单文件校验 | 检查 10 个章节、表格列数、3 个 JSON 示例、72 个去除锚点后的链接目标及需求与验收的双向映射，均通过 |
| 待验证 | SQL 试验使用合成数据与本地引擎。D1 并发、Worker CPU、Excel 文件回读、Access、微信与大陆网络留在产品验收阶段 |

### 10.3 Git 记录

附件是启动资料，未带 Git 历史。已查阅可见的个人仓库列表，未发现明确对应的现有表单仓库。本次建立独立本地 Git 项目，分批提交到 main，保留既有项目原状。单文件交付按章节汇编，便于保存到知识库。

| 批次 | 本地提交 | 内容 |
|---|---|---|
| 1 | `937bfe7` | PRD，定义填报和对账目标 |
| 2 | `02e75d8` | ADR-001，GitHub 比选与复用决策 |
| 3 | `7774c74` | TECH_SPEC、DATA_MODEL、API、SECURITY |
| 4 | `607d79f` | DEPLOYMENT、ACCEPTANCE |
| 5 | `fd89b84` | WORKLOG、实施计划、验证结果及跨文档校对 |

### 10.4 本轮补充与交接（v1.1）

| 变更 | 依据与影响 |
|---|---|
| 报送对象和时间 | 批次明确统计期、法人或厂区、键字段与试填标志。试填只复制设置。无名单时只报告收到的数量 |
| 更正与延期 | 默认整份替换，明确少报明细的后果。开放期可延期，停收后另开关联批次。两批不能直接相加 |
| 草稿与权限 | 成功时只清本次草稿。批次负责人、修订号与导出列白名单分别约束谁能访问、谁的改动生效、哪些列能带出 |
| 新增验证 | 12 条功能需求、5 条非功能需求，共 20 条产品验收用例，全部对应开发目标。产品状态仍为 NOT RUN |
| SQL 修正 | 将命名参数改为 D1 支持的序号参数。离线脚本执行第四章的 SQL，复验原 15 项并增加主表行和明细行两个比对，共 17 项通过 |
| 体量复验 | 1,000 份合成报表、50,000 行明细，原库和恢复库的内容摘要、回执与数量合计 1,275,000 一致。尚未测量云端性能 |
| 交接材料 | 包含分章文档、合订本、启动提示词、Git 历史、示例模板、输入与预期结果、接口变体、离线脚本、字段映射和真机记录空表。通用开发启动包由项目所有者另备 |

本轮本地提交依次为 `6e29cc5`（业务口径与验收）、`018cdcf`（样例与检查）`c0b6cc8`（交接说明）及最终校对提交。项目包内的 Git bundle 可还原完整历史。

**给接手人的首次任务**　在项目根目录运行 `python scripts/check.py --volume`，核对样例。随后为正式 Web 流程写首个失败测试。应先证明一次技术重试不会多算，再证明一次完整更正会替换旧明细。使用独立的少行更正样例时，甲企业只有 4 台，乙企业 7 台，预期 2 家、2 行、11 台。该场景已提供验收数据，仍需应用层验证。
