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
          <div className="itei-admin-login__field">
            <a className="itei-admin-login__submit itei-admin-login__link" href="/admin">
              {ACCESS_LABEL}
            </a>
            <p className="itei-admin-login__subtitle">使用授权邮箱接收验证码。已通过验证可直接进入后台。</p>
          </div>
          <div className="itei-admin-login__field itei-admin-login__alternative">
            <a className="itei-admin-login__link itei-admin-login__secondary" href="/admin/login">
              {PASSWORD_LABEL}
            </a>
            <p className="itei-admin-login__subtitle">先通过 Cloudflare Access 验证，再输入 ITEINav 邮箱和密码。</p>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
