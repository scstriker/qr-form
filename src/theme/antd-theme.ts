import type { ThemeConfig } from 'antd';

export function formatIteiError(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) {
    return '错误：输入内容不符合要求';
  }
  return trimmed.startsWith('错误：') ? trimmed : `错误：${trimmed}`;
}

export const ITEI_ANTD_THEME: ThemeConfig = {
  token: {
    colorPrimary: '#044470',
    colorPrimaryHover: '#003056',
    colorPrimaryActive: '#003056',
    colorInfo: '#0066a6',
    colorLink: '#0066a6',
    colorLinkHover: '#044470',
    colorLinkActive: '#003056',
    colorSuccess: '#0f5132',
    colorWarning: '#7a4600',
    colorError: '#b81c27',

    colorTextBase: '#1a1a1a',
    colorText: '#1a1a1a',
    colorTextSecondary: '#435363',
    colorTextTertiary: '#435363',
    colorTextQuaternary: '#5b6b7a',
    colorTextPlaceholder: '#5b6b7a',
    colorTextDisabled: '#8c9bab',

    colorBgBase: '#ffffff',
    colorBgContainer: '#ffffff',
    colorBgElevated: '#ffffff',
    colorBgLayout: '#ffffff',
    colorBgSpotlight: '#044470',

    colorBorder: '#738294',
    colorBorderSecondary: '#d5dde5',

    borderRadius: 2,
    borderRadiusXS: 0,
    borderRadiusSM: 2,
    borderRadiusLG: 0,

    fontFamily:
      '"Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    fontSize: 16,
    fontSizeSM: 14,
    fontSizeLG: 18,
    fontSizeXL: 24,
    lineHeight: 1.65,
    fontWeightStrong: 700,

    controlHeight: 44,
    controlHeightLG: 46,
    controlHeightSM: 38,
    controlOutlineWidth: 2,
    controlOutline: 'rgba(4, 68, 112, 0.22)',

    boxShadow: 'none',
    boxShadowSecondary: 'none',
    boxShadowTertiary: 'none',

    motionDurationFast: '0.12s',
    motionDurationMid: '0.16s',
    motionDurationSlow: '0.2s',
  },
  components: {
    Button: {
      borderRadius: 2,
      borderRadiusLG: 2,
      borderRadiusSM: 2,
      controlHeight: 44,
      controlHeightLG: 46,
      controlHeightSM: 38,
      contentFontSize: 16,
      contentFontSizeLG: 16,
      contentFontSizeSM: 14,
      fontWeight: 700,
      primaryShadow: 'none',
      defaultShadow: 'none',
      dangerShadow: 'none',
    },
    Input: {
      borderRadius: 2,
      borderRadiusLG: 2,
      borderRadiusSM: 2,
      controlHeight: 44,
      controlHeightLG: 46,
      controlHeightSM: 38,
      inputFontSize: 16,
      inputFontSizeLG: 16,
      inputFontSizeSM: 14,
      hoverBorderColor: '#044470',
      activeBorderColor: '#044470',
      activeShadow: 'none',
      errorActiveShadow: 'none',
      warningActiveShadow: 'none',
    },
    InputNumber: {
      borderRadius: 2,
      controlHeight: 44,
      controlHeightLG: 46,
      controlHeightSM: 38,
      hoverBorderColor: '#044470',
      activeBorderColor: '#044470',
      activeShadow: 'none',
      errorActiveShadow: 'none',
    },
    Select: {
      borderRadius: 2,
      controlHeight: 44,
      controlHeightLG: 46,
      controlHeightSM: 38,
      optionSelectedBg: '#e6f1f9',
      optionSelectedColor: '#044470',
    },
    DatePicker: {
      borderRadius: 2,
      controlHeight: 44,
      controlHeightLG: 46,
      controlHeightSM: 38,
      hoverBorderColor: '#044470',
      activeBorderColor: '#044470',
      activeShadow: 'none',
    },
    Radio: {
      buttonSolidCheckedBg: '#044470',
      buttonSolidCheckedHoverBg: '#003056',
      buttonSolidCheckedActiveBg: '#003056',
      fontSize: 16,
    },
    Card: {
      borderRadiusLG: 0,
      boxShadowTertiary: 'none',
    },
    Alert: {
      borderRadiusLG: 0,
      fontSize: 16,
    },
    Table: {
      borderRadius: 0,
      headerBorderRadius: 0,
      headerBg: '#f4f7fa',
      headerColor: '#044470',
      headerSplitColor: 'transparent',
      borderColor: '#d5dde5',
      rowHoverBg: '#e6f1f9',
      cellFontSize: 16,
      cellPaddingBlock: 12,
      cellPaddingInline: 12,
    },
    Modal: {
      borderRadiusLG: 0,
      borderRadiusSM: 2,
      titleColor: '#044470',
      titleFontSize: 18,
      fontSize: 16,
    },
    Drawer: {
      paddingLG: 24,
      fontSize: 16,
    },
    Popover: {
      borderRadiusLG: 2,
      fontSize: 16,
    },
  },
};

export const iteiAntdTheme: ThemeConfig = ITEI_ANTD_THEME;

export default ITEI_ANTD_THEME;
