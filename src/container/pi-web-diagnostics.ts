import { isPiWebStopRequest } from './pi-web';

export const PI_WEB_REQUEST_ID = 'x-codeflare-vibe-request-id';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const transportCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']);

export function piWebDiagnosticId(value: string | null): string | undefined {
  return value && uuid.test(value) ? value : undefined;
}

export function piWebDiagnosticKind(pathname: string, method: string): string {
  if (isPiWebStopRequest(pathname, method)) return 'stop';
  const path = pathname.replace(/^\/api\/pi-web\/[^/]+\/(?:g\/[1-9][0-9]*\/(?:a\/[a-f0-9-]{36}\/)?)?/, '');
  if (/^api\/machines\/[^/]+\/navigation\/projects(?:\/|$)/.test(path)) return 'navigation-order';
  if (path === '') return 'document';
  if (path.startsWith('assets/')) return 'asset';
  if (/^_(?:intent|switch|cancel)$/.test(path)) return 'control';
  const endpoint = /^api\/(?:machines\/local\/)?sessions\/[^/]+\/(.+)$/.exec(path)?.[1];
  return endpoint === 'commands/run' ? 'command' : endpoint === 'transcript-snapshot' ? 'snapshot'
    : endpoint === 'status' || endpoint === 'prompt' ? endpoint : 'other';
}

export function piWebDiagnosticOperation(method: string): string {
  return ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? method : 'other';
}

export function piWebTransportEvidence(error: unknown): { cause: string; transportCode?: string } {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return { cause: 'timeout' };
    if ('code' in error && typeof error.code === 'string' && transportCodes.has(error.code)) {
      return { cause: error.code === 'ETIMEDOUT' ? 'timeout' : 'connection', transportCode: error.code };
    }
  }
  return { cause: 'unknown' };
}
