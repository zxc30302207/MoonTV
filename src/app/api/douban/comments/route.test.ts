/* eslint-disable @typescript-eslint/no-var-requires */

const mockFetchDoubanHtml = jest.fn();
const mockParseDoubanCommentsHtml = jest.fn();
const mockRateLimit = jest.fn();
jest.mock('@/lib/config', () => ({ getCacheTime: () => 300 }));
jest.mock('@/lib/douban', () => ({
  fetchDoubanHtml: mockFetchDoubanHtml,
  isDoubanVerificationHtml: () => false,
}));
jest.mock('@/lib/douban-comments', () => ({
  parseDoubanCommentsHtml: mockParseDoubanCommentsHtml,
}));
jest.mock('@/lib/rate-limit', () => ({
  getClientIp: () => '203.0.113.10',
  getRateLimitHeaders: () => ({ 'Retry-After': '30' }),
  rateLimit: mockRateLimit,
}));

describe('/api/douban/comments', () => {
  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Headers, Request, Response } = require('undici');
    Object.assign(globalThis, { Headers, Request, Response });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    mockRateLimit.mockResolvedValue({
      allowed: true,
      limit: 60,
      remaining: 59,
      resetAt: Date.now() + 60_000,
    });
  });

  it('returns 400 when id is missing', async () => {
    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/douban/comments?start=0&limit=20')
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Missing douban ID',
    });
  });

  it.each([
    [{ allowed: false, unavailable: false }, 429],
    [{ allowed: false, unavailable: true }, 503],
  ])('rejects unavailable quota before upstream work', async (result, status) => {
    mockRateLimit.mockResolvedValueOnce({
      limit: 60,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      ...result,
    });
    const { GET } = await import('./route');
    const response = await GET(
      new Request('http://localhost/api/douban/comments?id=1295644')
    );

    expect(response.status).toBe(status);
    expect(response.headers.get('Retry-After')).toBe('30');
    expect(mockFetchDoubanHtml).not.toHaveBeenCalled();
  });

  it('preserves valid comment fetches and cache headers within quota', async () => {
    const result = { comments: [], nextStart: null };
    mockFetchDoubanHtml.mockResolvedValue('<html>comments</html>');
    mockParseDoubanCommentsHtml.mockReturnValue(result);
    const { GET } = await import('./route');
    const request = new Request(
      'http://localhost/api/douban/comments?id=1295644&start=0&limit=20'
    );
    const response = await GET(request);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(mockRateLimit).toHaveBeenCalledWith('203.0.113.10', {
      limit: 60,
      windowMs: 60_000,
      prefix: 'douban-comments',
    });
    expect(mockFetchDoubanHtml).toHaveBeenCalledWith(
      'https://movie.douban.com/subject/1295644/comments?start=0&limit=20&status=P&sort=new_score',
      request.signal
    );
    expect(response.headers.get('Cache-Control')).toContain('max-age=300');
  });
});

export {};
