import {
  searchFromApiStream,
  SearchPageBudgetExceededError,
} from './downstream';
import type { SearchResult } from './types';

jest.mock('@/lib/url-safety', () => ({
  safeFetch: (url: string, options?: RequestInit) => global.fetch(url, options),
}));

let mockSearchMaxPages = 3;

jest.mock('@/lib/config', () => ({
  API_CONFIG: {
    search: { path: '?q=', pagePath: '?q={query}&pg={page}', headers: {} },
  },
  getConfig: async () => ({
    SiteConfig: { SearchDownstreamMaxPage: mockSearchMaxPages },
  }),
}));

const source = { key: 'test', name: 'Test', api: 'https://source.example/' };
const item = (id: string) => ({
  vod_id: id,
  vod_name: `Title (${id})`,
  vod_pic: '',
  vod_play_url: 'EP1$https://cdn.example/a.m3u8',
});

function streamResponse(
  body: string | ReadableStream<Uint8Array>,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  const stream =
    typeof body === 'string'
      ? new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body));
            controller.close();
          },
        })
      : body;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    body: stream,
  } as Response;
}

function jsonResponse(value: unknown, status = 200): Response {
  return streamResponse(JSON.stringify(value), status);
}

describe('upstream search integration', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    mockSearchMaxPages = 3;
  });

  it('keeps successful pages when another page rejects and deduplicates results', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes('pg=2')) throw new Error('network failed');
      const list = url.includes('pg=3') ? [item('1'), item('3')] : [item('1')];
      return jsonResponse({ list, pagecount: 3 });
    });
    global.fetch = fetchMock as typeof fetch;
    const results = [];
    for await (const page of searchFromApiStream(source, 'Title (2026)'))
      results.push(...page);
    expect(results.map((result) => result.id)).toEqual(['1', '3']);
    expect(fetchMock.mock.calls.every(([url]) => url.includes('q=Title'))).toBe(
      true
    );
    expect(
      results.every(
        (result) => result.episodes[0] === 'https://cdn.example/a.m3u8'
      )
    ).toBe(true);
  });

  it('does not request anything after pre-cancellation', async () => {
    global.fetch = jest.fn();
    const controller = new AbortController();
    controller.abort();
    const results = [];
    for await (const page of searchFromApiStream(
      source,
      'Title',
      true,
      undefined,
      controller.signal
    ))
      results.push(...page);
    expect(results).toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('drops malformed items while preserving valid signed playback URLs', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({
        list: [
          null,
          {},
          { vod_id: 1 },
          { vod_id: 2, vod_name: '  ' },
          {
            vod_id: 3,
            vod_name: '三體',
            vod_year: 2024,
            vod_play_url:
              '第一集$https://cdn.example/show.m3u8?token=signed#fragment',
          },
        ],
      })
    );
    const results = [];
    for await (const page of searchFromApiStream(source, '三體'))
      results.push(...page);
    expect(results).toHaveLength(1);
    expect(results[0]).toEqual(
      expect.objectContaining({
        id: '3',
        title: '三體',
        year: '2024',
        poster: '',
        episodes: ['https://cdn.example/show.m3u8?token=signed#fragment'],
      })
    );
  });

  it('reports HTTP failures instead of silently treating them as empty results', async () => {
    global.fetch = jest.fn().mockResolvedValue(streamResponse('', 503));
    const search = searchFromApiStream(source, 'Title');
    await expect(search.next()).rejects.toThrow('HTTP 503');
  });

  it('keeps sequential results when a later page has malformed JSON', async () => {
    global.fetch = jest.fn(async (url: string) =>
      url.includes('pg=2')
        ? streamResponse('{')
        : jsonResponse({
            list: [item(url.includes('pg=3') ? '3' : '1')],
            pagecount: 3,
          })
    ) as unknown as typeof fetch;
    const results = [];
    for await (const page of searchFromApiStream(source, 'Title', false))
      results.push(...page);
    expect(results.map((result) => result.id)).toEqual(['1', '3']);
  });

  it('stops before a fetch that exceeds the shared page budget', async () => {
    global.fetch = jest.fn(async (url: string) =>
      jsonResponse({
        list: [item(url.includes('pg=2') ? '2' : '1')],
        pagecount: 3,
      })
    ) as unknown as typeof fetch;
    let remainingPages = 2;
    const results: SearchResult[] = [];
    const search = searchFromApiStream(
      source,
      'Title',
      false,
      undefined,
      undefined,
      () => remainingPages-- > 0
    );

    await expect(
      (async () => {
        for await (const page of search) results.push(...page);
      })()
    ).rejects.toBeInstanceOf(SearchPageBudgetExceededError);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(results.map((result) => result.id)).toEqual(['1', '2']);
  });

  it('rejects an oversized provider body and cancels it before buffering', async () => {
    const cancel = jest.fn();
    const body = new ReadableStream({ cancel });
    global.fetch = jest.fn().mockResolvedValue(
      streamResponse(body, 200, {
        'content-length': String(2 * 1024 * 1024 + 1),
      })
    );

    const search = searchFromApiStream(source, 'Title');
    await expect(search.next()).rejects.toThrow('回應內容過大');
    expect(cancel).toHaveBeenCalled();
  });

  it('caps configured pagination while preserving bounded page results', async () => {
    mockSearchMaxPages = Number.MAX_SAFE_INTEGER;
    global.fetch = jest.fn(async (url: string) => {
      const page = new URL(url).searchParams.get('pg') || '1';
      return jsonResponse({ list: [item(page)], pagecount: 999 });
    }) as unknown as typeof fetch;

    const results = [];
    for await (const page of searchFromApiStream(source, 'Title')) {
      results.push(...page);
    }

    expect(global.fetch).toHaveBeenCalledTimes(10);
    expect(results).toHaveLength(10);
  });
});
