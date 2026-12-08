import { getDetailFromApi } from './downstream';

jest.mock('@/lib/url-safety', () => ({
  safeFetch: (url: string, options?: RequestInit) => global.fetch(url, options),
}));

jest.mock('@/lib/config', () => ({
  API_CONFIG: { detail: { path: '?id=', headers: {} } },
}));

const source = { key: 'test', name: 'Test', api: 'https://source.example/' };

function streamResponse(body: string | ReadableStream<Uint8Array>): Response {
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
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: stream,
  } as unknown as Response;
}

describe('detail request cancellation', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it.each([false, true])(
    'forwards cancellation for special source=%s',
    async (special) => {
      const controller = new AbortController();
      global.fetch = jest.fn(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('aborted', 'AbortError')),
              { once: true }
            );
          })
      );
      const pending = getDetailFromApi(
        special ? { ...source, detail: 'https://detail.example' } : source,
        '1',
        { signal: controller.signal }
      );
      controller.abort();
      await expect(pending).rejects.toThrow('請求超時');
    }
  );

  it('applies the optional timeout without changing default callers', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true }
          );
        })
    );
    const pending = getDetailFromApi(source, '1', { timeout: 7000 });
    jest.advanceTimersByTime(7000);
    await expect(pending).rejects.toThrow('請求超時');
  });

  it('keeps the request deadline active while reading the detail body', async () => {
    jest.useFakeTimers();
    const cancel = jest.fn();
    global.fetch = jest
      .fn()
      .mockResolvedValue(streamResponse(new ReadableStream({ cancel })));

    const pending = getDetailFromApi(source, '1', { timeout: 7000 });
    await Promise.resolve();
    jest.advanceTimersByTime(7000);

    await expect(pending).rejects.toThrow('請求超時');
    expect(cancel).toHaveBeenCalled();
  });

  it.each([false, true])(
    'preserves bounded detail parsing for special source=%s',
    async (special) => {
      const body = special
        ? '<h1>Example</h1><a href="https://cdn.example/1.m3u8">play</a>'
        : JSON.stringify({
            list: [
              {
                vod_id: 'upstream-id',
                vod_name: 'Example',
                vod_pic: '',
                vod_play_url: 'EP1$https://cdn.example/1.m3u8',
              },
            ],
          });
      global.fetch = jest.fn().mockResolvedValue(streamResponse(body));

      const result = await getDetailFromApi(
        special ? { ...source, detail: 'https://detail.example' } : source,
        '1'
      );

      expect(result.id).toBe('1');
      expect(result.title).toBe('Example');
      expect(result.episodes).toEqual(['https://cdn.example/1.m3u8']);
    }
  );
});
