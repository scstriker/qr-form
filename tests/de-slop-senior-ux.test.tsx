// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppShell } from '../src/components/AppShell';
import { ITEI_ANTD_THEME } from '../src/theme/antd-theme';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got ${hex}`);
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexToRgb(hex).map((c) =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractCssVarHex(css: string, varName: string): string {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${escaped}\\s*:\\s*(#[0-9a-fA-F]{6})\\b`).exec(css);
  if (!m || !m[1]) {
    throw new Error(`Missing CSS hex token ${varName}`);
  }
  return m[1].toLowerCase();
}

describe('Batch 1 (TDD): 全局 4 档适老化字号、2 档字重、WCAG 2.2 高对比度令牌与去 AI 装饰样式', () => {
  it('1. 锁定 4 档字号令牌 (14/16/18/24px) 与 2 档字重 (400/700)，样式表与主题配置零 12px/13px/15px 与零 500/600 字重', () => {
    const tokensCss = readRepoFile('src/styles/itei-tokens.css');
    const appCss = readRepoFile('src/styles/app.css');
    const themeTs = readRepoFile('src/theme/antd-theme.ts');

    expect(tokensCss).toMatch(/--text-sm:\s*14px;/);
    expect(tokensCss).toMatch(/--text-base:\s*16px;/);
    expect(tokensCss).toMatch(/--text-lg:\s*18px;/);
    expect(tokensCss).toMatch(/--text-xl:\s*24px;/);
    expect(tokensCss).toMatch(/--font-regular:\s*400;/);
    expect(tokensCss).toMatch(/--font-bold:\s*700;/);

    const badCssFontSize = /font-size\s*:\s*(?:10|11|12|13|15|17|19|20)px\b/;
    const badCssWeight = /font-weight\s*:\s*(?:500|600)\b/;
    const violations: string[] = [];

    for (const rel of ['src/styles/itei-tokens.css', 'src/styles/app.css']) {
      readRepoFile(rel)
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (badCssFontSize.test(line) || badCssWeight.test(line)) {
            violations.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(violations).toEqual([]);
    expect(themeTs).not.toMatch(/fontWeight\s*:\s*(?:500|600)\b/);

    // GOV.UK Frontend v6.0 #6417: 抽屉与弹窗内强制 16px 字号下限
    expect(appCss).toMatch(/\.ant-drawer[\s\S]*?font-size:\s*var\(--text-base\)/);
    expect(appCss).toMatch(/\.ant-modal[\s\S]*?font-size:\s*var\(--text-base\)/);
  });

  it('2. 锁定 44px 主交互热区高度与 WCAG 2.2 AA/AAA 对比度数学下限（输入框边框 >= 3.0:1，辅助字 >= 7.0:1，无边框状态标签 >= 4.5:1）', () => {
    const tokensCss = readRepoFile('src/styles/itei-tokens.css');

    expect(ITEI_ANTD_THEME.token?.controlHeight).toBe(44);
    expect(ITEI_ANTD_THEME.token?.controlHeightLG).toBe(46);
    expect(ITEI_ANTD_THEME.token?.controlHeightSM).toBe(38);
    expect(ITEI_ANTD_THEME.token?.fontSize).toBe(16);
    expect(ITEI_ANTD_THEME.components?.Table?.cellFontSize).toBe(16);

    const surface = extractCssVarHex(tokensCss, '--surface');
    const sunken = extractCssVarHex(tokensCss, '--surface-sunken');
    const ink = extractCssVarHex(tokensCss, '--ink');
    const inkMuted = extractCssVarHex(tokensCss, '--ink-muted');
    const inkPlaceholder = extractCssVarHex(tokensCss, '--ink-placeholder');
    const borderStrong = extractCssVarHex(tokensCss, '--border-strong');

    expect(contrastRatio(ink, surface)).toBeGreaterThanOrEqual(15);
    expect(contrastRatio(inkMuted, surface)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(inkMuted, sunken)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(inkPlaceholder, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(borderStrong, surface)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(borderStrong, sunken)).toBeGreaterThanOrEqual(3.0);

    // GOV.UK v6 #6646 无边框高对比状态色对
    const activeFg = extractCssVarHex(tokensCss, '--status-active-fg');
    const activeBg = extractCssVarHex(tokensCss, '--status-active-bg');
    const dangerFg = extractCssVarHex(tokensCss, '--status-danger-fg');
    const dangerBg = extractCssVarHex(tokensCss, '--status-danger-bg');
    const infoFg = extractCssVarHex(tokensCss, '--status-info-fg');
    const infoBg = extractCssVarHex(tokensCss, '--status-info-bg');

    expect(contrastRatio(activeFg, activeBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dangerFg, dangerBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(infoFg, infoBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('3. 清除 AI 味左侧粗竖条、虚线空框与双平行空横线，并提供宽版双栏容器与打印隐藏规则', () => {
    const appCss = readRepoFile('src/styles/app.css');

    expect(appCss).not.toMatch(/box-shadow:\s*inset\s+3px/);
    expect(appCss).not.toMatch(/border-left:\s*var\(--border-accent\)/);
    expect(appCss).not.toMatch(/\.itei-channel-placeholder\b/);
    expect(appCss).not.toMatch(/\.itei-kpi-grid\b/);
    expect(appCss).not.toMatch(/\.itei-kpi-tile\b/);
    expect(appCss).toMatch(/\.itei-form-section:last-of-type[\s\S]*?border-bottom:\s*none/);
    expect(appCss).toMatch(/\.itei-role-grid\b/);
    expect(appCss).toMatch(/\.itei-fill-workbench\b/);
    expect(appCss).toMatch(/@media\s+print\b/);

    render(
      <AppShell title="高端医疗装备产品征集" variant="form" wide>
        <div data-testid="wide-child">表单内容</div>
      </AppShell>,
    );
    const child = screen.getByTestId('wide-child');
    expect(child.closest('.itei-container--form-wide')).toBeTruthy();
  });
});

import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { afterEach, beforeEach, vi } from 'vitest';
import { FORM_TEMPLATE, HOSPITAL_DEMAND_FIELD_DEFS } from '../shared/template';
import { FillPage } from '../src/fill/FillPage';

function installUiTestShims(): void {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'innerWidth', {
    writable: true,
    configurable: true,
    value: 1280,
  });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 1024px') ? window.innerWidth >= 1024 : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }
  window.scrollTo = (() => {}) as typeof window.scrollTo;
}

function renderAntd(ui: React.ReactElement) {
  return render(
    <ConfigProvider locale={zhCN} theme={{ token: { motion: false } }}>
      {ui}
    </ConfigProvider>,
  );
}

function mockOpenFormFetch(submittedPayloads?: unknown[]) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/submit') && init?.method === 'POST') {
      submittedPayloads?.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify({
          receipt: 'F261219-UX0001',
          seq: 501,
          submittedAt: 1_797_700_000,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        slug: 'instrument-survey-2026',
        title: FORM_TEMPLATE.title,
        subtitle: '',
        notice: '',
        isOpen: true,
        closesAt: null,
        serverTime: 1_797_699_900,
        template: FORM_TEMPLATE,
        quota: {
          quotaLimitBytes: 5_000_000_000,
          remainingBytes: 4_900_000_000,
          canUpload: true,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
}

describe('Batch 2 (TDD): 单行三主体入口、?side 折叠直达、左右双栏常驻参考示例与三侧同型交互重构', () => {
  beforeEach(() => {
    installUiTestShims();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('1. 统一首页三主体单行并排、选前隐藏输入与下一步按钮，且第 1 步顶栏标题保持稳定不跳变', async () => {
    mockOpenFormFetch();

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    // 单行三卡容器存在，旧版双行分组小标题与虚线占位提示彻底清除
    const roleGroup = screen.getByRole('radiogroup', { name: '填报主体' });
    expect(roleGroup.classList.contains('itei-role-grid')).toBe(true);
    expect(document.body.textContent).not.toContain('企业侧 · 高端医疗装备产品征集');
    expect(document.body.textContent).not.toContain('请先选择上方填报主体');

    // 未选主体前不显示登记输入框，也不提前暴露无效“下一步”按钮
    expect(document.getElementById('field-enterprise')).toBeNull();
    expect(screen.queryByRole('button', { name: /下\s*一\s*步/ })).toBeNull();

    // 点击“整机企业”后展开登记框与“下一步”，但统一首页第 1 步标题保持“高端医疗装备征集与需求调研”不跳变
    await act(async () => {
      fireEvent.click(screen.getByLabelText('整机企业'));
    });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('高端医疗装备征集与需求调研');
    expect(document.getElementById('field-enterprise')).toBeTruthy();
    expect(screen.getByRole('button', { name: /下\s*一\s*步/ })).toBeTruthy();

    // 进入第 2 步后顶栏切换为专属标题“高端医疗装备产品征集”
    await act(async () => {
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '北京测试医疗装备股份有限公司' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '王总工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13800138000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('高端医疗装备产品征集');
  });

  it('2. 扫码直达 ?side=hospital 锁定标题并默认折叠其他主体卡片，点击“切换填报主体”可按需展开', async () => {
    mockOpenFormFetch();
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=hospital');

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('高端医疗装备需求调研');
    expect(document.body.textContent).toContain('当前填报主体：医疗机构');
    expect(screen.queryByRole('radiogroup', { name: '填报主体' })).toBeNull();
    expect(document.getElementById('field-hospitalName')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '切换填报主体' }));
    });
    const expandedGroup = screen.getByRole('radiogroup', { name: '填报主体' });
    expect(expandedGroup).toBeTruthy();
    expect((within(expandedGroup).getByLabelText('医疗机构') as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it('3. 第 2 步彻底废除填写说明弹窗：桌面端默认展开右侧常驻参考示例栏（支持整机/配套切换与焦点联动），框外说明仅保留国际指标 1 行备案约束', async () => {
    mockOpenFormFetch();
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=whole');

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    await act(async () => {
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '上海联影医疗科技股份有限公司' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '张工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13900139000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    expect(screen.queryByRole('button', { name: /上标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /下标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '清除上下标' })).toBeNull();

    // 无遮罩弹窗，直接呈现常驻 aside
    expect(document.querySelector('.ant-modal')).toBeNull();
    const guideAside = screen.getByRole('complementary', { name: '填写参考示例' });
    expect(guideAside.textContent).toContain('以下为格式示意，请结合实际数据填写');
    expect(guideAside.textContent).toContain('双C形臂血管造影X射线机');

    // 整机/配套部件示例切换
    await act(async () => {
      fireEvent.click(within(guideAside).getByRole('button', { name: '配套部件示例' }));
    });
    expect(guideAside.textContent).toContain('DSA数字平板探测器');

    // 聚焦左侧输入框时联动高亮右侧对应示例行
    const intlTextarea = document.getElementById('field-whole-intl')!;
    await act(async () => {
      fireEvent.focus(intlTextarea);
    });
    const focusedRow = guideAside.querySelector('tr[data-guide-key="intl"]');
    expect(focusedRow?.classList.contains('is-focused')).toBe(true);

    // 收起与重新展开参考栏均不打开弹窗
    await act(async () => {
      fireEvent.click(within(guideAside).getByRole('button', { name: '收起示例' }));
    });
    expect(within(guideAside).getByRole('button', { name: '展开填写参考示例' })).toBeTruthy();

    // 框外 .itei-field__note 仅保留“国际当前先进指标水平” 1 处硬约束，短提示并入标题，示例进 placeholder
    const notes = Array.from(document.querySelectorAll('.itei-field__note'));
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toContain('已备案');
    expect(document.body.textContent).toContain('（核心技术参数，可分行）');
    expect(document.body.textContent).toContain('证明材料（选填）');
    expect(document.body.textContent).toContain('证明材料压缩包（选填）');
    expect((document.getElementById('field-whole-indicator') as HTMLTextAreaElement).placeholder).toContain(
      '空间分辨率',
    );
  });

  it('4. 医院侧严格保留 7 项原文标题（Q8），固定展示“攻关装备 1”卡片头，选择“暂未配置”时隐藏品牌及装机年份并在提交时清空', async () => {
    const payloads: unknown[] = [];
    mockOpenFormFetch(payloads);
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=hospital');

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    await act(async () => {
      fireEvent.change(document.getElementById('field-hospitalName')!, {
        target: { value: '中国医学科学院北京协和医院' },
      });
      fireEvent.change(document.getElementById('field-department')!, {
        target: { value: '放射科' },
      });
      fireEvent.change(document.getElementById('field-expertName')!, {
        target: { value: '陈主任' },
      });
      fireEvent.change(document.getElementById('field-title')!, {
        target: { value: '主任医师' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '010-69156114' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    // 单项也固定展示“攻关装备 1”卡片头，7 项字段原文逐字一致
    expect(screen.getByText('攻关装备 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /上标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /下标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '清除上下标' })).toBeNull();
    const expectedLabels = [
      '您认为哪些高端医疗装备还需要攻关',
      '解决何种重大疾病？',
      '您当前使用的装备是进口还是国产',
      '品牌及装机年份',
      '该装备存在哪些问题',
      '对未来攻关的高端医疗装备具体功能和性能要求',
      '装备攻关后是否愿意在临床上试用及推广',
    ];
    expect(HOSPITAL_DEMAND_FIELD_DEFS.map((d) => d.label)).toEqual(expectedLabels);
    for (const lbl of expectedLabels) {
      expect(document.body.textContent).toContain(lbl);
    }

    // 先在“品牌及装机年份”输入旧内容，随后切换“暂未配置” -> 输入框隐藏且提交载荷中自动清空为 ''
    await act(async () => {
      fireEvent.change(document.getElementById('field-demands-0-equipmentName')!, {
        target: { value: '无液氦脑磁图仪' },
      });
      fireEvent.change(document.getElementById('field-demands-0-targetDisease')!, {
        target: { value: '难治性癫痫术前无创定位' },
      });
      fireEvent.change(document.getElementById('field-demands-0-brandAndYear')!, {
        target: { value: '残留品牌年份文本' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-currentOrigin')!).getByLabelText('暂未配置'),
      );
    });

    expect(document.getElementById('field-demands-0-brandAndYear')).toBeNull();
    expect(document.body.textContent).toContain('该装备存在哪些问题（选填）');

    await act(async () => {
      fireEvent.change(document.getElementById('field-demands-0-futureRequirements')!, {
        target: { value: '128通道常温原子磁力计阵列' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-willingToTrial')!).getByLabelText('愿意'),
      );
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(payloads).toHaveLength(1);
    });
    const sent = payloads[0] as { answers: { demands: Array<{ brandAndYear: string }> } };
    expect(sent.answers.demands[0]?.brandAndYear).toBe('');
  });

  it('5. 零部件/子表“所属环节”改为平铺单选、超长中文粘贴不静默截断、删除子表精确重排后续错误索引且 ZIP 按钮极简化（Q9）', async () => {
    mockOpenFormFetch();
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=whole');

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    await act(async () => {
      fireEvent.change(document.getElementById('field-enterprise')!, {
        target: { value: '东软医疗系统股份有限公司' },
      });
      fireEvent.change(document.getElementById('field-contactName')!, {
        target: { value: '刘工' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13600136000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    // Q9: 极简 ZIP 按钮与单行提示
    expect(screen.getByRole('button', { name: '选择 ZIP 压缩包' })).toBeTruthy();
    expect(document.body.textContent).toContain('选填，限 1 个 .zip 文件，最大 10 MB');
    expect(screen.getByRole('link', { name: '下载整机产品征集表' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '下载配套零部件征集表' })).toBeNull();
    expect(document.body.textContent).toContain('如需打印填写，可下载空白模板。');
    expect(document.body.textContent).not.toContain('可先下载空白模板');
    expect(screen.queryByRole('button', { name: /上标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /下标/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '清除上下标' })).toBeNull();

    // 超长粘贴 305 字到 techItem (上限 300) 不被浏览器 maxLength 静默截断，显示超限计数并触发明确报错
    const overText = '超'.repeat(305);
    await act(async () => {
      fireEvent.change(document.getElementById('field-productName')!, {
        target: { value: '光子计数CT' },
      });
      fireEvent.click(screen.getByLabelText('创新产品'));
      fireEvent.change(document.getElementById('field-whole-techItem')!, {
        target: { value: overText },
      });
    });
    expect((document.getElementById('field-whole-techItem') as HTMLInputElement).value).toHaveLength(
      305,
    );
    expect(document.body.textContent).toContain('305 / 300（超出上限）');

    // 添加 2 条配套部件：所属环节为平铺单选而非 <select>；制造第 2 条错误后删除第 1 条，第 2 条错误精确前移保留
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加配套部件' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '添加配套部件' }));
    });

    expect(document.querySelectorAll('select')).toHaveLength(0);
    const sub0Cat = document.getElementById('field-subforms-0-category')!;
    expect(sub0Cat.querySelectorAll('input[type="radio"]')).toHaveLength(5);

    // 点击“核对信息”触发所有空配套项错误
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
    expect(
      document.getElementById('field-subforms-1-techItem')?.closest('.itei-field')?.textContent,
    ).toContain('错误：');

    // 删除空的第 1 条配套部件（索引 0），原索引 1 前移为索引 0，其既有错误不被误清空
    const deleteBtns = screen.getAllByRole('button', { name: '删除' });
    await act(async () => {
      fireEvent.click(deleteBtns[0]!);
    });
    expect(
      document.getElementById('field-subforms-0-techItem')?.closest('.itei-field')?.textContent,
    ).toContain('错误：');
  });
});

import { ReceiptView } from '../src/fill/ReceiptView';

describe('Batch 3 (TDD): 第 3 步核对页分段修改直跳与回执页打印保存及防误触重置', () => {
  beforeEach(() => {
    installUiTestShims();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('1. 核对页各区块均提供独立“修改”按钮直跳对应步骤，多条装备/配套展示序号小标题，且回执页透传提交单位与编号摘要', async () => {
    mockOpenFormFetch();
    window.history.replaceState(null, '', '/f/instrument-survey-2026?side=hospital');

    await act(async () => {
      renderAntd(<FillPage slug="instrument-survey-2026" />);
    });

    await act(async () => {
      fireEvent.change(document.getElementById('field-hospitalName')!, {
        target: { value: '首都医科大学附属北京安贞医院' },
      });
      fireEvent.change(document.getElementById('field-department')!, {
        target: { value: '心脏外科' },
      });
      fireEvent.change(document.getElementById('field-expertName')!, {
        target: { value: '周主任' },
      });
      fireEvent.change(document.getElementById('field-title')!, {
        target: { value: '主任医师' },
      });
      fireEvent.change(document.getElementById('field-phone')!, {
        target: { value: '13810002000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });

    await act(async () => {
      fireEvent.change(document.getElementById('field-demands-0-equipmentName')!, {
        target: { value: '经导管主动脉瓣置换术中三维超声系统' },
      });
      fireEvent.change(document.getElementById('field-demands-0-targetDisease')!, {
        target: { value: '重度主动脉瓣狭窄微创介入手术导航' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-currentOrigin')!).getByLabelText('暂未配置'),
      );
      fireEvent.change(document.getElementById('field-demands-0-futureRequirements')!, {
        target: { value: '实时4D血流动力学成像与瓣环自动测量' },
      });
      fireEvent.click(
        within(document.getElementById('field-demands-0-willingToTrial')!).getByLabelText('愿意'),
      );
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });

    const regReview = screen.getByRole('region', { name: '填报信息核对' });
    const demandReview = screen.getByRole('region', { name: '装备需求核对' });
    expect(demandReview.textContent).toContain('攻关装备 1 · 经导管主动脉瓣置换术中三维超声系统');
    expect(demandReview.textContent).toContain('未填写');

    // 点击“填报信息核对”右上角“修改”直接跳回第 1 步
    await act(async () => {
      fireEvent.click(within(regReview).getByRole('button', { name: '修改' }));
    });
    expect(document.getElementById('field-hospitalName')).toBeTruthy();

    // 重新进入核对页并提交，验证回执页展示填报单位摘要与提交编号
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /下\s*一\s*步/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /核\s*对\s*信\s*息/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确\s*认\s*提\s*交/ }));
    });

    await waitFor(() => {
      expect(screen.getByText('F261219-UX0001')).toBeTruthy();
      expect(document.body.textContent).toContain('首都医科大学附属北京安贞医院');
      expect(document.body.textContent).toContain('501');
    });
  });

  it('2. ReceiptView 主推“复制回执号 + 打印 / 保存回执”，剪贴板受阻时给出手动复制提示，且“重新填报”必须经二次确认防误触', async () => {
    const onReset = vi.fn();
    const printSpy = vi.fn();
    Object.defineProperty(window, 'print', {
      value: printSpy,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard blocked')) },
      configurable: true,
    });
    Object.defineProperty(document, 'execCommand', { value: vi.fn().mockReturnValue(false), configurable: true, writable: true });

    await act(async () => {
      renderAntd(
        <ReceiptView
          receipt="F261219-PRINT01"
          seq={88}
          submittedAt={1_797_700_000}
          unitLabel="北京测试精密仪器有限公司"
          respondentTypeLabel="整机企业"
          onReset={onReset}
        />,
      );
    });

    // 1) 打印 / 保存回执触发 window.print()
    const printBtn = screen.getByRole('button', { name: '打印 / 保存回执' });
    await act(async () => {
      fireEvent.click(printBtn);
    });
    expect(printSpy).toHaveBeenCalledTimes(1);

    // 2) 剪贴板失败时显示手动复制兜底提示
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制回执号' }));
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('请手动选中上方回执号复制');
    });

    // 3) 点击“重新填报”弹出二次确认，点取消不触发 onReset，点确认重新填报才触发 onReset
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新填报' }));
    });
    expect(onReset).toHaveBeenCalledTimes(0);
    expect(screen.getByText(/确认清空当前回执并重新填报/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    });
    expect(onReset).toHaveBeenCalledTimes(0);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新填报' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /确认重新填报/ }));
    });
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

import type {
  AdminOverviewResponse,
  AdminSubmissionRow,
  AdminSubmissionsListResponse,
} from '../shared/schema-types';
import { MEDICAL_TEMPLATE_VERSION } from '../shared/template';
import { AdminPage } from '../src/admin/AdminPage';
import { AnswerDrawer } from '../src/admin/AnswerDrawer';
import {
  PublishModal,
  beijingDateAndTimeToEpochSeconds,
  epochSecondsToBeijingDateAndTime,
} from '../src/admin/PublishModal';

function walkSrcUiFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSrcUiFiles(full));
    } else if (/\.(css|ts|tsx)$/.test(entry.name) && !entry.name.includes('export')) {
      out.push(full);
    }
  }
  return out;
}

describe('Batch 4 (TDD): 管理后台去卡片化工作台、零横向滚动 7 列表格与 GOV.UK v6 16px 浮层规范', () => {
  beforeEach(() => {
    installUiTestShims();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. 后台汇总与导出、切回页面刷新、表格行内删除需确认且不打开详情', async () => {
    const cleanOverview: AdminOverviewResponse = {
      totalActive: 2,
      todayActive: 1,
      totalDeleted: 0,
      totalFileBytes: 0,
      quotaLimitBytes: 5_000_000_000,
      usedBytes: 0,
      reservedBytes: 0,
      remainingBytes: 5_000_000_000,
      orphanCandidateCount: 0,
      config: {
        slug: 'instrument-survey-2026',
        title: '高端医疗装备征集与需求调研',
        notice: '',
        isOpen: true,
        closesAt: null,
        updatedAt: 1_797_700_000,
      },
    };

    const hospRow: AdminSubmissionRow = {
      seq: 2,
      receipt: 'F261219-HOSP02',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1_797_700_000,
      deletedAt: null,
      answers: {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'hospital',
        hospitalName: '中国医学科学院北京协和医院',
        department: '放射科',
        expertName: '陈主任',
        title: '主任医师',
        phone: '010-69156114',
        demands: [
          {
            equipmentName: '光子计数能谱CT',
            targetDisease: '早期肺结节精准定性',
            currentOrigin: '进口',
            brandAndYear: '西门子 2023年',
            existingProblems: '维保昂贵',
            futureRequirements: '亚毫米空间分辨',
            willingToTrial: '愿意',
          },
          {
            equipmentName: '超高场7.0T磁共振',
            targetDisease: '脑微结构定量成像',
            currentOrigin: '暂未配置',
            brandAndYear: '',
            existingProblems: '',
            futureRequirements: '多核素全身并行发射',
            willingToTrial: '视情况而定',
          },
        ],
      },
      files: [],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/admin/api/v1/overview')) {
        return new Response(JSON.stringify(cleanOverview), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/admin/api/v1/submissions')) {
        const resp: AdminSubmissionsListResponse = {
          items: [hospRow],
          nextCursor: null,
          maxSeq: 2,
        };
        return new Response(JSON.stringify(resp), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    await act(async () => {
      renderAntd(<AdminPage />);
    });

    await waitFor(() => {
      expect(screen.getByText('中国医学科学院北京协和医院')).toBeTruthy();
    });

    // 1) 顶部 4 张 KPI 卡片与旧版整行 .itei-quota-bar 彻底移除，计数并入页签，收集状态并入顶栏
    expect(document.querySelector('.itei-kpi-grid')).toBeNull();
    expect(document.querySelector('.itei-quota-bar')).toBeNull();
    expect(document.body.textContent).toContain('有效记录 (2)');
    expect(document.body.textContent).toContain('回收站 (0)');
    expect(document.body.textContent).toContain('今日新增 1');
    expect(screen.getByRole('button', { name: /收集中 · 收集设置与二维码/ })).toBeTruthy();

    // 2) 容量正常且孤儿附件为 0 时默认收拢在“附件空间”气泡内，点击展开且清理按钮为禁用态
    expect(screen.queryByRole('region', { name: '项目附件容量' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /附件空间/ }));
    });
    const quotaRegion = await screen.findByRole('region', { name: '项目附件容量' });
    expect(quotaRegion.textContent).toContain('5.00 GB');
    const cleanBtn = within(quotaRegion).getByRole('button', {
      name: /清理过期未提交附件（0）/,
    }) as HTMLButtonElement;
    expect(cleanBtn.disabled).toBe(true);

    // 3) 导出收拢为简洁单一的“导出 Excel”下拉菜单（Q9）
    expect(screen.getByRole('button', { name: /导出 Excel/ })).toBeTruthy();

    // 4) 切回后台刷新概览和列表，确认删除时保持当前记录。
    cleanOverview.totalActive = 3;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(document.body.textContent).toContain('有效记录 (3)');
    const tableHeaders = Array.from(document.querySelectorAll('.itei-table thead th')).map((th) =>
      th.textContent?.trim(),
    );
    expect(tableHeaders).toHaveLength(8);
    expect(document.querySelectorAll('.ant-table-cell-fix-right')).toHaveLength(0);
    expect(document.body.textContent).toContain('光子计数能谱CT（共 2 项装备）');
    expect(document.body.textContent).toContain('放射科 · 主任医师');
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(await screen.findByText(/将第 .* 条记录移入回收站？/)).toBeTruthy();
    expect(document.querySelector('.ant-drawer-open')).toBeNull();
    cleanOverview.totalActive = 4;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(document.body.textContent).toContain('有效记录 (3)');
  });

  it('2. AnswerDrawer 与 PublishModal 严格遵循 GOV.UK Frontend v6.0 CHANGELOG：16px 字号下限、零 size="small"、抽屉底栏二次确认移入回收站、结构化北京时间日期时间输入', async () => {
    // 验证纯 UTC 锚定北京时间日期时间双向转换
    expect(beijingDateAndTimeToEpochSeconds('2026-12-31', '23:59')).toBe(1_798_732_740);
    expect(epochSecondsToBeijingDateAndTime(1_798_732_740)).toEqual({
      date: '2026-12-31',
      time: '23:59',
    });
    expect(beijingDateAndTimeToEpochSeconds('', '')).toBeNull();
    expect(Number.isNaN(beijingDateAndTimeToEpochSeconds('2026-02-29', '10:00') ?? 0)).toBe(true);

    // 静态扫描全站所有 UI 样式与组件文件：零 12px/13px/15px 字号、零 500/600 字重、浮层零 size="small"
    const uiFiles = walkSrcUiFiles(path.join(REPO_ROOT, 'src'));
    const badInlineFont = /fontSize\s*:\s*(?:10|11|12|13|15)\b|font-size\s*:\s*(?:10|11|12|13|15)px\b/;
    const badWeight = /fontWeight\s*:\s*(?:500|600)\b|font-weight\s*:\s*(?:500|600)\b/;
    const hits: string[] = [];
    for (const file of uiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      content.split(/\r?\n/).forEach((line, idx) => {
        if (badInlineFont.test(line) || badWeight.test(line)) {
          hits.push(`${path.relative(REPO_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);

    for (const overlayRel of ['src/admin/AnswerDrawer.tsx', 'src/admin/PublishModal.tsx']) {
      const code = readRepoFile(overlayRel);
      expect(code).not.toMatch(/size\s*=\s*["']small["']/);
      expect(code).not.toContain('datetime-local');
    }

    // 渲染 AnswerDrawer 验证顶部仅“关闭”，底部“移入回收站”须经 Popconfirm 确认才调用回调
    const onToggle = vi.fn();
    const sampleRow: AdminSubmissionRow = {
      seq: 9,
      receipt: 'F261219-DRW09',
      previousReceipt: null,
      status: 'active',
      submittedAt: 1_797_700_000,
      deletedAt: null,
      answers: {
        templateVersion: MEDICAL_TEMPLATE_VERSION,
        enterpriseType: 'part',
        enterprise: '上海奕瑞光电子科技股份有限公司',
        contactName: '林工',
        phone: '13933334444',
        productName: '高帧速CMOS探测器',
        category: '关键零部件',
        supportingMachine: '血管造影X射线机',
        part: {
          techItem: 'CMOS平板探测器',
          indicator: '像素尺寸',
          intl: 'Varex：≤100μm',
          domestic: '奕瑞：≤120μm',
          goal2030: '≤95μm',
          goal2035: '≤75μm',
          evidence: '',
        },
      },
      files: [],
    };

    await act(async () => {
      renderAntd(
        <AnswerDrawer
          open
          row={sampleRow}
          onClose={() => {}}
          onToggleStatus={onToggle}
        />,
      );
    });

    const trashBtn = screen.getByRole('button', { name: '移入回收站' });
    await act(async () => {
      fireEvent.click(trashBtn);
    });
    expect(onToggle).toHaveBeenCalledTimes(0);
    const confirmBtn = await screen.findByRole('button', { name: /确认移入/ });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    expect(onToggle).toHaveBeenCalledTimes(1);

    cleanup();

    // 渲染 PublishModal 验证 4 渠道 44px 卡片与结构化日期+时间输入可正常保存 PATCH /admin/api/v1/config
    const savedBodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/admin/api/v1/config') && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body));
        savedBodies.push(parsed);
        return new Response(
          JSON.stringify({
            config: {
              slug: 'instrument-survey-2026',
              title: '高端医疗装备征集与需求调研',
              isOpen: parsed.isOpen,
              closesAt: parsed.closesAt,
              notice: parsed.notice,
              updatedAt: 1_797_700_100,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onSaved = vi.fn();
    await act(async () => {
      renderAntd(
        <PublishModal
          open
          config={{
            slug: 'instrument-survey-2026',
            title: '高端医疗装备征集与需求调研',
            isOpen: true,
            closesAt: null,
            notice: '',
            updatedAt: 1_797_700_000,
          }}
          onClose={() => {}}
          onSaved={onSaved}
        />,
      );
    });

    const dateInput = screen.getByLabelText('截止日期（北京时间）') as HTMLInputElement;
    const timeInput = screen.getByLabelText('截止时间（北京时间）') as HTMLInputElement;
    expect(dateInput.type).toBe('date');
    expect(timeInput.type).toBe('time');

    await act(async () => {
      fireEvent.change(dateInput, { target: { value: '2026-12-31' } });
      fireEvent.change(timeInput, { target: { value: '23:59' } });
      fireEvent.click(screen.getByRole('button', { name: /保存设置/ }));
    });

    await waitFor(() => {
      expect(savedBodies).toHaveLength(1);
    });
    expect((savedBodies[0] as { closesAt: number }).closesAt).toBe(1_798_732_740);
  });

  it('企业与医院填报页共用同一套字段间距、核对表字号与行距', () => {
    const appCss = readRepoFile('src/styles/app.css');
    expect(appCss).toMatch(/\.itei-form-section\s*\{[\s\S]*?gap:\s*var\(--space-5\)/);
    expect(appCss).toMatch(/\.itei-subform-card__body\s*\{[\s\S]*?gap:\s*var\(--space-5\)/);
    expect(appCss).toMatch(
      /\.itei-review-table th,[\s\S]*?width:\s*384px;[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-guide-table th\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(/\.itei-review-hint\s*\{[\s\S]*?font-size:\s*var\(--text-base\)/);
    expect(appCss).toMatch(
      /\.itei-field > input:not\(\[type="checkbox"\]\)[\s\S]*?height:\s*var\(--control-height\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-container--form \.ant-btn\s*\{[\s\S]*?height:\s*var\(--control-height\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-subform-card__actions button,[\s\S]*?height:\s*var\(--control-height\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-link-btn\s*\{[\s\S]*?min-height:\s*var\(--control-height\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-field__note\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-guide-active-badge\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-char-counter\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-zip-upload__file-meta\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-guide-aside__caption\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
    expect(appCss).toMatch(
      /\.itei-zip-upload__hint\s*\{[\s\S]*?font-size:\s*var\(--text-base\);[\s\S]*?line-height:\s*var\(--leading-base\)/,
    );
  });
});
