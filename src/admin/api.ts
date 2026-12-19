export const SESSION_API = '/api/manage/v1';
export const ACCESS_API = '/admin/api/v1';

// Choose by page, never by the presence of a cookie. Both identities may be signed in.
export function adminApiBase(): string {
  const path = typeof window === 'undefined' ? '' : window.location.pathname;
  return /^\/(manage|login\/password)\/?$/.test(path) ? SESSION_API : ACCESS_API;
}
