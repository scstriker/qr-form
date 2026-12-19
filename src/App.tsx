import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { FORM_TEMPLATE } from '../shared/template';
import { AppShell } from './components/AppShell';
import { LoginOptions } from './admin/LoginOptions';
import { FillPage } from './fill/FillPage';
import { ITEI_ANTD_THEME } from './theme/antd-theme';

const LazyAdminPage = React.lazy(() => import('./admin/AdminPage'));

const FILL_DOCUMENT_TITLE = '高端医疗装备征集与需求调研';
const ADMIN_DOCUMENT_TITLE = '管理后台 - 高端医疗装备征集与需求调研';

type AppRoute =
  | { kind: 'login' }
  | { kind: 'admin' }
  | { kind: 'fill'; slug: string }
  | { kind: 'not-found'; pathname: string };

function resolveRoute(rawPathname: string): AppRoute {
  const pathname = rawPathname || '/';

  if (pathname === '/login' || pathname === '/login/') return { kind: 'login' };

  if (/^\/(manage|login\/password)\/?$/.test(pathname) || pathname === '/admin' || pathname.startsWith('/admin/')) {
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

  const route = useMemo(() => resolveRoute(pathname), [pathname]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title =
      route.kind === 'admin' || route.kind === 'login' ? ADMIN_DOCUMENT_TITLE : FILL_DOCUMENT_TITLE;
  }, [route.kind]);

  const handleGoDefaultForm = useCallback(() => {
    const defaultPath = `/f/${encodeURIComponent(FORM_TEMPLATE.defaultSlug)}`;
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', defaultPath);
    }
    setPathname(defaultPath);
  }, []);

  return (
    <ConfigProvider locale={zhCN} theme={ITEI_ANTD_THEME}>
      {route.kind === 'login' ? <LoginOptions /> : route.kind === 'admin' ? (
        <Suspense
          fallback={
            <AppShell title={ADMIN_DOCUMENT_TITLE} variant="admin">
              <div className="itei-panel">正在加载管理后台</div>
            </AppShell>
          }
        >
          <LazyAdminPage passwordLogin={/^\/login\/password\/?$/.test(pathname)} />
        </Suspense>
      ) : route.kind === 'fill' ? (
        <FillPage slug={route.slug} />
      ) : (
        <AppShell title="页面不存在" variant="form">
          <div className="itei-panel" role="alert">
            <p style={{ margin: '0 0 16px' }}>
              错误：未找到路径 {route.pathname}，请核对填报链接或重新扫描二维码。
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
