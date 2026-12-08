/* eslint-disable @typescript-eslint/no-var-requires */

import type { NextRequest } from 'next/server';

const mockGetVerifiedAuthInfo = jest.fn();

jest.mock('@/lib/auth-server', () => ({
  getVerifiedAuthInfo: mockGetVerifiedAuthInfo,
}));

describe('/api/auth/me download identity', () => {
  const originalStorageType = process.env.NEXT_PUBLIC_STORAGE_TYPE;
  const originalPassword = process.env.PASSWORD;

  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    Object.assign(globalThis, { Headers, Request, Response });
  });

  afterEach(() => {
    jest.clearAllMocks();
    if (originalStorageType === undefined)
      delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
    else process.env.NEXT_PUBLIC_STORAGE_TYPE = originalStorageType;
    if (originalPassword === undefined) delete process.env.PASSWORD;
    else process.env.PASSWORD = originalPassword;
  });

  it('returns the stable local-mode principal for a valid local session', async () => {
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
    process.env.PASSWORD = 'configured';
    mockGetVerifiedAuthInfo.mockResolvedValue({
      role: 'user',
      mode: 'localstorage',
    });
    const { GET } = await import('./route');
    const { NextRequest } = await import('next/server');

    const response = await GET(
      new NextRequest('https://site.example/api/auth/me')
    );

    await expect(response.json()).resolves.toEqual({
      user: { role: 'user', mode: 'localstorage' },
    });
  });

  it('preserves passwordless local-mode downloads without inventing a user', async () => {
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
    delete process.env.PASSWORD;
    mockGetVerifiedAuthInfo.mockResolvedValue(null);
    const { GET } = await import('./route');

    const response = await GET(
      new Request(
        'https://site.example/api/auth/me'
      ) as unknown as NextRequest
    );

    await expect(response.json()).resolves.toEqual({
      user: { mode: 'localstorage' },
    });
  });
});

export {};
