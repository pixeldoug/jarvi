import { appEvents } from '@/lib/events';
import { api, ApiError, setSessionToken } from './client';
import { onboardingApi } from './endpoints';

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

describe('api client', () => {
  const onUnauthorized = jest.fn();
  let unsubscribe: () => void;

  beforeEach(() => {
    onUnauthorized.mockReset();
    unsubscribe = appEvents.on('unauthorized', onUnauthorized);
    setSessionToken(null);
  });

  afterEach(() => unsubscribe());

  it('sends the session token and returns arrays untouched', async () => {
    setSessionToken('abc');
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, [{ id: 't1' }]));
    globalThis.fetch = fetchMock;
    await expect(api.get('/api/tasks')).resolves.toEqual([{ id: 't1' }]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer abc');
  });

  it('assigns a separate action ID to each visit to the same onboarding step', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, { success: true }));
    globalThis.fetch = fetchMock;
    await onboardingApi.recordStep('tracking', 'skipped');
    await onboardingApi.recordStep('tracking', 'skipped');
    const bodies = fetchMock.mock.calls.map(([, request]) => JSON.parse(request.body));
    for (const body of bodies) {
      expect(body).toMatchObject({ step: 'tracking', action: 'skipped', actionId: expect.any(String) });
      expect(body.actionId).toMatch(/^[a-zA-Z0-9_-]{1,96}$/);
    }
    expect(bodies[0].actionId).not.toBe(bodies[1].actionId);
  });

  it('signs out when the active session is rejected', async () => {
    setSessionToken('expired');
    globalThis.fetch = jest.fn().mockResolvedValue(jsonResponse(403, { error: 'Invalid token' }));
    await expect(api.get('/api/tasks')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('ignores a 401 for a request sent before the session started', async () => {
    let respond: (response: Response) => void = () => undefined;
    globalThis.fetch = jest.fn(() => new Promise<Response>((resolve) => (respond = resolve)));
    const pending = api.post('/api/onboarding/step', { step: 'whatsapp' });
    setSessionToken('fresh');
    respond(jsonResponse(401, { error: 'Access token required' }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('ignores a subscription refusal from an earlier session but reports one for the active login', async () => {
    const onPaywall = jest.fn();
    const off = appEvents.on('subscription_required', onPaywall);
    try {
      setSessionToken('first');
      globalThis.fetch = jest.fn().mockResolvedValue(jsonResponse(403, { code: 'SUBSCRIPTION_REQUIRED' }));
      const pending = api.post('/api/tasks/one/restore', { receipt: 'test' });
      setSessionToken('second');
      await expect(pending).rejects.toMatchObject({ status: 403 });
      expect(onPaywall).not.toHaveBeenCalled();
      await expect(api.post('/api/tasks')).rejects.toMatchObject({ status: 403 });
      expect(onPaywall).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('turns network failures into a readable error', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    await expect(api.get('/api/tasks')).rejects.toMatchObject({ status: 0, message: expect.stringContaining('conexão') });
  });
});
