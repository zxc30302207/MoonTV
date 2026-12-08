/* eslint-disable @typescript-eslint/no-var-requires */

import type { NextRequest } from 'next/server';

const mockCanAccessAdultContent = jest.fn();
const mockGetAvailableApiSites = jest.fn();
const mockGetConfig = jest.fn();
const mockGetVerifiedAuthInfo = jest.fn();
const mockRateLimit = jest.fn();
const mockSearchFromApiStream = jest.fn();

jest.mock('@/lib/auth-server', () => ({
  getVerifiedAuthInfo: mockGetVerifiedAuthInfo,
}));
jest.mock('@/lib/config', () => ({
  canAccessAdultContent: mockCanAccessAdultContent,
  getAvailableApiSites: mockGetAvailableApiSites,
  getConfig: mockGetConfig,
}));
jest.mock('@/lib/downstream', () => {
  class SearchPageBudgetExceededError extends Error {}
  return {
    SearchPageBudgetExceededError,
    searchFromApiStream: mockSearchFromApiStream,
  };
});
jest.mock('@/lib/rate-limit', () => ({
  getRateLimitHeaders: jest.fn(() => ({ 'Cache-Control': 'private, no-store' })),
  rateLimit: mockRateLimit,
}));
jest.mock('@/lib/yellow', () => ({
  isYellowSearchResult: jest.fn(() => false),
}));
jest.mock('@/lib/zh', () => ({
  toSimplified: jest.fn((value) => value),
}));

describe('/api/search/ws resource budgets', () => {
  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    const { ReadableStream } = require('stream/web');
    Object.assign(globalThis, { Headers, ReadableStream, Request, Response });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetVerifiedAuthInfo.mockResolvedValue({ username: 'alice' });
    mockGetConfig.mockResolvedValue({});
    mockCanAccessAdultContent.mockReturnValue(true);
    mockGetAvailableApiSites.mockResolvedValue([
      { key: 'one', name: 'One', api: 'https://one.example/' },
    ]);
    mockRateLimit.mockResolvedValue({
      allowed: true,
      limit: 30,
      remaining: 29,
      resetAt: Date.now() + 60_000,
    });
    mockSearchFromApiStream.mockImplementation(async function* () {
      yield [{ id: '1', title: 'Result', source: 'one' }];
    });
  });

  it('rejects over-limit users before loading providers', async () => {
    mockRateLimit.mockResolvedValue({
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    });
    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/search/ws?q=test') as NextRequest
    );
    expect(response.status).toBe(429);
    expect(mockGetAvailableApiSites).not.toHaveBeenCalled();
    expect(mockSearchFromApiStream).not.toHaveBeenCalled();
  });

  it('uses sequential pages, a deadline signal, and one shared page budget', async () => {
    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/search/ws?q=test') as NextRequest
    );
    const body = await response.text();
    expect(body).toContain('"type":"source_result"');
    expect(body).toContain('"type":"complete"');

    const call = mockSearchFromApiStream.mock.calls[0];
    expect(call.slice(0, 4)).toEqual([
      expect.objectContaining({ key: 'one' }),
      'test',
      false,
      20_000,
    ]);
    expect(call[4]).toBeInstanceOf(AbortSignal);
    expect(
      Array.from({ length: 101 }, () => call[5]()).filter(Boolean)
    ).toHaveLength(100);
  });

  it('aborts active provider work when the response reader disconnects', async () => {
    let providerSignal: AbortSignal | undefined;
    mockSearchFromApiStream.mockImplementation(async function* (
      _site,
      _query,
      _parallel,
      _timeout,
      signal
    ) {
      providerSignal = signal;
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      yield* [];
    });

    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/search/ws?q=test') as NextRequest
    );
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(providerSignal?.aborted).toBe(true);
  });

  it('bounds an iterator step even when the provider ignores abort', async () => {
    jest.useFakeTimers();
    mockSearchFromApiStream.mockImplementation(async function* () {
      yield await new Promise<never>(() => undefined);
    });

    try {
      const { GET } = await import('./route');
      const response = await GET(
        new Request('http://localhost/api/search/ws?q=test') as NextRequest
      );
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader?.read())?.value)).toContain(
        '"type":"start"'
      );

      jest.advanceTimersByTime(20_000);
      expect(decoder.decode((await reader?.read())?.value)).toContain(
        'One timeout'
      );
      expect(decoder.decode((await reader?.read())?.value)).toContain(
        '"type":"complete"'
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

export {};
