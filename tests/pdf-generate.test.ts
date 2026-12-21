import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import type {
  HospitalSubmissionAnswers,
  PartSubmissionAnswers,
  WholeSubmissionAnswers,
} from '../shared/schema-types';
import {
  HOSPITAL_TABLE_HEADERS,
  PART_TABLE_HEADERS,
  WHOLE_TABLE_HEADERS,
  blankTemplatesForSide,
} from '../shared/pdf/catalog';
import {
  filledPdfFilename,
  generateBlankTemplatePdf,
  generateFilledSubmissionPdf,
} from '../shared/pdf/generate';

const ROOT = path.resolve(__dirname, '..');
const FONT = new Uint8Array(
  readFileSync(path.join(ROOT, 'src/assets/fonts/NotoSansSC-Regular.ttf')),
);
const SAMPLE_DIR = path.join(ROOT, 'artifacts/pdf-samples');

function wholeAnswers(): WholeSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'whole',
    enterprise: '示例整机医疗装备有限公司',
    contactName: '王工',
    phone: '13800138000',
    productName: '双C形臂血管造影X射线机',
    productType: '短板产品',
    whole: {
      techItem: '双C形臂血管造影X射线机',
      indicator: 'P额定\n灵敏度10−6',
      intl: '德国示例企业已备案型号：空间分辨率≥5lp/mm',
      domestic: '国内暂无对标整机产品',
      goal2030: 'P额定达到阶段目标',
      goal2035: '灵敏度优于10−6',
      evidence: '公开备案链接 https://example.test/device/very-long-path-segment',
    },
    subforms: [
      {
        category: '关键零部件',
        techItem: 'DSA数字平板探测器',
        indicator: '像素尺寸',
        intl: '美国示例型号 ≤194μm',
        domestic: '国内样机 ≤150μm',
        goal2030: '像素尺寸目标',
        goal2035: '像素尺寸目标',
        evidence: '',
      },
    ],
    scripts: {
      'whole.indicator': [
        [1, 3, 'sub'],
        [9, 11, 'sup'],
      ],
    },
  };
}

function partAnswers(): PartSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'part',
    enterprise: '示例零部件有限公司',
    contactName: '李工',
    phone: '13900139000',
    productName: 'DSA数字平板探测器',
    category: '关键零部件',
    supportingMachine: '双C形臂血管造影X射线机（DSA）',
    part: {
      techItem: 'DSA数字平板探测器',
      indicator: '有效采集面积',
      intl: '美国示例产品',
      domestic: '国内示例产品',
      goal2030: '阶段目标',
      goal2035: '最终目标',
      evidence: '注册证号示例',
    },
  };
}

function hospitalAnswers(): HospitalSubmissionAnswers {
  return {
    templateVersion: MEDICAL_TEMPLATE_VERSION,
    enterpriseType: 'hospital',
    hospitalName: '示例大学附属医院',
    department: '放射科',
    expertName: '赵医师',
    title: '主任医师',
    phone: '13700137000',
    demands: [
      {
        equipmentName: '双C形臂血管造影X射线机',
        targetDisease: '急性缺血性脑卒中取栓',
        currentOrigin: '暂未配置',
        brandAndYear: '',
        existingProblems: '本院暂未配置，基层转诊时间长',
        futureRequirements: '低剂量高帧率采集，空间分辨率优于P额定对应指标',
        willingToTrial: '愿意',
      },
    ],
    scripts: {
      'demands.0.futureRequirements': [[17, 19, 'sub']],
    },
  };
}

describe('PDF blank templates and filled submission rendering', () => {
  it('maps 2/1/1 blank downloads and original-table headers', () => {
    expect(blankTemplatesForSide('whole').map((item) => item.filename)).toEqual([
      '整机产品征集表.pdf',
      '配套零部件征集表.pdf',
    ]);
    expect(blankTemplatesForSide('part').map((item) => item.filename)).toEqual([
      '零部件产品征集表.pdf',
    ]);
    expect(blankTemplatesForSide('hospital').map((item) => item.filename)).toEqual([
      '高端医疗装备需求调研表.pdf',
    ]);
    expect(WHOLE_TABLE_HEADERS).toHaveLength(11);
    expect(PART_TABLE_HEADERS).toHaveLength(10);
    expect(HOSPITAL_TABLE_HEADERS).toHaveLength(13);
    expect(filledPdfFilename('F261221-TEST')).toBe('回执及填报表-F261221-TEST.pdf');
  });

  it('generates four blank templates and three filled PDFs with Chinese text', async () => {
    mkdirSync(SAMPLE_DIR, { recursive: true });
    mkdirSync(path.join(ROOT, 'public/templates'), { recursive: true });

    const blanks = [
      ['whole', '整机产品征集表.pdf'],
      ['whole-supporting', '配套零部件征集表.pdf'],
      ['part', '零部件产品征集表.pdf'],
      ['hospital', '高端医疗装备需求调研表.pdf'],
    ] as const;

    for (const [kind, filename] of blanks) {
      const bytes = await generateBlankTemplatePdf(kind, FONT);
      expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(bytes.byteLength).toBeGreaterThan(1000);
      writeFileSync(path.join(SAMPLE_DIR, filename), bytes);
      writeFileSync(path.join(ROOT, 'public/templates', filename), bytes);
    }

    const filled = [
      [
        '回执及填报表-F261221-WHOLE.pdf',
        {
          receipt: 'F261221-WHOLE',
          seq: 201,
          submittedAt: 1_797_800_000,
          answers: wholeAnswers(),
          attachment: { originalName: '整机证明材料.zip', sizeBytes: 2048 },
          fontBytes: FONT,
        },
      ],
      [
        '回执及填报表-F261221-PART.pdf',
        {
          receipt: 'F261221-PART',
          seq: 202,
          submittedAt: 1_797_800_100,
          answers: partAnswers(),
          attachment: null,
          fontBytes: FONT,
        },
      ],
      [
        '回执及填报表-F261221-HOSP.pdf',
        {
          receipt: 'F261221-HOSP',
          seq: 203,
          submittedAt: 1_797_800_200,
          answers: hospitalAnswers(),
          attachment: null,
          fontBytes: FONT,
        },
      ],
    ] as const;

    for (const [filename, input] of filled) {
      const bytes = await generateFilledSubmissionPdf(input);
      expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(bytes.byteLength).toBeGreaterThan(2000);
      writeFileSync(path.join(SAMPLE_DIR, filename), bytes);
    }
  }, 60_000);
});
