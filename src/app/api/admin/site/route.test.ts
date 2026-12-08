/* eslint-disable @typescript-eslint/no-var-requires */
import type { NextRequest } from 'next/server';

const mockGetVerifiedAuthInfo = jest.fn();
const mockGetConfig = jest.fn();
const mockSetAdminConfig = jest.fn();

jest.mock('@/lib/auth-server', () => ({
  getVerifiedAuthInfo: mockGetVerifiedAuthInfo,
}));
jest.mock('@/lib/config', () => ({ getConfig: mockGetConfig }));
jest.mock('@/lib/db', () => ({
  getStorage: () => ({ setAdminConfig: mockSetAdminConfig }),
}));

describe('admin site TVBox password policy', () => {
  const originalEnv = { ...process.env };

  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    Object.assign(globalThis, { Headers, Request, Response });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'supabase';
    mockGetVerifiedAuthInfo.mockResolvedValue({
      username: 'alice',
      role: 'admin',
    });
    mockGetConfig.mockResolvedValue({
      ConfigFile: JSON.stringify({ api_site: {} }),
      SiteConfig: { TVBoxEnabled: false, TVBoxPassword: '' },
      UserConfig: { Users: [{ username: 'alice', role: 'admin' }] },
    });
    mockSetAdminConfig.mockResolvedValue(undefined);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function saveTVBox(password: string) {
    const { POST } = await import('./route');
    return POST(
      new Request('https://site.example/api/admin/site', {
        method: 'POST',
        body: JSON.stringify({
          SiteName: 'MoonTV',
          Announcement: '',
          SearchDownstreamMaxPage: 5,
          SiteInterfaceCacheTime: 7200,
          DoubanProxyType: 'direct',
          DoubanProxy: '',
          DoubanImageProxyType: 'server',
          DoubanImageProxy: '',
          DisableYellowFilter: false,
          TVBoxEnabled: true,
          TVBoxPassword: password,
        }),
      }) as unknown as NextRequest
    );
  }

  it('rejects weak TVBox passwords without changing persisted settings', async () => {
    const response = await saveTVBox('weak-secret');

    expect(response.status).toBe(400);
    expect(mockSetAdminConfig).not.toHaveBeenCalled();
  });

  it('preserves enabling TVBox with a strong custom password', async () => {
    const password = 'tvbox-secret-long-enough';
    const response = await saveTVBox(password);

    expect(response.status).toBe(200);
    expect(mockSetAdminConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        SiteConfig: expect.objectContaining({
          TVBoxEnabled: true,
          TVBoxPassword: password,
        }),
      })
    );
  });
});

export {};
