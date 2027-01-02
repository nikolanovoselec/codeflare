import { ZodType } from 'zod';

export class ApiError extends Error {
  public steps?: Array<{ step: string; status: string; error?: string }>;
  /** Error code from backend (e.g., QUOTA_EXCEEDED, PENDING, BLOCKED) */
  public code?: string;
  /** Set when this 401 already triggered a redirect to sign-in. The UI should
   *  render a calm "redirecting" state rather than an error page, and callers
   *  must still let the rejection settle (never hang) — REQ-AUTH-022 AC1. */
  public authRedirect?: boolean;

  constructor(
    message: string,
    public status: number,
    public statusText: string,
    public body?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message.trim() ? error.message : fallback;
}

interface BaseFetchOptions {
  credentials?: RequestCredentials;
  schema?: ZodType;
  basePath?: string;
  onSuccessStatus?: (status: number) => void;
}

export function redirectExpiredSession(): boolean {
  const path = window.location.pathname;
  const authenticatedPath = path === '/app'
    || path.startsWith('/app/')
    || path === '/admin'
    || path.startsWith('/admin/')
    || path === '/operators';
  if (!authenticatedPath) return false;
  try { window.location.replace('/'); } catch { /* non-browser/test env */ }
  return true;
}

function isHtmlResponse(response: Response, body: string): boolean {
  const contentType = response.headers?.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  return contentType === 'text/html' || /^\s*<!doctype\s|^\s*<html[\s>]/i.test(body);
}

function expiredSessionError(message: string, body?: unknown): ApiError {
  const error = new ApiError(message, 401, 'Unauthorized', body);
  error.authRedirect = redirectExpiredSession();
  return error;
}

export async function baseFetch<T>(
  url: string,
  init: RequestInit,
  options: BaseFetchOptions = {}
): Promise<T> {
  const finalUrl = options.basePath ? `${options.basePath}${url}` : url;
  const response = await fetch(finalUrl, {
    ...init,
    credentials: options.credentials ?? 'include',
    redirect: 'manual',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      ...(init.body !== undefined && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  // Detect CF Access auth redirects: when a session cookie expires, CF Access
  // returns a 302 to its login page. With redirect:'manual' this surfaces as a
  // 3xx (or status 0 for opaque redirects) instead of silently following to HTML
  // — which previously caused JSON parse failures and, with CF Access's injected
  // scripts, a full page reload.
  if (
    response.type === 'opaqueredirect'
    || response.status === 0
    || (response.status >= 300 && response.status < 400)
  ) {
    throw expiredSessionError('Authentication redirect detected. Your session may have expired.');
  }

  // A Cloudflare Challenge Page is not an Access login. Keep pending forms in place.
  if (response.status === 403 && response.headers?.get('cf-mitigated') === 'challenge') {
    const error = new ApiError('Cloudflare blocked the request with a security check.', 403, response.statusText);
    error.code = 'CLOUDFLARE_CHALLENGE';
    throw error;
  }

  if (!response.ok) {
    const body = await response.text().catch(() => undefined);
    let errorMessage = body || `HTTP ${response.status}`;
    let steps: Array<{ step: string; status: string; error?: string }> | undefined;

    // HTML server failures are not evidence of expired authentication.
    // Preserve their status without exposing HTML or navigating away.
    if (body && isHtmlResponse(response, body)) {
      if (response.status >= 500 && response.status < 600) {
        throw new ApiError(
          `HTTP ${response.status}: Server error. Please try again later.`,
          response.status,
          response.statusText,
        );
      }
      // Keep CF Access login recovery (e.g., an HTML 403) unchanged.
      throw expiredSessionError(
        'Authentication expired. Please refresh the page to log in again.',
        body,
      );
    }

    // Auto-redirect to login on 401 (expired session cookie).
    // Only redirect from authenticated pages (/app/*, /admin/*, /operators).
    // Login page (/, /login) and public pages handle 401 in their own error flow.
    // REQ-AUTH-022 AC1: redirect via location.replace (not href, so Back does not
    // return to the dead page) AND throw an authRedirect-tagged ApiError. The old
    // never-resolving promise hung the bootstrap promise, leaving the SPA stuck on
    // its loading shell = the blank/white page on return-from-background.
    if (response.status === 401) {
      const redirectError = expiredSessionError('Session expired. Redirecting to sign in.', body);
      if (redirectError.authRedirect) throw redirectError;
    }

    let code: string | undefined;
    try {
      if (body) {
        const parsed = JSON.parse(body);
        if (parsed.error) errorMessage = parsed.error;
        if (Array.isArray(parsed.steps)) steps = parsed.steps;
        if (typeof parsed.code === 'string') code = parsed.code;
      }
    } catch {
      // Not JSON, use raw text
    }
    const apiError = new ApiError(
      errorMessage,
      response.status,
      response.statusText,
      body
    );
    if (steps) apiError.steps = steps;
    if (code) apiError.code = code;
    throw apiError;
  }

  options.onSuccessStatus?.(response.status);
  const text = await response.text();
  if (isHtmlResponse(response, text)) {
    throw expiredSessionError('Authentication expired. Redirecting to sign in.', text);
  }
  if (!text) {
    if (options.schema) {
      throw new ApiError(
        'Expected response body but received empty response',
        response.status,
        response.statusText
      );
    }
    return undefined as T;
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(
      'Invalid JSON response from server',
      response.status,
      response.statusText
    );
  }

  if (options.schema) {
    return options.schema.parse(data) as T;
  }
  return data as T;
}
