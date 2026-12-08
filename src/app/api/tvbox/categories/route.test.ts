/* eslint-disable @typescript-eslint/no-var-requires */
const mockConfig = jest.fn();
const mockRateLimit = jest.fn(() => ({ allowed: true }));
const TVBOX_PASSWORD = 'tvbox-secret-long-enough';
jest.mock('@/lib/config', () => ({ getConfig: mockConfig }));
jest.mock('@/lib/rate-limit', () => ({
  rateLimitTrustedClient: mockRateLimit,
  getRateLimitHeaders: () => ({}),
}));
const mockGetDoubanRecommendations = jest.fn();
jest.mock('@/lib/douban-recommendations', () => ({
  getDoubanRecommendations: mockGetDoubanRecommendations,
}));

describe('TVBox categories upstream compatibility', () => {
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
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'localstorage';
    process.env.PASSWORD = 'primary-site-password';
    process.env.TVBOX_ENABLED = 'true';
    process.env.TVBOX_PASSWORD = TVBOX_PASSWORD;
    delete process.env.TVBOX_ALLOW_QUERY_PASSWORD;
    mockConfig.mockResolvedValue({ SiteConfig: {}, CustomCategories: [] });
    global.fetch = jest.fn();
  });
  afterAll(() => {
    process.env = originalEnv;
  });
  it('does not grant access using the primary site password', async () => {
    const { GET } = await import('./route');
    const response = await GET(
      new Request('https://site.example/api/tvbox/categories', {
        headers: { 'x-tvbox-password': 'primary-site-password' },
      })
    );
    expect(response.status).toBe(401);
  });
  it('requires explicit query-password opt-in', async () => {
    const { GET } = await import('./route');
    const response = await GET(
      new Request(
        `https://site.example/api/tvbox/categories?pwd=${TVBOX_PASSWORD}`
      )
    );
    expect(response.status).toBe(401);
  });
  it('preserves explicitly enabled query-password clients', async () => {
    process.env.TVBOX_ALLOW_QUERY_PASSWORD = 'true';
    const { GET } = await import('./route');
    const response = await GET(
      new Request(
        `https://site.example/api/tvbox/categories?pwd=${TVBOX_PASSWORD}`
      )
    );
    expect(response.status).toBe(200);
  });
  it('defaults the local TVBox interface to disabled', async () => {
    delete process.env.TVBOX_ENABLED;
    const { GET } = await import('./route');
    const response = await GET(
      new Request('https://site.example/api/tvbox/categories', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      })
    );
    expect(response.status).toBe(403);
  });
  it('shares the login budget and fails closed before configuration lookup', async () => {
    mockRateLimit.mockReturnValueOnce({
      allowed: false,
      unavailable: true,
    } as never);
    const { GET } = await import('./route');
    const response = await GET(
      new Request('https://site.example/api/tvbox/categories')
    );
    expect(response.status).toBe(503);
    expect(mockRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.anything() }),
      { limit: 10, windowMs: 60_000, prefix: 'login' }
    );
    expect(mockConfig).not.toHaveBeenCalled();
  });
  it('maps shared recommendation results without a network self-call', async () => {
    mockGetDoubanRecommendations.mockResolvedValue({
      list: [null, 3, { id: 1, title: '影片' }],
    });
    const { GET } = await import('./route');
    const response = await GET(
      new Request('https://site.example/api/tvbox/categories?t=1', {
        headers: { 'x-tvbox-password': TVBOX_PASSWORD },
      })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await response.json()).list).toEqual([
      {
        vod_id: '1',
        vod_name: '影片',
        vod_pic: '',
        vod_year: '',
        vod_remarks: '',
      },
    ]);
    expect(mockGetDoubanRecommendations).toHaveBeenCalledWith({
      kind: 'movie',
      pageLimit: 20,
      pageStart: 0,
      category: '',
      label: '',
      year: '',
      sort: '',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
