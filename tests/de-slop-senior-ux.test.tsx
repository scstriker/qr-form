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
