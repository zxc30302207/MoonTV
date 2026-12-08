/* eslint-disable @typescript-eslint/no-var-requires */

const mockGetVerifiedAuthInfo = jest.fn();
const mockGetAvailableApiSites = jest.fn();

jest.mock('@/lib/auth-server', () => ({
  getVerifiedAuthInfo: mockGetVerifiedAuthInfo,
}));

jest.mock('@/lib/config', () => ({
  getAvailableApiSites: mockGetAvailableApiSites,
}));

describe('/api/config/sources active authorization', () => {
  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    Object.assign(globalThis, { Headers, Request, Response });
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects a session that fails current-user verification', async () => {
    mockGetVerifiedAuthInfo.mockResolvedValue(null);
    const { GET } = await import('./route');
    const { NextRequest } = await import('next/server');

    const response = await GET(
      new NextRequest('http://localhost/api/config/sources')
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
  });

  it('preserves source filtering for a verified database user', async () => {
    mockGetVerifiedAuthInfo.mockResolvedValue({
      username: 'alice',
      role: 'user',
    });
    mockGetAvailableApiSites.mockResolvedValue([{ key: 'allowed' }]);
    const { GET } = await import('./route');
    const { NextRequest } = await import('next/server');

    const response = await GET(
      new NextRequest('http://localhost/api/config/sources')
    );

    expect(response.status).toBe(200);
    expect(mockGetAvailableApiSites).toHaveBeenCalledWith('alice');
    expect(await response.json()).toEqual([{ key: 'allowed' }]);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('preserves verified local-mode access without inventing a username', async () => {
    mockGetVerifiedAuthInfo.mockResolvedValue({
      mode: 'localstorage',
      role: 'user',
    });
    mockGetAvailableApiSites.mockResolvedValue([]);
    const { GET } = await import('./route');
    const { NextRequest } = await import('next/server');

    const response = await GET(
      new NextRequest('http://localhost/api/config/sources')
    );

    expect(response.status).toBe(200);
    expect(mockGetAvailableApiSites).toHaveBeenCalledWith(undefined);
  });
});

export {};
