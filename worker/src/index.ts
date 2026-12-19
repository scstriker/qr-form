import { Hono } from 'hono';
import type { FormTemplate } from '../../shared/schema-types';
import { FORM_TEMPLATE } from '../../shared/template';
import { requireAdminAccess, requireAdminSession } from './middleware/access';
import { cleanupOrphanFiles, createAdminRoutes } from './routes/admin';
import { createAdminAuthRoutes } from './routes/admin-auth';
import { createPublicRoutes } from './routes/public';
import type { AppExecutionContext, AppScheduledController, Env } from './types';

export type { Env } from './types';

export function createApp(template: FormTemplate = FORM_TEMPLATE): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.onError((err, c) => {
    console.error('[ITEIForm Worker Error]', err);
    return c.json(
      {
        code: 'INTERNAL_ERROR',
        error: '错误：服务器处理异常，请稍后重试',
      },
      500,
    );
  });

  app.route('/api/v1', createPublicRoutes(template));

  app.route('/admin/api/v1/auth', createAdminAuthRoutes('access'));
  app.use('/admin/api/*', requireAdminAccess);
  app.route('/admin/api/v1', createAdminRoutes());

  app.route('/api/manage/v1/auth', createAdminAuthRoutes('session'));
  app.use('/api/manage/*', requireAdminSession);
  app.route('/api/manage/v1', createAdminRoutes());

  // Never allow unmatched API routes to fall through to SPA index.html
  app.all('/api/*', (c) =>
    c.json({ code: 'API_NOT_FOUND', error: '错误：请求的公开接口不存在' }, 404),
  );
  app.all('/admin/api/*', (c) =>
    c.json({ code: 'ADMIN_API_NOT_FOUND', error: '错误：请求的管理端接口不存在' }, 404),
  );

  // Non-API requests (e.g. non-navigate probes or direct Worker hits) delegate to Cloudflare Static Assets
  app.all('*', (c) => {
    if (c.env.ASSETS && typeof c.env.ASSETS.fetch === 'function') {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.json({ code: 'NOT_FOUND', error: '错误：未找到页面资源' }, 404);
  });

  return app;
}

export async function scheduled(
  _controller: AppScheduledController,
  env: Env,
  ctx: AppExecutionContext,
): Promise<void> {
  ctx.waitUntil(cleanupOrphanFiles(env));
}

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled,
};
