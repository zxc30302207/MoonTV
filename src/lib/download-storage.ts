import CryptoJS from 'crypto-js';

export type DownloadStorageAuth = {
  username?: string;
  mode?: 'localstorage';
} | null;

export const DOWNLOAD_STORAGE_OWNER_KEY = 'moontv_download_owner';

const LEGACY_DOWNLOAD_TASKS_KEY = 'downloadTasks';
const LEGACY_DOWNLOAD_STATE_KEY = 'downloadTaskStates';
const LEGACY_DOWNLOAD_SEGMENT_CACHE = 'moontv-download-segments';
const DOWNLOAD_TASKS_PREFIX = 'moontv_download_tasks:';
const DOWNLOAD_STATE_PREFIX = 'moontv_download_states:';
const DOWNLOAD_SEGMENT_CACHE_PREFIX = 'moontv-download-segments:';

let downloadStorageGeneration = 0;

function ownerIdentity(authInfo: DownloadStorageAuth): string | null {
  if (authInfo?.username) return `user:${authInfo.username}`;
  if (authInfo?.mode === 'localstorage') return 'mode:localstorage';
  return null;
}

/** Hash the stable principal so usernames are not copied into storage keys. */
export function getDownloadOwnerNamespace(
  authInfo: DownloadStorageAuth
): string | null {
  const identity = ownerIdentity(authInfo);
  return identity ? CryptoJS.SHA256(identity).toString() : null;
}

export function getDownloadStorageGeneration(): number {
  return downloadStorageGeneration;
}

export function downloadTasksKey(namespace: string): string {
  return `${DOWNLOAD_TASKS_PREFIX}${namespace}`;
}

export function downloadStateKey(namespace: string): string {
  return `${DOWNLOAD_STATE_PREFIX}${namespace}`;
}

export function downloadSegmentCacheName(namespace: string): string {
  return `${DOWNLOAD_SEGMENT_CACHE_PREFIX}${namespace}`;
}

export function isDownloadNamespaceActive(namespace: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(DOWNLOAD_STORAGE_OWNER_KEY) === namespace;
  } catch {
    return false;
  }
}

function hasLegacyDownloadMetadata(): boolean {
  try {
    return (
      localStorage.getItem(LEGACY_DOWNLOAD_TASKS_KEY) !== null ||
      localStorage.getItem(LEGACY_DOWNLOAD_STATE_KEY) !== null
    );
  } catch {
    return false;
  }
}

/**
 * Synchronously revoke every metadata namespace before an identity changes.
 * In-flight Cache Storage work uses the generation to reject late results.
 */
export function clearDownloadStorageMetadata(): void {
  downloadStorageGeneration += 1;
  if (typeof window === 'undefined') return;
  try {
    Object.keys(localStorage).forEach((key) => {
      if (
        key === DOWNLOAD_STORAGE_OWNER_KEY ||
        key === LEGACY_DOWNLOAD_TASKS_KEY ||
        key === LEGACY_DOWNLOAD_STATE_KEY ||
        key.startsWith(DOWNLOAD_TASKS_PREFIX) ||
        key.startsWith(DOWNLOAD_STATE_PREFIX)
      ) {
        localStorage.removeItem(key);
      }
    });
  } catch {
    // Storage may be unavailable in private browsing modes.
  }
  window.dispatchEvent(new Event('downloadTasksUpdated'));
}

export async function clearDownloadStorageCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cacheNames = await caches.keys();
    await Promise.all(
      cacheNames
        .filter(
          (name) =>
            name === LEGACY_DOWNLOAD_SEGMENT_CACHE ||
            name.startsWith(DOWNLOAD_SEGMENT_CACHE_PREFIX)
        )
        .map((name) => caches.delete(name))
    );
  } catch {
    // Browsers without usable Cache Storage must still complete cleanup.
  }
}

export async function clearAllDownloadStorage(): Promise<void> {
  clearDownloadStorageMetadata();
  await clearDownloadStorageCaches();
}

/**
 * Establish the current principal's namespace before any private state loads.
 * Unowned legacy data and data owned by another principal are not migrated.
 */
export async function prepareDownloadStorage(
  authInfo: DownloadStorageAuth
): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const namespace = getDownloadOwnerNamespace(authInfo);
  let recordedOwner: string | null = null;
  try {
    recordedOwner = localStorage.getItem(DOWNLOAD_STORAGE_OWNER_KEY);
  } catch {
    return null;
  }

  if (!namespace) {
    if (recordedOwner || hasLegacyDownloadMetadata()) {
      await clearAllDownloadStorage();
    }
    return null;
  }

  if (recordedOwner !== namespace || hasLegacyDownloadMetadata()) {
    await clearAllDownloadStorage();
  }

  try {
    localStorage.setItem(DOWNLOAD_STORAGE_OWNER_KEY, namespace);
    return namespace;
  } catch {
    return null;
  }
}

export function readDownloadTasks(namespace: string): string | null {
  if (!isDownloadNamespaceActive(namespace)) return null;
  try {
    return localStorage.getItem(downloadTasksKey(namespace));
  } catch {
    return null;
  }
}

export function writeDownloadTasks(
  namespace: string,
  serializedTasks: string
): boolean {
  if (!isDownloadNamespaceActive(namespace)) return false;
  try {
    localStorage.setItem(downloadTasksKey(namespace), serializedTasks);
    return true;
  } catch {
    return false;
  }
}
