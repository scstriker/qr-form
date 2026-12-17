import type { ThemeConfig } from 'antd';

export const ITEI_ANTD_THEME: ThemeConfig = {
  token: {
    colorPrimary: '#044470',
    colorInfo: '#006bb0',
    colorLink: '#006bb0',
    colorLinkHover: '#004070',
    colorSuccess: '#1a7a3a',
    colorWarning: '#8f5400',
    colorError: '#b81c27',
    colorTextBase: '#1a1a1a',
    colorBgBase: '#ffffff',
    colorBorder: '#8fa1b3',
    colorBorderSecondary: '#d5dde5',
    borderRadius: 2,
    borderRadiusSM: 2,
    borderRadiusLG: 0,
    fontFamily:
      '"Microsoft YaHei", "微软雅黑", "PingFang SC", "Noto Sans CJK SC", sans-serif',
    fontSize: 15,
    controlHeight: 40,
    boxShadow: 'none',
    boxShadowSecondary: '0 8px 24px rgba(4, 68, 112, 0.16)',
  },
  components: {
    Button: {
      borderRadius: 2,
      controlHeight: 40,
      fontWeight: 600,
      primaryShadow: 'none',
      defaultShadow: 'none',
      dangerShadow: 'none',
    },
    Input: {
      borderRadius: 2,
      controlHeight: 40,
      activeShadow: 'none',
      errorActiveShadow: 'none',
    },
    InputNumber: {
      borderRadius: 2,
      controlHeight: 40,
      activeShadow: 'none',
    },
    Select: {
      borderRadius: 2,
      controlHeight: 40,
    },
    Table: {
      borderRadius: 0,
      headerBg: '#f4f7fa',
      headerColor: '#044470',
      borderColor: '#d5dde5',
      rowHoverBg: '#e6f1f9',
    },
    Modal: {
      borderRadiusLG: 0,
    },
    Drawer: {
      paddingLG: 24,
    },
  },
};
