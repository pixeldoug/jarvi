import { notifyPlanError } from './plans';
import { LOCALE_HEADER } from '@jarvi/shared';
import { getCurrentLocale } from '../i18n/instance';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

export class ApiError extends Error {
  constructor(
    public status: number,
    public data: unknown,
  ) {
    const msg = typeof data === 'object' && data && 'error' in data
      ? String((data as Record<string, unknown>).error)
      : `HTTP ${status}`;
    super(msg);
    this.name = 'ApiError';
  }
}

function getToken(): string | null {
  return localStorage.getItem('jarvi_token');
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // The server answers (errors, AI, e-mails it sends) in the UI language.
    [LOCALE_HEADER]: getCurrentLocale(),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    // A different tab may have switched accounts while the response was
    // pending. Reject the caller's request without notifying the new login.
    if (token !== getToken()) throw new ApiError(response.status, body);
    // Notify the app when the backend rejects due to expired subscription
    if (
      response.status === 403 &&
      typeof body === 'object' &&
      body !== null &&
      ((body as Record<string, unknown>).code === 'SUBSCRIPTION_REQUIRED' ||
        (body as Record<string, unknown>).error === 'subscription_required')
    ) {
      window.dispatchEvent(new CustomEvent('jarvi:subscription_required'));
    }
    // Grátis limit or a Pro-only feature: the upgrade dialog opens.
    notifyPlanError(response.status, body);
    throw new ApiError(response.status, body);
  }

  const text = await response.text();
  return text ? JSON.parse(text) : (undefined as unknown as T);
}

export const apiClient = {
  get<T>(path: string): Promise<T> {
    return request<T>(path, { method: 'GET' });
  },

  post<T>(path: string, body?: unknown): Promise<T> {
    return request<T>(path, {
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  },

  put<T>(path: string, body?: unknown): Promise<T> {
    return request<T>(path, {
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  },

  patch<T>(path: string, body?: unknown): Promise<T> {
    return request<T>(path, {
      method: 'PATCH',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  },

  delete<T>(path: string): Promise<T> {
    return request<T>(path, { method: 'DELETE' });
  },
};
