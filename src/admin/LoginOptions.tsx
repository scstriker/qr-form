import React from 'react';
import { AppShell } from '../components/AppShell';

export const ACCESS_LABEL = 'Cloudflare Access 邮箱验证码登录';
export const PASSWORD_LABEL = 'ITEINav 统一身份密码登录';

export function LoginOptions() {
  return (
    <AppShell title="高端医疗装备征集与需求调研 · 管理后台" variant="admin">
      <div className="itei-admin-login-wrap">
        <section className="itei-admin-login" aria-labelledby="admin-login-title">
          <h2 id="admin-login-title" className="itei-admin-login__title">管理后台登录</h2>
          <a className="itei-admin-login__submit itei-admin-login__link" href="/admin">
            {ACCESS_LABEL}
          </a>
          <a className="itei-admin-login__link itei-admin-login__secondary" href="/login/password">
            {PASSWORD_LABEL}
          </a>
        </section>
      </div>
    </AppShell>
  );
}
