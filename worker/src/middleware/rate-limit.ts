import type { MiddlewareHandler } from 'hono';
import type { Env } from '../types';

export function createRateLimitMiddleware(
  bindingKey: 'UPLOAD_LIMIT' | 'SUBMIT_LIMIT' | 'LOGIN_LIMIT',
): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const limiter = c.env?.[bindingKey];
    if (limiter && typeof limiter.limit === 'function') {
      const clientIp =
        c.req.header('cf-connecting-ip')?.trim() ||
        c.req.header('x-real-ip')?.trim() ||
        'local-client';

      const outcome = await limiter.limit({ key: `${bindingKey}:${clientIp}` });
      if (!outcome.success) {
        c.header('Retry-After', '60');
        return c.json(
          {
            code: 'RATE_LIMITED',
            error: '错误：请求过于频繁，请稍后再试',
          },
          429,
        );
      }
    }
    await next();
  };
}
