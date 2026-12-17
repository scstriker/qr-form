import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { FORM_TEMPLATE } from '../shared/template';
import { AppShell } from './components/AppShell';
import { FillPage } from './fill/FillPage';
import { ITEI_ANTD_THEME } from './theme/antd-theme';

const LazyAdminPage = React.lazy(() => import('./admin/AdminPage'));

type AppRoute =
  | { kind: 'admin' }
  | { kind: 'fill'; slug: string }
  | { kind: 'not-found'; pathname: string };

function resolveRoute(rawPathname: string): AppRoute {
  const pathname = rawPathname || '/';

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return { kind: 'admin' };
  }

  if (pathname === '/') {
    return { kind: 'fill', slug: FORM_TEMPLATE.defaultSlug };
  }

  const fillMatch = /^\/f\/([^/]+)\/?$/.exec(pathname);
  if (fillMatch && fillMatch[1]) {
    try {
      const decodedSlug = decodeURIComponent(fillMatch[1]).trim();
      if (decodedSlug.length > 0) {
        return { kind: 'fill', slug: decodedSlug };
      }
    } catch {
      return { kind: 'not-found', pathname };
    }
  }

  return { kind: 'not-found', pathname };
}

export const App: React.FC = () => {
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );

  useEffect(() => {
    const handlePopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleGoDefaultForm = useCallback(() => {
    const defaultPath = `/f/${encodeURIComponent(FORM_TEMPLATE.defaultSlug)}`;
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', defaultPath);
    }
    setPathname(defaultPath);
  }, []);

  const route = useMemo(() => resolveRoute(pathname), [pathname]);

  return (
    <ConfigProvider locale={zhCN} theme={ITEI_ANTD_THEME}>
      {route.kind === 'admin' ? (
        <Suspense
          fallback={
            <AppShell title="管理工作台" variant="admin">
              <div className="itei-panel">正在加载管理工作台</div>
            </AppShell>
          }
        >
          <LazyAdminPage />
        </Suspense>
      ) : route.kind === 'fill' ? (
        <FillPage slug={route.slug} />
      ) : (
        <AppShell title="页面不存在" variant="form">
          <div className="itei-panel" role="alert">
            <p style={{ margin: '0 0 16px' }}>
              错误：未找到路径 {route.pathname}，请核对填报链接或重新扫描官方二维码。
            </p>
            <button
              type="button"
              className="itei-upload-btn itei-upload-btn--primary"
              onClick={handleGoDefaultForm}
            >
              返回默认填报页
            </button>
          </div>
        </AppShell>
      )}
    </ConfigProvider>
  );
};

export default App;
