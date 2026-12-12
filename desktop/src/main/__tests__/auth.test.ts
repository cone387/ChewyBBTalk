import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
  decryptString: (value: Buffer) => value.toString().replace('encrypted:', ''),
} }));

const storeState: Record<string, unknown> = {
  'auth.apiUrl': 'https://example.test',
  auth: { apiUrl: 'https://example.test', email: '', displayName: '', refreshToken: 'refresh-token' },
};

vi.mock('../store', () => ({
  store: {
    get: vi.fn((key: string) => storeState[key]),
    set: vi.fn((key: string, value: unknown) => { storeState[key] = value; }),
  },
}));

function token(exp = Math.floor(Date.now() / 1000) + 3600) {
  const payload = Buffer.from(JSON.stringify({ exp, sub: '42', purpose: 'access' })).toString('base64url');
  return `header.${payload}.signature`;
}

describe('desktop auth refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.restoreAllMocks();
    storeState['auth.apiUrl'] = 'https://example.test';
    delete storeState['auth.email'];
    delete storeState['auth.displayName'];
    delete storeState['auth.userId'];
    storeState.auth = { apiUrl: 'https://example.test', email: '', displayName: '', refreshToken: 'refresh-token' };
  });

  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('keeps the current access token when refresh fails due to a network error', async () => {
    const access = token();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access, refresh: 'refresh-token' }), { status: 200 }))
      .mockRejectedValueOnce(new Error('network down')));

    const auth = await import('../auth');
    await auth.login('alice@example.com', 'password');
    const refreshed = await auth.refreshAccessToken();

    expect(refreshed).toBe(false);
    expect(auth.getAccessToken()).toBe(access);
  });

  it('shares one refresh request for concurrent refresh callers', async () => {
    const access = token();
    let resolveRefresh: ((response: Response) => void) | undefined;
    const refreshResponse = new Promise<Response>((resolve) => { resolveRefresh = resolve; });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access, refresh: 'refresh-token' }), { status: 200 }))
      .mockReturnValueOnce(refreshResponse));

    const auth = await import('../auth');
    await auth.login('alice@example.com', 'password');
    const first = auth.refreshAccessToken();
    const second = auth.refreshAccessToken();
    resolveRefresh?.(new Response(JSON.stringify({ access: token(), refresh: 'rotated-refresh' }), { status: 200 }));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });
});

it('does not restore a logged-out session from a delayed refresh response', async () => {
  vi.resetModules();
  storeState.auth = { apiUrl: 'https://example.test', refreshToken: 'refresh-token' };
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve; })));
  const auth = await import('../auth');
  const pending = auth.refreshAccessToken();
  auth.logout();
  finish(new Response(JSON.stringify({ access: token(), refresh: 'late-token' })));
  expect(await pending).toBe(false);
  expect(auth.getAccessToken()).toBeNull();
  expect((storeState.auth as any).refreshToken).toBeUndefined();
  vi.unstubAllGlobals();
});

it('a delayed login cannot override a newer login or persist its server', async () => {
  vi.resetModules();
  vi.useFakeTimers();
  storeState['auth.apiUrl'] = 'https://example.test';
  delete storeState['auth.email'];
  delete storeState['auth.displayName'];
  delete storeState['auth.userId'];
  storeState.auth = { apiUrl: 'https://example.test', email: '', displayName: '' };
  let finish!: (value: Response) => void;
  const newer = token();
  vi.stubGlobal('fetch', vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ access: newer, refresh: 'newer', user: { email: 'new@example.com', display_name: 'New' } }))));
  const auth = await import('../auth');
  const old = auth.login('old@example.com', 'password', 'https://old.test');
  expect((await auth.login('new@example.com', 'password', 'https://new.test')).ok).toBe(true);
  finish(new Response(JSON.stringify({ access: 'old-token', refresh: 'old-refresh' })));
  expect((await old).ok).toBe(false);
  expect(auth.getAccessToken()).toBe(newer);
  expect(storeState['auth.apiUrl']).toBe('https://new.test');
  auth.logout();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

it('never returns an expired access token after an offline refresh and keeps encrypted credentials', async () => {
  vi.resetModules(); vi.useFakeTimers();
  storeState['auth.apiUrl'] = 'https://example.test';
  delete storeState['auth.email'];
  delete storeState['auth.displayName'];
  delete storeState['auth.userId'];
  storeState.auth = { apiUrl: 'https://example.test', email: '', displayName: '' };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'secret' }))).mockRejectedValue(new Error('offline')));
  const auth = await import('../auth');
  expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
  expect((storeState.auth as any).refreshToken).toBeUndefined();
  expect((storeState.auth as any).encryptedRefreshToken).toBeTruthy();
  vi.setSystemTime(Date.now() + 2 * 3600_000);
  expect(await auth.getValidAccessToken()).toBeNull();
  expect(auth.getAuthState().status).toBe('offline');
  expect((storeState.auth as any).encryptedRefreshToken).toBeTruthy();
  auth.logout(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

it('refreshes once on a 401 and replays the request with the new token', async () => {
  vi.resetModules(); vi.useFakeTimers();
  storeState['auth.apiUrl'] = 'https://example.test';
  delete storeState['auth.email'];
  delete storeState['auth.displayName'];
  delete storeState['auth.userId'];
  storeState.auth = { apiUrl: 'https://example.test', email: '', displayName: '' };
  const fresh = token(Math.floor(Date.now() / 1000) + 7200);
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'secret' })))
    .mockResolvedValueOnce(new Response('{}', { status: 401 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ access: fresh, refresh: 'rotated' })))
    .mockResolvedValueOnce(new Response('{}')));
  const auth = await import('../auth');
  await auth.login('alice@example.com', 'password');
  expect((await auth.authenticatedFetch('/api/v1/bbtalk')).status).toBe(200);
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(4);
  expect((vi.mocked(fetch).mock.calls[3][1]?.headers as any).Authorization).toBe(`Bearer ${fresh}`);
  auth.logout(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

describe('desktop auth state machine', () => {
  const userToken = (userId = 42, exp = Math.floor(Date.now() / 1000) + 3600) =>
    `header.${Buffer.from(JSON.stringify({ exp, sub: String(userId), purpose: 'access' })).toString('base64url')}.signature`;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.restoreAllMocks();
    storeState['auth.apiUrl'] = 'https://example.test';
    delete storeState['auth.email'];
    delete storeState['auth.displayName'];
    delete storeState['auth.userId'];
    storeState.auth = { apiUrl: 'https://example.test', email: '', displayName: '', refreshToken: 'refresh-token' };
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('rejects server addresses that are not plain http(s) origins', async () => {
    const auth = await import('../auth');
    expect(() => auth.normalizeServer('ftp://example.test')).toThrow('有效的服务器地址');
    expect(() => auth.normalizeServer('https://example.test/path')).toThrow('有效的服务器地址');
    expect(() => auth.normalizeServer('https://user:pass@example.test')).toThrow('有效的服务器地址');
    expect(auth.normalizeServer(' https://example.test/ ')).toBe('https://example.test');
  });

  it('reports expired after a 401 refresh and offline after a server error refresh', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'r1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'r2' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('boom', { status: 500 })));
    const auth = await import('../auth');
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    expect(await auth.refreshAccessToken()).toBe(false);
    expect(auth.getAuthState().status).toBe('expired');
    expect(auth.isLoggedIn()).toBe(false);
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    expect(await auth.refreshAccessToken()).toBe(false);
    expect(auth.getAuthState().status).toBe('offline');
    expect(auth.getAccessToken()).toBeTruthy();
  });

  it('restores sessions and derives the submission scope from the token user id', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: userToken(), refresh: 'r1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: userToken(), refresh: 'r2' }), { status: 200 })));
    const auth = await import('../auth');
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    expect(auth.getSubmissionSession()).toEqual({
      scope: JSON.stringify(['https://example.test', '42']),
      generation: auth.getSessionGeneration(),
      apiUrl: 'https://example.test',
    });
    expect(await auth.tryRestoreSession()).toBe(true);
    auth.logout();
    expect(auth.getSubmissionSession()).toBeNull();
  });

  it('marks the session offline and rethrows when the request fails at the network level', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'r1' }), { status: 200 }))
      .mockRejectedValueOnce(new Error('network down')));
    const auth = await import('../auth');
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    await expect(auth.authenticatedFetch('/api/v1/bbtalk')).rejects.toThrow('network down');
    expect(auth.getAuthState().status).toBe('offline');
  });

  it('posts { email, password } to /auth/token and stores email and displayName with email fallback', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access: token(),
        refresh: 'r1',
        user: { id: 42, username: 'u_abc123', email: 'alice@example.com', display_name: 'Alice' },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access: token(),
        refresh: 'r2',
        user: { id: 42, username: 'u_abc123', email: 'alice@example.com', display_name: '' },
      }), { status: 200 })));

    const auth = await import('../auth');
    expect((await auth.login(' Alice@Example.com ', 'secret', 'https://custom.test')).ok).toBe(true);
    const [loginUrl, loginInit] = vi.mocked(fetch).mock.calls[0];
    expect(loginUrl).toBe('https://custom.test/api/v1/bbtalk/auth/token');
    expect(JSON.parse(loginInit!.body as string)).toEqual({ email: 'alice@example.com', password: 'secret' });
    expect(auth.getAuthState()).toEqual({
      status: 'authenticated',
      email: 'alice@example.com',
      displayName: 'Alice',
      apiUrl: 'https://custom.test',
      persistent: true,
    });

    expect((await auth.login('alice@example.com', 'secret', 'https://custom.test')).ok).toBe(true);
    expect(auth.getAuthState()).toEqual({
      status: 'authenticated',
      email: 'alice@example.com',
      displayName: 'alice@example.com',
      apiUrl: 'https://custom.test',
      persistent: true,
    });
  });

  it('surfaces email and displayName from desktop exchange tokens and preserves them across refresh', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token(), refresh: 'rotated-r2' }), { status: 200 })));

    const auth = await import('../auth');
    const generation = auth.beginLogin();
    auth.acceptTokens(
      { access: token(), refresh: 'r1', email: 'bob@example.com', display_name: 'Bob' },
      'https://example.test',
      generation,
    );
    expect(auth.getAuthState()).toEqual({
      status: 'authenticated',
      email: 'bob@example.com',
      displayName: 'Bob',
      apiUrl: 'https://example.test',
      persistent: true,
    });

    expect(await auth.refreshAccessToken()).toBe(true);
    expect(auth.getAuthState()).toEqual({
      status: 'authenticated',
      email: 'bob@example.com',
      displayName: 'Bob',
      apiUrl: 'https://example.test',
      persistent: true,
    });
  });

  it('sends fire-and-forget refresh token revocation on logout and clears local state immediately', async () => {
    const access = token();
    let resolveRevoke: ((response: Response) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access,
        refresh: 'r1',
        user: { email: 'alice@example.com', display_name: 'Alice' },
      }), { status: 200 }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRevoke = resolve; })));

    const auth = await import('../auth');
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    auth.logout();

    expect(auth.getAccessToken()).toBeNull();
    expect(auth.getAuthState()).toEqual({
      status: 'signed-out',
      email: '',
      displayName: '',
      apiUrl: 'https://example.test',
      persistent: true,
    });
    expect((storeState.auth as any).encryptedRefreshToken).toBeUndefined();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    const [revokeUrl, revokeInit] = vi.mocked(fetch).mock.calls[1];
    expect(revokeUrl).toBe('https://example.test/api/v1/bbtalk/auth/token/revoke');
    expect(revokeInit?.method).toBe('POST');
    expect((revokeInit?.headers as Record<string, string>).Authorization).toBe(`Bearer ${access}`);
    expect(JSON.parse(revokeInit?.body as string)).toEqual({ refresh: 'r1' });
    resolveRevoke?.(new Response(JSON.stringify({ message: 'ok' }), { status: 200 }));
  });

  it('completes logout immediately even when token revocation fails over the network', async () => {
    const access = token();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access,
        refresh: 'r1',
        user: { email: 'alice@example.com', display_name: 'Alice' },
      }), { status: 200 }))
      .mockRejectedValueOnce(new Error('network down')));

    const auth = await import('../auth');
    expect((await auth.login('alice@example.com', 'password')).ok).toBe(true);
    auth.logout();

    expect(auth.getAccessToken()).toBeNull();
    expect(auth.getAuthState().status).toBe('signed-out');
    expect(auth.getAuthState().email).toBe('');
    expect(auth.getAuthState().displayName).toBe('');
    await Promise.resolve();
  });

  it('skips revocation when logging out without an access token', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const auth = await import('../auth');
    auth.logout();
    expect(fetch).not.toHaveBeenCalled();
    expect(auth.getAuthState().status).toBe('signed-out');
  });

  it('hydrates empty auth.email and auth.displayName from /user/me during refresh for upgraded sessions', async () => {
    const refreshedAccess = token();
    storeState['auth.userId'] = '42';
    storeState['auth.email'] = '';
    storeState['auth.displayName'] = '';
    storeState.auth = {
      apiUrl: 'https://example.test',
      userId: '42',
      email: '',
      displayName: '',
      encryptedRefreshToken: 'encrypted:r1',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: refreshedAccess, refresh: 'r2' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 42, email: 'upgraded@example.com', display_name: 'Upgraded User' }), { status: 200 })));

    const auth = await import('../auth');
    const events: Array<{ status: string; email: string; displayName: string }> = [];
    auth.authEvents.on('change', (state) => {
      events.push({ status: state.status, email: state.email, displayName: state.displayName });
    });

    expect(await auth.refreshAccessToken()).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    const [meUrl, meInit] = vi.mocked(fetch).mock.calls[1];
    expect(meUrl).toBe('https://example.test/api/v1/bbtalk/user/me');
    expect((meInit?.headers as Record<string, string>).Authorization).toBe(`Bearer ${refreshedAccess}`);
    expect(auth.getAuthState()).toEqual({
      status: 'authenticated',
      email: 'upgraded@example.com',
      displayName: 'Upgraded User',
      apiUrl: 'https://example.test',
      persistent: true,
    });
    expect(events[events.length - 1]).toEqual({
      status: 'authenticated',
      email: 'upgraded@example.com',
      displayName: 'Upgraded User',
    });
  });

  it('keeps the refreshed session authenticated when /user/me hydration fails', async () => {
    const refreshedAccess = token();
    storeState['auth.userId'] = '42';
    storeState['auth.email'] = '';
    storeState['auth.displayName'] = '';
    storeState.auth = {
      apiUrl: 'https://example.test',
      userId: '42',
      email: '',
      displayName: '',
      encryptedRefreshToken: 'encrypted:r1',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: refreshedAccess, refresh: 'r2' }), { status: 200 }))
      .mockRejectedValueOnce(new Error('user me unreachable'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: refreshedAccess, refresh: 'r3' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('server error', { status: 500 })));

    const auth = await import('../auth');
    expect(await auth.refreshAccessToken()).toBe(true);
    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.getAccessToken()).toBe(refreshedAccess);
    expect(auth.getAuthState().status).toBe('authenticated');
    expect((storeState.auth as any).encryptedRefreshToken).toBeTruthy();

    expect(await auth.refreshAccessToken()).toBe(true);
    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.getAuthState().status).toBe('authenticated');
  });

  it('ignores a delayed /user/me hydration response after logout', async () => {
    const refreshedAccess = token();
    storeState['auth.userId'] = '42';
    storeState['auth.email'] = '';
    storeState['auth.displayName'] = '';
    storeState.auth = {
      apiUrl: 'https://example.test',
      userId: '42',
      email: '',
      displayName: '',
      encryptedRefreshToken: 'encrypted:r1',
    };
    let resolveMe!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: refreshedAccess, refresh: 'r2' }), { status: 200 }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveMe = resolve; }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'ok' }), { status: 200 })));

    const auth = await import('../auth');
    const pending = auth.refreshAccessToken();
    await vi.waitFor(() => expect(resolveMe).toBeTypeOf('function'));
    auth.logout();
    resolveMe(new Response(JSON.stringify({ id: 42, email: 'late@example.com', display_name: 'Late' }), { status: 200 }));

    expect(await pending).toBe(false);
    expect(auth.getAccessToken()).toBeNull();
    expect(auth.getAuthState()).toEqual({
      status: 'signed-out',
      email: '',
      displayName: '',
      apiUrl: 'https://example.test',
      persistent: true,
    });
  });
});
