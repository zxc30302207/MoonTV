import * as cheerio from 'cheerio';

import { readBoundedText } from './bounded-response';
import { solveDoubanProofOfWork } from './douban-proof-of-work';

type DoubanCookieCache = {
  cookie: string;
  expiresAt: number;
};

let doubanCookieCache: DoubanCookieCache | null = null;
let doubanCookieAcquisition: Promise<string> | null = null;

const DOUBAN_REQUEST_TIMEOUT_MS = 10000;
const MAX_DOUBAN_HTML_BYTES = 2 * 1024 * 1024;
const MAX_VERIFICATION_HTML_BYTES = 256 * 1024;

type DoubanDeadline = {
  signal: AbortSignal;
  remainingMs: () => number;
  dispose: () => void;
};

/**
 * 通用的豆瓣數據獲取函數
 * @param url 請求的URL
 * @returns Promise<T> 返回指定類型的數據
 */
export async function fetchDoubanData<T>(url: string): Promise<T> {
  // 添加超時控制
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000); // 10秒超時

  // 設置請求選項，包括信號和頭部
  const fetchOptions = {
    signal: controller.signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      Referer: 'https://movie.douban.com/',
      Accept: 'application/json, text/plain, */*',
      Origin: 'https://movie.douban.com',
    },
  };

  try {
    const response = await fetch(url, fetchOptions);
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

export async function fetchDoubanHtml(
  url: string,
  requestSignal?: AbortSignal
): Promise<string> {
  const deadline = createDoubanDeadline(requestSignal);
  const headers = {
    ...doubanHtmlHeaders(),
    Origin: 'https://movie.douban.com',
  };
  const fetchOptions: RequestInit = {
    signal: deadline.signal,
    redirect: 'manual',
    headers,
  };

  try {
    let response = await fetch(url, fetchOptions);

    if (isDoubanVerificationRedirect(response)) {
      const location = response.headers.get('location');
      void response.body?.cancel().catch(() => undefined);
      const cookie = await getDoubanVerificationCookie(
        url,
        location,
        deadline.signal,
        deadline.remainingMs()
      );
      deadline.remainingMs();
      response = await fetch(url, {
        ...fetchOptions,
        headers: {
          ...headers,
          Cookie: cookie,
        },
      });
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const html = await readBoundedText(
      response,
      MAX_DOUBAN_HTML_BYTES,
      deadline.remainingMs()
    );
    if (isDoubanVerificationHtml(html)) {
      throw new Error('Douban verification page returned');
    }

    return html;
  } finally {
    deadline.dispose();
  }
}

export function isDoubanVerificationHtml(html: string): boolean {
  return (
    html.includes('sec.douban.com') ||
    (html.includes('id="tok"') &&
      html.includes('id="cha"') &&
      html.includes('id="red"'))
  );
}

function isDoubanVerificationRedirect(response: Response): boolean {
  if (response.status !== 302 && response.status !== 301) return false;
  return (response.headers.get('location') || '').includes('sec.douban.com');
}

async function getDoubanVerificationCookie(
  originalUrl: string,
  redirectLocation: string | null,
  requestSignal: AbortSignal,
  remainingMs: number
): Promise<string> {
  const cachedCookie = getCachedDoubanCookie();
  if (cachedCookie) {
    return cachedCookie;
  }

  if (!doubanCookieAcquisition) {
    doubanCookieAcquisition = acquireDoubanVerificationCookie(
      originalUrl,
      redirectLocation,
      remainingMs
    ).finally(() => {
      doubanCookieAcquisition = null;
    });
  }

  return waitForSignal(doubanCookieAcquisition, requestSignal);
}

async function acquireDoubanVerificationCookie(
  originalUrl: string,
  redirectLocation: string | null,
  timeoutMs: number
): Promise<string> {
  const deadline = createDoubanDeadline(undefined, timeoutMs);

  try {
    const location =
      redirectLocation ||
      (await resolveVerificationLocation(originalUrl, deadline.signal));

    if (!location) {
      throw new Error('Douban verification location missing');
    }

    const verificationUrl = new URL(location, originalUrl);
    if (
      verificationUrl.protocol !== 'https:' ||
      verificationUrl.hostname !== 'sec.douban.com'
    ) {
      throw new Error('Invalid douban verification location');
    }
    const verificationResponse = await fetch(verificationUrl, {
      headers: doubanHtmlHeaders(),
      signal: deadline.signal,
    });

    if (!verificationResponse.ok) {
      void verificationResponse.body?.cancel().catch(() => undefined);
      throw new Error(
        `Failed to fetch douban verification page: ${verificationResponse.status}`
      );
    }

    const verificationHtml = await readBoundedText(
      verificationResponse,
      MAX_VERIFICATION_HTML_BYTES,
      deadline.remainingMs()
    );
    const challenge = parseDoubanVerificationChallenge(verificationHtml);
    if (!challenge) {
      throw new Error('Failed to parse douban verification challenge');
    }

    const solution = await solveDoubanProofOfWork(challenge.cha, {
      signal: deadline.signal,
      timeoutMs: deadline.remainingMs(),
    });
    const formBody = new URLSearchParams({
      tok: challenge.tok,
      cha: challenge.cha,
      sol: solution.toString(),
      red: challenge.red,
    });

    const submitResponse = await fetch('https://sec.douban.com/c', {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...doubanHtmlHeaders(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
      signal: deadline.signal,
    });

    const cookie = extractDoubanCookie(
      submitResponse.headers.get('set-cookie')
    );
    void submitResponse.body?.cancel().catch(() => undefined);
    if (!cookie) {
      throw new Error('No douban verification cookie received');
    }

    doubanCookieCache = {
      cookie,
      expiresAt: Date.now() + 300000,
    };

    return cookie;
  } finally {
    deadline.dispose();
  }
}

async function resolveVerificationLocation(
  url: string,
  signal: AbortSignal
): Promise<string | null> {
  const response = await fetch(url, {
    redirect: 'manual',
    headers: doubanHtmlHeaders(),
    signal,
  });

  const location = response.headers.get('location');
  void response.body?.cancel().catch(() => undefined);
  return location;
}

function parseDoubanVerificationChallenge(html: string): {
  tok: string;
  cha: string;
  red: string;
} | null {
  const $ = cheerio.load(html);
  const tok = String($('#tok').val() || '');
  const cha = String($('#cha').val() || '');
  const red = String($('#red').val() || '');

  if (!tok || !cha || !red) return null;

  return { tok, cha, red };
}

function extractDoubanCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';

  const dbsawcv1 = setCookieHeader.match(/dbsawcv1=([^;]+)/);
  if (dbsawcv1) {
    return `dbsawcv1=${dbsawcv1[1]}`;
  }

  return setCookieHeader.split(';')[0] || '';
}

function isDoubanCookieCacheValid(): boolean {
  return (
    !!doubanCookieCache && Date.now() < doubanCookieCache.expiresAt - 20000
  );
}

function getCachedDoubanCookie(): string | null {
  return isDoubanCookieCacheValid() && doubanCookieCache
    ? doubanCookieCache.cookie
    : null;
}

function createDoubanDeadline(
  parentSignal?: AbortSignal,
  timeoutMs = DOUBAN_REQUEST_TIMEOUT_MS
): DoubanDeadline {
  const controller = new AbortController();
  const expiresAt = Date.now() + timeoutMs;
  const abortFromParent = () =>
    controller.abort(
      parentSignal?.reason instanceof Error
        ? parentSignal.reason
        : new DOMException('Douban request aborted', 'AbortError')
    );
  const timeoutId = setTimeout(
    () =>
      controller.abort(
        new DOMException('Douban request deadline exceeded', 'TimeoutError')
      ),
    timeoutMs
  );

  if (parentSignal?.aborted) {
    abortFromParent();
  } else {
    parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  }

  return {
    signal: controller.signal,
    remainingMs: () => {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0 && !controller.signal.aborted) {
        controller.abort(
          new DOMException('Douban request deadline exceeded', 'TimeoutError')
        );
      }
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new DOMException('Douban request aborted', 'AbortError');
      }
      return remaining;
    },
    dispose: () => {
      clearTimeout(timeoutId);
      parentSignal?.removeEventListener('abort', abortFromParent);
    },
  };
}

function waitForSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('Douban request aborted', 'AbortError')
    );
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('Douban request aborted', 'AbortError')
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

function doubanHtmlHeaders() {
  return {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    Referer: 'https://movie.douban.com/',
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
}
