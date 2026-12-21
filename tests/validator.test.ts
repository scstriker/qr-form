import { describe, expect, it } from 'vitest';
import type { SubmitFileRef } from '../shared/schema-types';
import {
  ENTERPRISE_TYPE_OPTIONS,
  EVIDENCE_ZIP_FIELD_ID,
  FILL_GUIDE_EXAMPLES,
  FORM_TEMPLATE,
  MAX_SUBFORMS_COUNT,
  MAX_SUBMIT_PAYLOAD_BYTES,
  MAX_ZIP_UPLOAD_BYTES,
  MEDICAL_TEMPLATE_VERSION,
  PART_CATEGORIES,
  PRODUCT_TYPE_OPTIONS,
  PROJECT_QUOTA_LIMIT_BYTES,
  TECHNICAL_FIELD_DEFS,
  WHOLE_SUBFORM_CATEGORIES,
  extractPrimaryLabel,
  getPrimaryLabelField,
  isMedicalSubmissionAnswers,
} from '../shared/template';
import {
  validateStep1Registration,
  validateSubmissionPayload,
} from '../shared/validator';

const VALID_ZIP_UUID_1 = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
const VALID_ZIP_UUID_2 = 'a12bc34d-58cc-4372-8567-0e02b2c3d480';

function makeValidTechnicalFields(overrides: Record<string, unknown> = {}) {
  return {
    techItem: '双C形臂血管造影X射线机',
    indicator: '空间分辨率\n动态范围\n图像采集速率',
    intl: '德国西门子ARTIS icono biplane产品：\n空间分辨率≥5lp/mm\n动态范围16bit\n像素尺寸≤154μm',
    domestic: '联影单C形臂DSA产品uAngio 960：\n空间分辨率3.25lp/mm\n动态范围16bit\n图像采集速率30fps',
    goal2030: '空间分辨率≥4.5lp/mm\n动态范围≥16bit\n图像采集速率≥30fps',
    goal2035: '空间分辨率≥5.5lp/mm\n动态范围≥16bit\n图像采集速率≥60fps',
    evidence: 'https://www.nmpa.gov.cn/datasearch/example-record',
    ...overrides,
  };
}

function makeValidWholePayload() {
  const files: SubmitFileRef[] = [
    { fileId: VALID_ZIP_UUID_1, fieldId: EVIDENCE_ZIP_FIELD_ID },
  ];
  return {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'whole',
      enterprise: '  上海联影医疗科技   股份有限公司  ',
      contactName: '  张明远  ',
      phone: '13812345678',
      productName: '  血管造影X射线机（DSA）  ',
      productType: '短板产品',
      whole: makeValidTechnicalFields(),
      subforms: [
        {
          category: '关键零部件',
          ...makeValidTechnicalFields({
            techItem: 'DSA数字平板探测器',
            indicator: '有效采集面积\n最大帧速率\n像素尺寸',
            intl: '美国Varex PaxScan 3030X：\n有效采集面积≥298mm×298mm；\n最大帧速率≥15fps；\n像素尺寸≤194μm',
            domestic: '奕瑞科技Pluto 0909X：\n有效采集面积≥300mm×400mm；\n像素尺寸≤150μm',
            goal2030: '有效采集面积≥300mm×400mm\n最大帧速率≥45fps\n像素尺寸≤120μm',
            goal2035: '有效采集面积≥400mm×400mm\n最大帧速率≥60fps\n像素尺寸≤100μm',
            evidence: '',
          }),
        },
      ],
    },
    files,
  };
}

function makeValidPartPayload() {
  const files: SubmitFileRef[] = [];
  return {
    answers: {
      templateVersion: MEDICAL_TEMPLATE_VERSION,
      enterpriseType: 'part',
      enterprise: '上海奕瑞光电子科技股份有限公司',
      contactName: '李华',
      phone: '13987654321',
      productName: 'CMOS数字化X射线平板探测器',
      category: '关键元器件（芯片级别）',
      supportingMachine: '双C形臂血管造影X射线机\n移动式C形臂X射线机',
      part: makeValidTechnicalFields({
        techItem: '模拟前端AFE（DSA用ASIC芯片）',
        evidence: '',
      }),
    },
    files,
  };
}

describe('Batch 1-A: 高端医疗装备产品征集 — 模板字典与类型守卫契约 (shared/template.ts)', () => {
  it('导出精确常量、两套所属环节顺序、7 项原表逐字表头及 evidenceZip 唯一附件定义', () => {
    expect(MEDICAL_TEMPLATE_VERSION).toBe('medical-equip-v1');
    expect(MAX_ZIP_UPLOAD_BYTES).toBe(10_000_000);
    expect(PROJECT_QUOTA_LIMIT_BYTES).toBe(5_000_000_000);
    expect(MAX_SUBMIT_PAYLOAD_BYTES).toBe(262_144);
    expect(MAX_SUBFORMS_COUNT).toBe(30);
    expect(EVIDENCE_ZIP_FIELD_ID).toBe('evidenceZip');

    expect(ENTERPRISE_TYPE_OPTIONS).toEqual([
      { value: 'whole', label: '整机企业' },
      { value: 'part', label: '零部件企业' },
      { value: 'hospital', label: '医疗机构' },
    ]);
    expect(PRODUCT_TYPE_OPTIONS).toEqual([
      { value: '短板产品', label: '短板产品' },
      { value: '创新产品', label: '创新产品' },
    ]);

    // 整机配套顺序 vs 独立部件顺序（第 2、3 项严格对调）
    expect(WHOLE_SUBFORM_CATEGORIES).toEqual([
      '关键零部件',
      '关键材料',
      '关键元器件（芯片级别）',
      '关键试剂（必须是装备配套试剂）',
      '关键耗材（必须是装备配套耗材）',
    ]);
    expect(PART_CATEGORIES).toEqual([
      '关键零部件',
      '关键元器件（芯片级别）',
      '关键材料',
      '关键试剂（必须是装备配套试剂）',
      '关键耗材（必须是装备配套耗材）',
    ]);

    expect(TECHNICAL_FIELD_DEFS.map((d) => d.excelHeader)).toEqual([
      '主要产品/技术',
      '指标名称\n（参数必须是核心技术指标）',
      '国际当前\n先进指标水平\n（国家+机构，产品）\n必须是企业的产品，有型号，已备案',
      '国内当前指标水平\n（机构，产品/样机）',
      '阶段性目标（2030）',
      '最终目标（2035）',
      '证明材料\n（链接，截图）',
    ]);

    expect(FILL_GUIDE_EXAMPLES.whole.disclaimer).toContain('仅供');
    expect(FILL_GUIDE_EXAMPLES.part.disclaimer).toContain('仅供');

    expect(FORM_TEMPLATE.templateId).toBe('itei-medical-equip-2026-v1');
    expect(FORM_TEMPLATE.defaultSlug).toBe('instrument-survey-2026');
    expect(FORM_TEMPLATE.title).toBe('高端医疗装备征集与需求调研');
    expect(FORM_TEMPLATE.subtitle).toBe('');

    const primaryField = getPrimaryLabelField(FORM_TEMPLATE);
    expect(primaryField?.id).toBe('enterprise');
    expect(primaryField?.excelColumn).toBe('企业名称');

    const fileFields = FORM_TEMPLATE.fields.filter((f) => f.type === 'file');
    expect(fileFields).toHaveLength(1);
    expect(fileFields[0]).toMatchObject({
      id: 'evidenceZip',
      label: '证明材料压缩包',
      accept: ['zip'],
      maxCount: 1,
      maxSizeMB: 10,
      excelColumn: '证明材料压缩包',
    });
  });

  it('isMedicalSubmissionAnswers 与 extractPrimaryLabel 准确区分正式征集数据与历史演示数据', () => {
    const validWholeRes = validateSubmissionPayload(FORM_TEMPLATE, makeValidWholePayload());
    expect(validWholeRes.success).toBe(true);
    if (validWholeRes.success) {
      expect(isMedicalSubmissionAnswers(validWholeRes.data.answers)).toBe(true);
      expect(extractPrimaryLabel(FORM_TEMPLATE, validWholeRes.data.answers)).toBe(
        '上海联影医疗科技 股份有限公司',
      );
    }

    const validPartRes = validateSubmissionPayload(FORM_TEMPLATE, makeValidPartPayload());
    expect(validPartRes.success).toBe(true);
    if (validPartRes.success) {
      expect(isMedicalSubmissionAnswers(validPartRes.data.answers)).toBe(true);
    }

    // 历史扁平演示数据应返回 false，但 extractPrimaryLabel 仍兼容读取 companyName
    const legacyDemoAnswers = {
      companyName: '北京历史演示仪器有限公司',
      creditCode: '91110108551385082Q',
    };
    expect(isMedicalSubmissionAnswers(legacyDemoAnswers)).toBe(false);
    expect(isMedicalSubmissionAnswers(null)).toBe(false);
    expect(isMedicalSubmissionAnswers({ enterpriseType: 'whole' })).toBe(false);
    expect(extractPrimaryLabel(FORM_TEMPLATE, legacyDemoAnswers)).toBe('北京历史演示仪器有限公司');
  });
});

describe('Batch 1-A: 第 1 步单位登记即时校验 (validateStep1Registration)', () => {
  it('通过合法的整机/部件第 1 步信息并压缩企业名称连续空白', () => {
    const res = validateStep1Registration({
      enterpriseType: 'whole',
      enterprise: '  北京万东医疗   科技股份有限公司  ',
      contactName: '  王工  ',
      phone: ' 13600136000 ',
    });
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data).toEqual({
        enterpriseType: 'whole',
        enterprise: '北京万东医疗 科技股份有限公司',
        contactName: '王工',
        phone: '13600136000',
      });
    }
  });

  it('拒绝非法企业类型、超长企业名(>80)/联系人(>30)、单行换行注入及非法手机号，错误均以 错误： 开头', () => {
    const bad = validateStep1Registration({
      enterpriseType: 'distributor',
      enterprise: '企'.repeat(81),
      contactName: '名'.repeat(31),
      phone: '12345678901',
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.message.startsWith('错误：')).toBe(true);
      expect(bad.fieldErrors.enterpriseType).toMatch(/^错误：/);
      expect(bad.fieldErrors.enterprise).toMatch(/^错误：/);
      expect(bad.fieldErrors.contactName).toMatch(/^错误：/);
      expect(bad.fieldErrors.phone).toMatch(/^错误：/);
    }

    const newlineInSingleLine = validateStep1Registration({
      enterpriseType: 'part',
      enterprise: '甲企业\n乙企业',
      contactName: '张\n三',
      phone: '13800138000',
    });
    expect(newlineInSingleLine.success).toBe(false);
    if (!newlineInSingleLine.success) {
      expect(newlineInSingleLine.fieldErrors.enterprise).toMatch(/^错误：/);
      expect(newlineInSingleLine.fieldErrors.contactName).toMatch(/^错误：/);
    }
  });
});

describe('Batch 1-A: 整机侧与部件侧全量同构校验 (validateSubmissionPayload)', () => {
  it('整机侧：支持无配套（subforms: []）、多条同类别配套、全部 evidence 留空且 files: []，并完整保留多行 \\n 与 μm/≥/≤ 符号', () => {
    // 1. 无配套 subforms: [] + 全部 evidence 为空/未填 + files: []
    const noSubformsPayload = {
      answers: {
        enterpriseType: 'whole',
        enterprise: '深圳迈瑞生物医疗电子股份有限公司',
        contactName: '陈工',
        phone: '15811223344',
        productName: '超高场 7.0T 磁共振成像系统',
        productType: '创新产品',
        whole: makeValidTechnicalFields({
          indicator: '静磁场均匀度\n体素空间分辨率\n梯度切换率',
          intl: '德国Siemens Magnetom Terra 7T：\n空间分辨率≤200μm\n均匀度≤0.1ppm\n信噪比≥100',
          evidence: undefined,
        }),
        subforms: [],
      },
      files: [],
    };

    const resEmptySub = validateSubmissionPayload(FORM_TEMPLATE, noSubformsPayload);
    expect(resEmptySub.success).toBe(true);
    if (resEmptySub.success) {
      expect(resEmptySub.data.previousReceipt).toBeNull();
      expect(resEmptySub.data.files).toEqual([]);
      expect(resEmptySub.data.answers.templateVersion).toBe('medical-equip-v1');
      expect(resEmptySub.data.answers.enterpriseType).toBe('whole');
      if (resEmptySub.data.answers.enterpriseType === 'whole') {
        expect(resEmptySub.data.answers.subforms).toEqual([]);
        expect(resEmptySub.data.answers.whole.evidence).toBe('');
        expect(resEmptySub.data.answers.whole.indicator).toBe(
          '静磁场均匀度\n体素空间分辨率\n梯度切换率',
        );
        expect(resEmptySub.data.answers.whole.intl).toContain('≤200μm');
        expect(resEmptySub.data.answers.whole.intl).toContain('≥100');
      }
    }

    // 2. 多条同类别配套（如 2 条“关键零部件”）+ 1 个合法 evidenceZip
    const duplicateCategoryPayload = makeValidWholePayload();
    duplicateCategoryPayload.answers.subforms.push({
      category: '关键零部件',
      ...makeValidTechnicalFields({
        techItem: '大热容量液态金属轴承CT球管',
        evidence: '',
      }),
    });

    const resDupCat = validateSubmissionPayload(FORM_TEMPLATE, duplicateCategoryPayload);
    expect(resDupCat.success).toBe(true);
    if (resDupCat.success && resDupCat.data.answers.enterpriseType === 'whole') {
      expect(resDupCat.data.answers.subforms).toHaveLength(2);
      expect(resDupCat.data.answers.subforms[0]?.category).toBe('关键零部件');
      expect(resDupCat.data.answers.subforms[1]?.category).toBe('关键零部件');
      expect(resDupCat.data.files).toEqual([
        { fileId: VALID_ZIP_UUID_1, fieldId: 'evidenceZip' },
      ]);
    }
  });

  it('部件侧：严格校验 supportingMachine（缺省或纯空白拒绝，300 字通过，301 字拒绝），且 5 类 PART_CATEGORIES 全部可交', () => {
    for (const category of PART_CATEGORIES) {
      const payload = makeValidPartPayload();
      payload.answers.category = category;
      payload.answers.supportingMachine = '配'.repeat(300);
      const res = validateSubmissionPayload(FORM_TEMPLATE, payload);
      expect(res.success).toBe(true);
      if (res.success && res.data.answers.enterpriseType === 'part') {
        expect(res.data.answers.category).toBe(category);
        expect(res.data.answers.supportingMachine).toHaveLength(300);
      }
    }

    // 缺省或纯空白拒绝
    for (const emptyVal of [undefined, '', '   \n\t  ']) {
      const badEmpty = makeValidPartPayload();
      (badEmpty.answers as Record<string, unknown>).supportingMachine = emptyVal;
      const res = validateSubmissionPayload(FORM_TEMPLATE, badEmpty);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.fieldErrors.supportingMachine).toMatch(/^错误：/);
      }
    }

    // 301 字拒绝
    const over300 = makeValidPartPayload();
    over300.answers.supportingMachine = '超'.repeat(301);
    const resOver = validateSubmissionPayload(FORM_TEMPLATE, over300);
    expect(resOver.success).toBe(false);
    if (!resOver.success) {
      expect(resOver.fieldErrors.supportingMachine).toMatch(/^错误：.*300/);
    }
  });

  it('精确错误路径定位：subforms.0.category、subforms.1.intl、whole.intl、whole.techItem(>300)、part.techItem', () => {
    const payload = makeValidWholePayload();
    payload.answers.whole.intl = '   ';
    payload.answers.whole.techItem = '技'.repeat(301);
    payload.answers.subforms = [
      {
        category: '非法环节名称',
        ...makeValidTechnicalFields(),
      },
      {
        category: '关键材料',
        ...makeValidTechnicalFields({ intl: '   \n  ' }),
      },
    ];

    const res = validateSubmissionPayload(FORM_TEMPLATE, payload);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.message.startsWith('错误：')).toBe(true);
      expect(res.fieldErrors['whole.intl']).toMatch(/^错误：/);
      expect(res.fieldErrors['whole.techItem']).toMatch(/^错误：.*300/);
      expect(res.fieldErrors['subforms.0.category']).toMatch(/^错误：/);
      expect(res.fieldErrors['subforms.1.intl']).toMatch(/^错误：/);
      expect(res.fieldErrors['subforms.0.intl']).toBeUndefined();
    }

    const partPayload = makeValidPartPayload();
    partPayload.answers.part.techItem = '';
    partPayload.answers.part.indicator = '指'.repeat(4001);
    const partRes = validateSubmissionPayload(FORM_TEMPLATE, partPayload);
    expect(partRes.success).toBe(false);
    if (!partRes.success) {
      expect(partRes.fieldErrors['part.techItem']).toMatch(/^错误：/);
      expect(partRes.fieldErrors['part.indicator']).toMatch(/^错误：.*4000/);
    }
  });

  it('安全拒绝：跨侧字段混入、额外主产品数组(machines/products)、subforms 残留临时 id、多附件、错误 fieldId、非法手机号、超长名称与非空 previousReceipt', () => {
    // 1. 整机侧混入 supportingMachine / part / category
    for (const crossKey of ['supportingMachine', 'part', 'category']) {
      const wholeWithPartKey = makeValidWholePayload();
      (wholeWithPartKey.answers as Record<string, unknown>)[crossKey] = '污染值';
      const res = validateSubmissionPayload(FORM_TEMPLATE, wholeWithPartKey);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.fieldErrors[crossKey]).toMatch(/^错误：/);
      }
    }

    // 2. 部件侧混入 subforms / whole / productType
    for (const crossKey of ['subforms', 'whole', 'productType']) {
      const partWithWholeKey = makeValidPartPayload();
      (partWithWholeKey.answers as Record<string, unknown>)[crossKey] = [];
      const res = validateSubmissionPayload(FORM_TEMPLATE, partWithWholeKey);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.fieldErrors[crossKey]).toMatch(/^错误：/);
      }
    }

    // 3. 注入额外主产品数组 machines / products 或旧原型 attachments
    for (const extraKey of ['machines', 'products', 'attachments']) {
      const withExtra = makeValidWholePayload();
      (withExtra.answers as Record<string, unknown>)[extraKey] = [];
      const res = validateSubmissionPayload(FORM_TEMPLATE, withExtra);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.fieldErrors[extraKey]).toMatch(/^错误：/);
      }
    }

    const withOuterAttachments = {
      ...makeValidWholePayload(),
      attachments: [],
    };
    const resOuter = validateSubmissionPayload(FORM_TEMPLATE, withOuterAttachments);
    expect(resOuter.success).toBe(false);

    // 4. subforms[0] 残留前端 UI 临时 id 字段必须直接拒绝
    const withUiTempId = makeValidWholePayload();
    (withUiTempId.answers.subforms[0] as Record<string, unknown>).id = 'temp-row-1';
    const resTempId = validateSubmissionPayload(FORM_TEMPLATE, withUiTempId);
    expect(resTempId.success).toBe(false);
    if (!resTempId.success) {
      expect(resTempId.fieldErrors['subforms.0.id']).toMatch(/^错误：/);
    }

    // 5. 多附件（files.length === 2）拒绝并写 fieldErrors['files']
    const twoFiles = makeValidWholePayload();
    twoFiles.files = [
      { fileId: VALID_ZIP_UUID_1, fieldId: 'evidenceZip' },
      { fileId: VALID_ZIP_UUID_2, fieldId: 'evidenceZip' },
    ];
    const resTwoFiles = validateSubmissionPayload(FORM_TEMPLATE, twoFiles);
    expect(resTwoFiles.success).toBe(false);
    if (!resTwoFiles.success) {
      expect(resTwoFiles.fieldErrors.files).toMatch(/^错误：/);
    }

    // 6. 错误 fieldId 或非法 UUIDv4 拒绝并写 fieldErrors['files']
    const wrongFieldId = makeValidWholePayload();
    wrongFieldId.files = [{ fileId: VALID_ZIP_UUID_1, fieldId: 'qualificationFiles' }];
    const resWrongField = validateSubmissionPayload(FORM_TEMPLATE, wrongFieldId);
    expect(resWrongField.success).toBe(false);
    if (!resWrongField.success) {
      expect(resWrongField.fieldErrors.files).toMatch(/^错误：/);
    }

    const badUuid = makeValidWholePayload();
    badUuid.files = [{ fileId: 'not-a-valid-uuid-v4', fieldId: 'evidenceZip' }];
    const resBadUuid = validateSubmissionPayload(FORM_TEMPLATE, badUuid);
    expect(resBadUuid.success).toBe(false);
    if (!resBadUuid.success) {
      expect(resBadUuid.fieldErrors.files).toMatch(/^错误：/);
    }

    // 7. 非法手机号、超长企业名(>80)、超长联系人姓名(>30)、超长产品名(>200)
    const badIdentity = makeValidWholePayload();
    badIdentity.answers.phone = '010-63261234';
    badIdentity.answers.enterprise = '华'.repeat(81);
    badIdentity.answers.contactName = '张'.repeat(31);
    badIdentity.answers.productName = '品'.repeat(201);
    const resBadId = validateSubmissionPayload(FORM_TEMPLATE, badIdentity);
    expect(resBadId.success).toBe(false);
    if (!resBadId.success) {
      expect(resBadId.fieldErrors.phone).toMatch(/^错误：/);
      expect(resBadId.fieldErrors.enterprise).toMatch(/^错误：/);
      expect(resBadId.fieldErrors.contactName).toMatch(/^错误：/);
      expect(resBadId.fieldErrors.productName).toMatch(/^错误：/);
    }

    // 8. 非空 previousReceipt 必须拒绝；null / undefined / '' 标准化为 null
    const nonEmptyPrev = {
      ...makeValidWholePayload(),
      previousReceipt: 'F261217-OLDRECEIPT',
    };
    const resPrev = validateSubmissionPayload(FORM_TEMPLATE, nonEmptyPrev);
    expect(resPrev.success).toBe(false);
    if (!resPrev.success) {
      expect(resPrev.fieldErrors.previousReceipt).toMatch(/^错误：/);
    }

    for (const emptyPrev of [undefined, null, '', '   ']) {
      const okPrev = {
        ...makeValidWholePayload(),
        previousReceipt: emptyPrev,
      };
      const okRes = validateSubmissionPayload(FORM_TEMPLATE, okPrev);
      expect(okRes.success).toBe(true);
      if (okRes.success) {
        expect(okRes.data.previousReceipt).toBeNull();
      }
    }
  });

  it('容量与规模验证：15 项中文多行配套子表单 UTF-8 序列化体积在 256 KiB 内完整通过校验', () => {
    const fifteenSubforms = Array.from({ length: 15 }, (_, idx) => {
      const category = WHOLE_SUBFORM_CATEGORIES[idx % WHOLE_SUBFORM_CATEGORIES.length]!;
      return {
        category,
        techItem: `核心配套部件与芯片子系统第 ${idx + 1} 项（高精密多通道阵列模块）`,
        indicator:
          '空间分辨率（lp/mm）\n像素尺寸（μm）\n最大帧速率（fps）\n模数转换有效位数（bit）\n连续工作平均无故障时间（MTBF）',
        intl: `德国西门子与美国Varex已备案商用产品 Model-${idx + 1}00X：\n空间分辨率≥5.0lp/mm；\n像素尺寸≤100μm；\n最大帧速率≥60fps；\n有效位数≥16bit；\nMTBF≥15000h`,
        domestic: `国内科研院所及头部医疗装备企业工程样机 Proto-${idx + 1}：\n空间分辨率≥3.8lp/mm；\n像素尺寸≤140μm；\n最大帧速率≥45fps；\n有效位数≥14bit；\nMTBF≥8000h`,
        goal2030:
          '空间分辨率≥4.8lp/mm\n像素尺寸≤110μm\n最大帧速率≥60fps\n有效位数≥16bit\nMTBF≥12000h',
        goal2035:
          '空间分辨率≥5.5lp/mm\n像素尺寸≤85μm\n最大帧速率≥90fps\n有效位数≥18bit\nMTBF≥20000h',
        evidence: `附件压缩包对应目录 /0${idx + 1}_第三方检测报告与备案凭证/`,
      };
    });

    const largePayload = makeValidWholePayload();
    largePayload.answers.subforms = fifteenSubforms;

    const utf8Bytes = new TextEncoder().encode(JSON.stringify(largePayload)).byteLength;
    expect(utf8Bytes).toBeGreaterThan(15_000);
    expect(utf8Bytes).toBeLessThan(MAX_SUBMIT_PAYLOAD_BYTES);

    const res = validateSubmissionPayload(FORM_TEMPLATE, largePayload);
    expect(res.success).toBe(true);
    if (res.success && res.data.answers.enterpriseType === 'whole') {
      expect(res.data.answers.subforms).toHaveLength(15);
      expect(res.data.answers.subforms[14]?.techItem).toContain('第 15 项');
    }

    // 超过 30 项配套子表单（31 项）应被拒绝
    const overflowPayload = makeValidWholePayload();
    overflowPayload.answers.subforms = Array.from({ length: 31 }, () => ({
      category: '关键零部件' as const,
      ...makeValidTechnicalFields(),
    }));
    const resOverflow = validateSubmissionPayload(FORM_TEMPLATE, overflowPayload);
    expect(resOverflow.success).toBe(false);
    if (!resOverflow.success) {
      expect(resOverflow.fieldErrors.subforms).toMatch(/^错误：.*30/);
    }
  });
});

describe('business text formatting', () => {
  it.each([
    { phone: [[0, 1, 'sup']] },
    { 'subforms.1.techItem': [[0, 1, 'sup']] },
    { 'whole.indicator': [[0, 2, 'sup'], [1, 3, 'sub']] },
    { 'whole.indicator': [[0, 2, 'bold']] },
    { 'whole.indicator': [[-1, 1, 'sup']] },
    { 'whole.indicator': [[0, 999, 'sup']] },
    { productName: [[0, 1, 'sup']] }, // cannot split a surrogate pair
  ])('rejects invalid ranges %j', (scripts) => {
    const payload = makeValidWholePayload();
    const answers = { ...payload.answers, productName: '\u{1D70B}射线', subforms: payload.answers.subforms.slice(0, 1), scripts };
    const result = validateSubmissionPayload(FORM_TEMPLATE, { ...payload, answers });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.fieldErrors._form).toContain('上下标');
  });

  it('maps marks through hospital whitespace normalization and remains stable on server validation', () => {
    const answers = {
      enterpriseType: 'hospital', hospitalName: '医院', department: '科室', expertName: '姓名',
      title: '职称', phone: '13800138001',
      demands: [{
        equipmentName: '  CT   P额定 ', targetDisease: '疾病', currentOrigin: '暂未配置',
        brandAndYear: '', existingProblems: '', futureRequirements: ' 10-6 ', willingToTrial: '愿意',
      }],
      scripts: { 'demands.0.equipmentName': [[8, 10, 'sub']], 'demands.0.futureRequirements': [[3, 5, 'sup']] },
    };
    const result = validateSubmissionPayload(FORM_TEMPLATE, { answers, files: [] });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.answers.scripts).toEqual({
      'demands.0.equipmentName': [[4, 6, 'sub']], 'demands.0.futureRequirements': [[2, 4, 'sup']],
    });
    expect(validateSubmissionPayload(FORM_TEMPLATE, result.data)).toEqual(result);
  });
});
