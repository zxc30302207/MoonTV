/* eslint-disable @typescript-eslint/no-var-requires */

const mockGetAvailableApiSites = jest.fn();
const mockGetConfig = jest.fn();
const mockRateLimit = jest.fn(() => ({ allowed: true }));
const mockVerifyTVBoxTokenPayload = jest.fn();
const TVBOX_PASSWORD = 'tvbox-secret-long-enough';

const mockIsUserSessionCurrent = jest.fn();
jest.mock('@/lib/auth-server', () => ({
  isUserSessionCurrent: mockIsUserSessionCurrent,
}));

jest.mock('@/lib/config', () => ({
  getAvailableApiSites: mockGetAvailableApiSites,
  getConfig: mockGetConfig,
}));

jest.mock('@/lib/rate-limit', () => ({
  rateLimitTrustedClient: mockRateLimit,
  getRateLimitHeaders: () => ({}),
}));

jest.mock('@/lib/tvbox-auth', () => ({
  verifyTVBoxTokenPayload: mockVerifyTVBoxTokenPayload,
}));

describe('/api/tvbox/config', () => {
  const originalEnv = { ...process.env };

  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    Object.assign(globalThis, { Headers, Request, Response });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockRateLimit.mockReturnValue({ allowed: true });
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'supabase';
    mockIsUserSessionCurrent.mockResolvedValue(true);
    mockGetConfig.mockResolvedValue({
      UserConfig: {
        Users: [{ username: 'alice', role: 'user', banned: false }],
      },
      SiteConfig: {
        TVBoxEnabled: true,
        TVBoxPassword: TVBOX_PASSWORD,
      },
    });
    mockGetAvailableApiSites.mockResolvedValue([
      {
        api: 'https://normal.example/api.php/provide/vod',
        key: 'normal',
        name: 'Normal',
      },
    ]);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('shares the login budget and fails closed before loading TVBox configuration', async () => {
    mockRateLimit.mockReturnValueOnce({
      allowed: false,
      unavailable: true,
    } as never);
    const { GET } = await import('./route');

    const response = await GET(
      new Request('http://localhost/api/tvbox/config')
    );

    expect(response.status).toBe(503);
    expect(mockRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.anything() }),
      { limit: 10, windowMs: 60_000, prefix: 'login' }
    );
    expect(mockGetConfig).not.toHaveBeenCalled();
  });

  it('uses an explicitly enabled local secret instead of the site password', async () => {
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
    process.env.TVBOX_ENABLED = 'true';
    process.env.TVBOX_PASSWORD = TVBOX_PASSWORD;
    process.env.PASSWORD = 'primary-site-password';
    const { GET } = await import('./route');

    const primaryPasswordResponse = await GET(
      new Request('http://localhost/api/tvbox/config', {
        headers: { 'x-tvbox-password': 'primary-site-password' },
      })
    );
    const tvboxResponse = await GET(
      new Request('http://localhost/api/tvbox/config', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      })
    );

    expect(primaryPasswordResponse.status).toBe(401);
    expect(tvboxResponse.status).toBe(200);
    expect(mockGetAvailableApiSites).toHaveBeenCalledWith(undefined);
  });

  it('rejects an enabled weak TVBox secret before credential comparison', async () => {
    mockGetConfig.mockResolvedValue({
      UserConfig: { Users: [] },
      SiteConfig: { TVBoxEnabled: true, TVBoxPassword: 'weak-secret' },
    });
    const { GET } = await import('./route');

    const response = await GET(
      new Request('http://localhost/api/tvbox/config?un=legacy', {
        headers: { 'x-tvbox-password': 'weak-secret' },
      })
    );

    expect(response.status).toBe(503);
    expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
  });

  it('uses signed tokens to calculate user-visible sources', async () => {
    mockVerifyTVBoxTokenPayload.mockResolvedValue({
      username: 'alice',
      timestamp: 123,
    });
    const { GET } = await import('./route');

    await GET(
      new Request('http://localhost/api/tvbox/config?token=signed-token', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      }) as Request
    );

    expect(mockGetAvailableApiSites).toHaveBeenCalledWith('alice');
  });

  it('checks the signed generation instead of granting a recreated username', async () => {
    const sessionVersion = 'a'.repeat(64);
    mockVerifyTVBoxTokenPayload.mockResolvedValue({
      username: 'alice',
      timestamp: 123,
      sessionVersion,
    });
    mockIsUserSessionCurrent.mockResolvedValue(false);
    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/tvbox/config?token=signed-token', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      })
    );
    expect(mockIsUserSessionCurrent).toHaveBeenCalledWith(
      'alice',
      123,
      sessionVersion
    );
    expect(response.status).toBe(401);
    expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
  });

  it('keeps legacy base64 user URLs compatible without adult/user grants', async () => {
    const legacyUn = Buffer.from('alice', 'utf8').toString('base64');
    const { GET } = await import('./route');

    await GET(
      new Request(
        `http://localhost/api/tvbox/config?un=${encodeURIComponent(legacyUn)}`,
        { headers: { 'x-tvbox-password': TVBOX_PASSWORD } }
      ) as Request
    );

    expect(mockVerifyTVBoxTokenPayload).not.toHaveBeenCalled();
    expect(mockGetAvailableApiSites).toHaveBeenCalledWith(undefined);
  });

  it.each(['banned', 'deleted', 'revoked'])(
    'rejects %s signed sessions without exporting sources',
    async (state) => {
      mockVerifyTVBoxTokenPayload.mockResolvedValue({
        username: 'alice',
        timestamp: 123,
      });
      if (state !== 'revoked') {
        mockGetConfig.mockResolvedValue({
          SiteConfig: { TVBoxEnabled: true, TVBoxPassword: TVBOX_PASSWORD },
          UserConfig: {
            Users:
              state === 'deleted'
                ? []
                : [{ username: 'alice', role: 'user', banned: true }],
          },
        });
      } else {
        mockIsUserSessionCurrent.mockResolvedValue(false);
      }
      const { GET } = await import('./route');
      const response = await GET(
        new Request('http://localhost/api/tvbox/config?token=signed-token', {
          headers: { 'x-tvbox-password': TVBOX_PASSWORD },
        })
      );
      expect(response.status).toBe(401);
      expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
    }
  );

  it('rejects invalid signed tokens', async () => {
    mockVerifyTVBoxTokenPayload.mockResolvedValue(null);
    const { GET } = await import('./route');

    const response = await GET(
      new Request('http://localhost/api/tvbox/config?token=bad', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      }) as Request
    );

    expect(response.status).toBe(401);
    expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
  });
});

export {};
