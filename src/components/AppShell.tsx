import React from 'react';

export interface AppShellNavItem {
  key: string;
  label: string;
  active?: boolean;
  onClick: () => void;
}

export interface AppShellProps {
  title: string;
  variant?: 'form' | 'admin';
  showBanner?: boolean;
  navItems?: AppShellNavItem[];
  headerActions?: React.ReactNode;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  title,
  variant = 'form',
  showBanner = false,
  navItems,
  headerActions,
  children,
}) => {
  return (
    <div className="itei-shell">
      <div className="itei-header-wrap">
        <header className="itei-header" role="banner">
          <div className="itei-header__brand">
            <img
              src="/itei-logo.png"
              alt="机械工业仪器仪表综合技术经济研究所"
              className="itei-header__logo"
            />
          </div>
          <div className="itei-header__main">
            <h1 className="itei-header__title" title={title}>
              {title}
            </h1>
            {(navItems?.length || headerActions) ? (
              <div className="itei-header__right">
                {navItems && navItems.length > 0 && (
                  <nav className="itei-header__nav" aria-label="视图切换">
                    {navItems.map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className={`itei-header__nav-item${item.active ? ' is-active' : ''}`}
                        aria-current={item.active ? 'page' : undefined}
                        onClick={item.onClick}
                      >
                        {item.label}
                      </button>
                    ))}
                  </nav>
                )}
                {headerActions && <div className="itei-header__actions">{headerActions}</div>}
              </div>
            ) : null}
          </div>
        </header>
        <div className="itei-header-rule" />
      </div>

      {showBanner && (
        <div className="itei-banner" aria-hidden="true">
          <img
            src="/itei-banner.webp"
            alt=""
            loading="lazy"
            className="itei-banner__img"
          />
        </div>
      )}

      <main className="itei-main">
        <div
          className={`itei-container ${
            variant === 'admin' ? 'itei-container--admin' : 'itei-container--form'
          }`}
        >
          {children}
        </div>
      </main>

      <footer className="itei-footer" role="contentinfo">
        <div className="itei-footer__inner">
          <span className="itei-footer__org">机械工业仪器仪表综合技术经济研究所（ITEI）</span>
          <span>在线信息填报系统</span>
        </div>
      </footer>
    </div>
  );
};
