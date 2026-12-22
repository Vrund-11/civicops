import { sha256FileHex } from './format';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details?: Record<string, unknown>;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    requestId: string | null;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isConflictError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 409;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const API_BASE = '/api/v1';

const NO_REFRESH_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/invitations/accept',
]);

let refreshPromise: Promise<boolean> | null = null;
let onUnauthenticatedCallback: (() => void) | null = null;

export function setOnUnauthenticated(cb: (() => void) | null): void {
  onUnauthenticatedCallback = cb;
}

async function performSilentRefresh(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Request-Id': newIdempotencyKey() },
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

export interface ApiRequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  idempotencyKey?: string;
  skipAuthRefresh?: boolean;
  query?: Record<string, string | number | boolean | null | undefined>;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | boolean | null | undefined>,
): string {
  const full = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return full;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${full}?${qs}` : full;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const requestIdHeader = res.headers.get('X-Request-Id');
  let code = 'INTERNAL_ERROR';
  let message = res.statusText || 'Request failed';
  let requestId = requestIdHeader;
  let details: Record<string, unknown> | undefined;

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const payload = (await res.json()) as {
        error?: { code?: string; message?: string; details?: Record<string, unknown> };
        requestId?: string;
      };
      if (payload.error?.code) code = payload.error.code;
      if (payload.error?.message) message = payload.error.message;
      if (payload.error?.details) details = payload.error.details;
      if (payload.requestId) requestId = payload.requestId;
    } catch {
      // Keep fallback message
    }
  } else {
    try {
      const text = await res.text();
      if (text) message = text.slice(0, 200);
    } catch {
      // Ignore
    }
  }

  return new ApiError({ status: res.status, code, message, requestId, details });
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
  hasRetried = false,
): Promise<T> {
  const { body, idempotencyKey, skipAuthRefresh, query, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);

  if (!headers.has('X-Request-Id')) {
    headers.set('X-Request-Id', newIdempotencyKey());
  }
  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }

  let encodedBody: BodyInit | undefined;
  if (body instanceof FormData) {
    encodedBody = body;
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    encodedBody = JSON.stringify(body);
  }

  const url = buildUrl(path, query);
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers,
      body: encodedBody,
      credentials: 'include',
    });
  } catch (err) {
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: err instanceof Error ? err.message : 'Unable to reach CivicOps server.',
      requestId: null,
    });
  }

  const cleanPath = path.split('?')[0] ?? path;
  if (
    res.status === 401 &&
    !hasRetried &&
    !skipAuthRefresh &&
    !NO_REFRESH_PATHS.has(cleanPath)
  ) {
    const refreshed = await performSilentRefresh();
    if (refreshed) {
      return apiRequest<T>(path, options, true);
    }
    if (onUnauthenticatedCallback) {
      onUnauthenticatedCallback();
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return (await res.text()) as unknown as T;
  }

  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: ApiRequestOptions['query'], opts?: Omit<ApiRequestOptions, 'query' | 'method'>) =>
    apiRequest<T>(path, { ...opts, method: 'GET', query }),

  post: <T>(
    path: string,
    body?: unknown,
    opts?: Omit<ApiRequestOptions, 'body' | 'method'>,
  ) => apiRequest<T>(path, { ...opts, method: 'POST', body }),

  patch: <T>(
    path: string,
    body?: unknown,
    opts?: Omit<ApiRequestOptions, 'body' | 'method'>,
  ) => apiRequest<T>(path, { ...opts, method: 'PATCH', body }),

  delete: <T>(path: string, opts?: Omit<ApiRequestOptions, 'method'>) =>
    apiRequest<T>(path, { ...opts, method: 'DELETE' }),

  uploadMultipart: <T>(path: string, formData: FormData, opts?: Omit<ApiRequestOptions, 'body' | 'method'>) =>
    apiRequest<T>(path, { ...opts, method: 'POST', body: formData }),
};

export async function uploadReportAttachment(
  reportId: string,
  file: File,
  evidenceStage: 'initial' | 'progress' | 'completion',
  checksumSha256?: string,
): Promise<{ id: string }> {
  const checksum = checksumSha256 ?? (await sha256FileHex(file));

  try {
    const presign = await api.post<{ attachmentId: string; uploadUrl: string }>(
      `/reports/${reportId}/attachments/presign`,
      {
        filename: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        checksumSha256: checksum,
        evidenceStage,
      },
    );

    const putRes = await fetch(presign.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    if (!putRes.ok) {
      throw new Error('Presigned upload rejected');
    }

    await api.post(`/reports/${reportId}/attachments/${presign.attachmentId}/complete`, {
      checksumSha256: checksum,
    });
    return { id: presign.attachmentId };
  } catch {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('evidenceStage', evidenceStage);
    return api.uploadMultipart<{ id: string }>(`/reports/${reportId}/attachments`, fd);
  }
}
