import React from 'react';

export interface AppShellNavItem {
  key: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export interface AppShellProps {
  /** Page title; defaults to "高端医疗装备征集与需求调研" in form mode and honors explicit channel titles */
  title?: string;
  variant?: 'form' | 'admin';
  /** Enables 1240px two-column workbench width on desktop Step 2 form filling */
  wide?: boolean;
  /** Deprecated decorative banner toggle; always suppressed in 'form' mode */
  showBanner?: boolean;
  navItems?: AppShellNavItem[];
  activeNavKey?: string;
  onNavChange?: (key: string) => void;
  headerActions?: React.ReactNode;
  actions?: React.ReactNode;
  /** Optional slot directly beneath header double rule (e.g. unnumbered 3-step bar) */
  subHeader?: React.ReactNode;
  /** Optional operational notice slot at top of main content container */
  notice?: React.ReactNode;
  /** Optional explicit footer; omitted by default to eliminate explanatory footer noise */
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const DEFAULT_FORM_TITLE = '高端医疗装备征集与需求调研';
const DEFAULT_ADMIN_TITLE = '高端医疗装备征集与需求调研 · 管理后台';

export const AppShell: React.FC<AppShellProps> = ({
  title,
  variant = 'form',
  wide = false,
  navItems,
  activeNavKey,
  onNavChange,
  headerActions,
  actions,
  subHeader,
  notice,
  footer,
  children,
}) => {
  const resolvedTitle =
    variant === 'form'
      ? title?.trim() || DEFAULT_FORM_TITLE
      : title?.trim() || DEFAULT_ADMIN_TITLE;

  const resolvedActions = headerActions ?? actions;
  const hasNav = Array.isArray(navItems) && navItems.length > 0;

  const handleNavClick = (item: AppShellNavItem) => {
    if (item.disabled) return;
    if (item.onClick) {
      item.onClick();
    } else if (onNavChange) {
      onNavChange(item.key);
    }
  };

  const isNavItemActive = (item: AppShellNavItem): boolean => {
    if (typeof item.active === 'boolean') {
      return item.active;
    }
    return activeNavKey !== undefined && item.key === activeNavKey;
  };

  const subheaderInnerClass =
    variant === 'admin'
      ? 'itei-subheader__inner itei-subheader__inner--admin'
      : wide
        ? 'itei-subheader__inner itei-subheader__inner--form itei-subheader__inner--form-wide'
        : 'itei-subheader__inner itei-subheader__inner--form';

  const containerClass =
    variant === 'admin'
      ? 'itei-container itei-container--admin'
      : wide
        ? 'itei-container itei-container--form itei-container--form-wide'
        : 'itei-container itei-container--form';

  return (
    <div className={`itei-shell itei-shell--${variant}`}>
      <div className="itei-header-wrap">
        <header className="itei-header" role="banner">
          <div className="itei-header__brand">
            <img
              src="/itei-logo.png"
              alt="机械工业仪器仪表综合技术经济研究所"
              className="itei-header__logo"
              height={28}
              decoding="async"
            />
          </div>
          <div className="itei-header__main">
            <h1 className="itei-header__title" title={resolvedTitle}>
              {resolvedTitle}
            </h1>
            {hasNav || resolvedActions ? (
              <div className="itei-header__right itei-no-print">
                {hasNav && (
                  <nav className="itei-header__nav" aria-label="视图切换">
                    {navItems.map((item) => {
                      const active = isNavItemActive(item);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={item.disabled}
                          className={`itei-header__nav-item${active ? ' is-active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          onClick={() => handleNavClick(item)}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </nav>
                )}
                {resolvedActions && (
                  <div className="itei-header__actions">{resolvedActions}</div>
                )}
              </div>
            ) : null}
          </div>
        </header>
        <div className="itei-header-rule" aria-hidden="true" />
        {hasNav && (
          <nav className="itei-mobile-nav itei-no-print" aria-label="移动端视图切换">
            <div className="itei-mobile-nav__inner">
              {navItems.map((item) => {
                const active = isNavItemActive(item);
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={item.disabled}
                    className={`itei-mobile-nav__item${active ? ' is-active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleNavClick(item)}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </nav>
        )}
        {subHeader ? (
          <div className="itei-subheader itei-no-print">
            <div className={subheaderInnerClass}>{subHeader}</div>
          </div>
        ) : null}
      </div>

      <main className="itei-main">
        <div className={containerClass}>
          {notice}
          {children}
        </div>
      </main>

      {footer ? (
        <footer className="itei-footer itei-no-print" role="contentinfo">
          <div className="itei-footer__inner">{footer}</div>
        </footer>
      ) : null}
    </div>
  );
};

export default AppShell;
