import {
  clearDownloadStorageCaches,
  clearDownloadStorageMetadata,
} from './download-storage';

export type AuthInfo = {
  username?: string;
  role?: 'owner' | 'admin' | 'user';
  mode?: 'localstorage';
};

const USER_CACHE_PREFIX = 'moontv_cache_';

const AUTH_CACHE_KEY = 'moontv_auth_cache';
let cachedAuthInfo: AuthInfo | null = null;
let inflight: Promise<AuthInfo | null> | null = null;
let authGeneration = 0;

function authPrincipal(authInfo: AuthInfo | null): string | null {
  if (authInfo?.username) return `user:${authInfo.username}`;
  if (authInfo?.mode === 'localstorage') return 'mode:localstorage';
  return null;
}

function readCachedAuthInfo(): AuthInfo | null {
  if (typeof window === 'undefined') return null;
  if (cachedAuthInfo) return cachedAuthInfo;
  try {
    const raw = sessionStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return null;
    cachedAuthInfo = JSON.parse(raw) as AuthInfo;
    return cachedAuthInfo;
  } catch {
    return null;
  }
}

function writeCachedAuthInfo(authInfo: AuthInfo | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (authInfo) {
      sessionStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(authInfo));
    } else {
      sessionStorage.removeItem(AUTH_CACHE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getCachedAuthInfo(): AuthInfo | null {
  return readCachedAuthInfo();
}

export async function refreshAuthInfo(): Promise<AuthInfo | null> {
  if (typeof window === 'undefined') return null;
  if (inflight) return inflight;

  const generation = authGeneration;
  const request = (async () => {
    try {
      const response = await fetch('/api/auth/me', { cache: 'no-store' });
      if (generation !== authGeneration) return null;
      if (!response.ok && response.status !== 401) return readCachedAuthInfo();
      const data = response.ok
        ? ((await response.json()) as { user?: AuthInfo | null })
        : null;
      if (generation !== authGeneration) return null;
      const previousAuthInfo = readCachedAuthInfo();
      const nextAuthInfo = data?.user || null;
      const previousPrincipal = authPrincipal(previousAuthInfo);
      const nextPrincipal = authPrincipal(nextAuthInfo);

      if (previousPrincipal && previousPrincipal !== nextPrincipal) {
        const transitionGeneration = clearPrivateClientStateSync(false);
        await clearPrivateMediaState();
        if (transitionGeneration !== authGeneration) return null;
      }

      cachedAuthInfo = nextAuthInfo;
      writeCachedAuthInfo(nextAuthInfo);
      if (previousPrincipal !== nextPrincipal) {
        window.dispatchEvent(new Event('moontv:auth-changed'));
      }
      return nextAuthInfo;
    } catch {
      return generation === authGeneration ? readCachedAuthInfo() : null;
    }
  })();
  inflight = request;

  try {
    return await request;
  } finally {
    if (inflight === request) inflight = null;
  }
}

export function clearAuthInfoCache(): void {
  authGeneration += 1;
  inflight = null;
  cachedAuthInfo = null;
  writeCachedAuthInfo(null);
}

function clearPrivateClientStateSync(invalidateInflight = true): number {
  authGeneration += 1;
  if (invalidateInflight) inflight = null;
  cachedAuthInfo = null;
  writeCachedAuthInfo(null);
  if (typeof window === 'undefined') return authGeneration;

  window.dispatchEvent(new Event('moontv:logout'));

  try {
    Object.keys(localStorage).forEach((key) => {
      if (
        key.startsWith(USER_CACHE_PREFIX) ||
        key.startsWith('danmakuSource:')
      ) {
        localStorage.removeItem(key);
      }
    });
    sessionStorage.removeItem(AUTH_CACHE_KEY);
    sessionStorage.removeItem('userOnlineUpdatedAt');
  } catch {
    // Storage may be unavailable in private browsing modes.
  }

  clearDownloadStorageMetadata();
  return authGeneration;
}

async function clearPrivateMediaState(): Promise<void> {
  try {
    const { getVideoPrefetcher, getNextEpisodePrefetcher } = await import(
      './video-prefetcher'
    );
    // Drain in-flight writes before clearing private media and metadata.
    await Promise.all([
      getVideoPrefetcher().stopAndWait(),
      getNextEpisodePrefetcher().stopAndWait(),
    ]);
    const { clearVideoCache } = await import('./video-cache');
    await clearVideoCache();
  } catch {
    // 不支援離線快取的瀏覽器仍應正常登出。
  }

  await clearDownloadStorageCaches();
}

export async function clearPrivateClientState(): Promise<void> {
  clearPrivateClientStateSync();
  await clearPrivateMediaState();
}
