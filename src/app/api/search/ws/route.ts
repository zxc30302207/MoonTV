import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthInfo } from '@/lib/auth-server';
import { mapWithConcurrency } from '@/lib/concurrency';
import {
  ApiSite,
  canAccessAdultContent,
  getAvailableApiSites,
  getConfig,
} from '@/lib/config';
import {
  searchFromApiStream,
  SearchPageBudgetExceededError,
} from '@/lib/downstream';
import { getRateLimitHeaders, rateLimit } from '@/lib/rate-limit';
import { SearchResult } from '@/lib/types';
import { isYellowSearchResult } from '@/lib/yellow';
import { toSimplified } from '@/lib/zh';

export const runtime = 'nodejs';

const SEARCH_REQUESTS_PER_MINUTE = 30;
const SEARCH_SOURCE_CONCURRENCY = 6;
const SEARCH_SOURCE_TIMEOUT_MS = 20_000;
const SEARCH_REQUEST_TIMEOUT_MS = 60_000;
const SEARCH_PAGE_BUDGET = 100;
const MAX_ACTIVE_SEARCH_STREAMS = 12;
const MAX_ACTIVE_SEARCH_STREAMS_PER_USER = 2;

let activeSearchStreams = 0;
const activeSearchStreamsByUser = new Map<string, number>();

function acquireSearchStream(username: string): (() => void) | null {
  const activeForUser = activeSearchStreamsByUser.get(username) ?? 0;
  if (
    activeSearchStreams >= MAX_ACTIVE_SEARCH_STREAMS ||
    activeForUser >= MAX_ACTIVE_SEARCH_STREAMS_PER_USER
  ) {
    return null;
  }

  activeSearchStreams += 1;
  activeSearchStreamsByUser.set(username, activeForUser + 1);
  let released = false;

  return () => {
    if (released) return;
    released = true;
    activeSearchStreams -= 1;
    const remainingForUser =
      (activeSearchStreamsByUser.get(username) ?? 1) - 1;
    if (remainingForUser > 0) {
      activeSearchStreamsByUser.set(username, remainingForUser);
    } else {
      activeSearchStreamsByUser.delete(username);
    }
  };
}

function busyResponse() {
  return NextResponse.json(
    { error: '搜索請求過多，請稍後再試' },
    {
      status: 429,
      headers: {
        'Cache-Control': 'private, no-store',
        'Retry-After': '1',
      },
    }
  );
}

function nextSearchBatch(
  generator: AsyncGenerator<SearchResult[], void, unknown>,
  signal: AbortSignal,
  sourceName: string
): Promise<IteratorResult<SearchResult[], void>> {
  if (signal.aborted) {
    return Promise.reject(new Error(`${sourceName} timeout`));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new Error(`${sourceName} timeout`));
    };
    signal.addEventListener('abort', onAbort, { once: true });

    void generator.next().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export async function GET(request: NextRequest) {
  const authInfo = await getVerifiedAuthInfo(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const queryForSearch = toSimplified(query || '');

  if (!query) {
    return new Response(JSON.stringify({ error: '搜索關鍵詞不能為空' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json',
      },
    });
  }

  const rateLimitResult = await rateLimit(authInfo.username, {
    limit: SEARCH_REQUESTS_PER_MINUTE,
    windowMs: 60_000,
    prefix: 'search-ws',
  });
  if (!rateLimitResult.allowed) {
    return NextResponse.json(
      {
        error: rateLimitResult.unavailable
          ? '服務暫時無法使用，請稍後再試'
          : '請求過於頻繁，請稍後再試',
      },
      {
        status: rateLimitResult.unavailable ? 503 : 429,
        headers: getRateLimitHeaders(rateLimitResult),
      }
    );
  }

  const releaseSearchStream = acquireSearchStream(authInfo.username);
  if (!releaseSearchStream) return busyResponse();

  let shouldFilterYellow: boolean;
  let apiSites: ApiSite[];
  try {
    const config = await getConfig();
    shouldFilterYellow = !canAccessAdultContent(config, authInfo.username);
    apiSites = await getAvailableApiSites(authInfo.username);
  } catch (error) {
    releaseSearchStream();
    throw error;
  }

  let streamClosed = false;
  let remainingPages = SEARCH_PAGE_BUDGET;
  const searchController = new AbortController();
  const stopSearch = () => {
    streamClosed = true;
    if (!searchController.signal.aborted) searchController.abort();
  };
  const consumePage = () => {
    if (searchController.signal.aborted || remainingPages <= 0) return false;
    remainingPages -= 1;
    return true;
  };

  if (request.signal.aborted) stopSearch();
  request.signal.addEventListener('abort', stopSearch, { once: true });
  const requestTimeout = setTimeout(stopSearch, SEARCH_REQUEST_TIMEOUT_MS);

  let stream: ReadableStream<Uint8Array>;
  try {
    stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder();

        const safeEnqueue = (data: Uint8Array) => {
          if (streamClosed || searchController.signal.aborted) return false;
          try {
            controller.enqueue(data);
            return true;
          } catch {
            stopSearch();
            return false;
          }
        };

        let completedSources = 0;
        const allResults: SearchResult[] = [];

        const searchSite = async (site: ApiSite) => {
          if (searchController.signal.aborted) return;

          const sourceController = new AbortController();
          const abortSource = () => sourceController.abort();
          searchController.signal.addEventListener('abort', abortSource, {
            once: true,
          });
          const sourceTimeout = setTimeout(
            abortSource,
            SEARCH_SOURCE_TIMEOUT_MS
          );

          try {
            const sourceResults: SearchResult[] = [];
            const resultsGenerator = searchFromApiStream(
              site,
              queryForSearch,
              false,
              SEARCH_SOURCE_TIMEOUT_MS,
              sourceController.signal,
              consumePage
            );
            try {
              for (;;) {
                const next = await nextSearchBatch(
                  resultsGenerator,
                  sourceController.signal,
                  site.name
                );
                if (next.done) break;
                sourceResults.push(...next.value);
              }
            } finally {
              if (sourceController.signal.aborted) {
                void resultsGenerator.return(undefined).catch(() => undefined);
              }
            }

            if (searchController.signal.aborted) return;

            let filteredResults = sourceResults;
            if (shouldFilterYellow) {
              filteredResults = sourceResults.filter(
                (result) => !isYellowSearchResult(result)
              );
            }

            completedSources++;
            const sourceEvent = `data: ${JSON.stringify({
              type: 'source_result',
              source: site.key,
              sourceName: site.name,
              results: filteredResults,
              timestamp: Date.now(),
            })}\n\n`;
            if (!safeEnqueue(encoder.encode(sourceEvent))) {
              return;
            }

            if (filteredResults.length > 0) {
              allResults.push(...filteredResults);
            }
          } catch (error) {
            if (searchController.signal.aborted) return;
            completedSources++;
            const errorEvent = `data: ${JSON.stringify({
              type: 'source_error',
              source: site.key,
              sourceName: site.name,
              error: error instanceof Error ? error.message : '搜索失敗',
              timestamp: Date.now(),
            })}\n\n`;
            if (!safeEnqueue(encoder.encode(errorEvent))) {
              return;
            }

            if (error instanceof SearchPageBudgetExceededError) {
              stopSearch();
            }
          } finally {
            clearTimeout(sourceTimeout);
            searchController.signal.removeEventListener('abort', abortSource);
            abortSource();
          }
        };

        try {
          const startEvent = `data: ${JSON.stringify({
            type: 'start',
            query,
            totalSources: apiSites.length,
            timestamp: Date.now(),
          })}\n\n`;
          if (!safeEnqueue(encoder.encode(startEvent))) return;

          await mapWithConcurrency(
            apiSites,
            SEARCH_SOURCE_CONCURRENCY,
            searchSite,
            searchController.signal
          );

          if (!searchController.signal.aborted) {
            const completeEvent = `data: ${JSON.stringify({
              type: 'complete',
              totalResults: allResults.length,
              completedSources,
              timestamp: Date.now(),
            })}\n\n`;
            safeEnqueue(encoder.encode(completeEvent));
          }
        } finally {
          clearTimeout(requestTimeout);
          request.signal.removeEventListener('abort', stopSearch);
          releaseSearchStream();
          try {
            controller.close();
          } catch {
            // The reader may already have disconnected.
          }
        }
      },

      cancel() {
        stopSearch();
      },
    });
  } catch (error) {
    clearTimeout(requestTimeout);
    request.signal.removeEventListener('abort', stopSearch);
    releaseSearchStream();
    throw error;
  }

  // 返回流式響應
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });
}
