/**
 * 下載任務的片段完成狀態持久化。
 *
 * 背景：`DownloadManager` 保存任務到 localStorage 時排除了 `parsedTask`
 * （finishList 各片段的 success/error/pending 狀態），導致頁面刷新後
 * finishList 丟失、斷點續傳實際從頭再來。這裡把 finishList 狀態和
 * 普通模式下已下載的片段數據單獨持久化，使刷新後能真正續傳。
 */

import CryptoJS from 'crypto-js';

import { getCachedAuthInfo } from './auth-client';
import {
  downloadSegmentCacheName,
  downloadStateKey,
  getDownloadOwnerNamespace,
  getDownloadStorageGeneration,
  isDownloadNamespaceActive,
} from './download-storage';
import type { M3U8Task } from './m3u8-downloader';

/** 單個任務持久化的最小狀態：只存各片段完成狀態，不存 ArrayBuffer 數據 */
export interface DownloadTaskPersistState {
  /** 每個片段的完成狀態（與 M3U8Task.finishList 對齊，只留 status 與 retryCount） */
  finishList: Array<{
    status: '' | 'downloading' | 'success' | 'error';
    retryCount?: number;
  }>;
  /** 片段總數（用於校驗 m3u8 是否變更） */
  totalSegments: number;
  segmentUrls?: string[];
  /** v2 binds decoded bytes to URLs, ranges and per-segment encryption. */
  formatVersion?: 2;
  manifestIdentity?: string;
  /** 最後更新時間戳 */
  updatedAt: number;
}

type StateMap = Record<string, DownloadTaskPersistState>;

function activeNamespace(): string | null {
  const namespace = getDownloadOwnerNamespace(getCachedAuthInfo());
  return namespace && isDownloadNamespaceActive(namespace) ? namespace : null;
}

function readAll(): StateMap {
  if (typeof window === 'undefined') return {};
  const namespace = activeNamespace();
  if (!namespace) return {};
  try {
    const raw = window.localStorage.getItem(downloadStateKey(namespace));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StateMap)
      : {};
  } catch {
    return {};
  }
}

function writeAll(map: StateMap): void {
  if (typeof window === 'undefined') return;
  const namespace = activeNamespace();
  if (!namespace) return;
  try {
    window.localStorage.setItem(
      downloadStateKey(namespace),
      JSON.stringify(map)
    );
  } catch {
    // 隱私模式 / 配額滿時靜默失敗，不影響下載本身
  }
}

/** Persist only a digest; key material must never be copied into localStorage. */
function manifestIdentity(task: M3U8Task): string {
  return CryptoJS.SHA256(
    JSON.stringify(
      task.tsUrlList.map((url, index) => {
        const encryption = task.segmentEncryption
          ? task.segmentEncryption[index]
          : task.aesConf;
        return [
          url,
          task.segmentByteRanges?.[index] ?? null,
          encryption?.key
            ? [
                encryption.method,
                encryption.uri,
                encryption.iv,
                encryption.key.toString(),
              ]
            : null,
        ];
      })
    )
  ).toString();
}

function needsModernIdentity(task: M3U8Task): boolean {
  return (
    !!task.downloadUnsupportedReason ||
    !!task.segmentByteRanges?.some(Boolean) ||
    !!task.aesConf?.key ||
    !!task.aesConf?.method ||
    !!task.segmentEncryption?.some((encryption) => !!encryption)
  );
}

/** 從任務裡抽取可持久化的完成狀態 */
export function persistDownloadState(taskId: string, task: M3U8Task): void {
  const map = readAll();
  map[taskId] = {
    finishList: task.finishList.map((item) => ({
      status: item.status,
      ...(item.retryCount !== undefined ? { retryCount: item.retryCount } : {}),
    })),
    totalSegments: task.finishList.length,
    formatVersion: 2,
    manifestIdentity: manifestIdentity(task),
    segmentUrls: [...task.tsUrlList],
    updatedAt: Date.now(),
  };
  writeAll(map);
}

/** 讀取任務的持久化狀態（不存在或片段數不匹配時返回 null） */
export function loadDownloadState(
  taskId: string
): DownloadTaskPersistState | null {
  const state = readAll()[taskId];
  return state &&
    Number.isInteger(state.totalSegments) &&
    state.totalSegments > 0 &&
    Array.isArray(state.finishList) &&
    state.finishList.length === state.totalSegments
    ? state
    : null;
}

/** 任務完成/刪除後清理持久化狀態 */
export function clearDownloadState(taskId: string): void {
  const map = readAll();
  if (map[taskId]) {
    delete map[taskId];
    writeAll(map);
  }
  // 清理該任務的已下片段緩存
  void clearDownloadSegments(taskId);
}

/* ------------------------------------------------------------------ */
/* 普通模式下已下載片段的 Cache Storage 持久化（用於刷新後續傳復用）  */
/* ------------------------------------------------------------------ */

function segmentCacheKey(
  namespace: string,
  taskId: string,
  index: number
): string {
  return new URL(
    `/__moontv_downloads__/${namespace}/${encodeURIComponent(taskId)}/${index}`,
    window.location.origin
  ).href;
}

export async function saveDownloadSegment(
  taskId: string,
  index: number,
  data: ArrayBuffer,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return;
  if (typeof caches === 'undefined') return;
  const namespace = activeNamespace();
  if (!namespace) return;
  const generation = getDownloadStorageGeneration();
  try {
    const cache = await caches.open(downloadSegmentCacheName(namespace));
    if (
      signal?.aborted ||
      generation !== getDownloadStorageGeneration() ||
      !isDownloadNamespaceActive(namespace)
    )
      return;
    const key = segmentCacheKey(namespace, taskId, index);
    await cache.put(
      key,
      new Response(data, {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    );
    if (
      signal?.aborted ||
      generation !== getDownloadStorageGeneration() ||
      !isDownloadNamespaceActive(namespace)
    )
      await cache.delete(key);
  } catch {
    // 寫緩存失敗不影響下載，只是無法跨刷新復用
  }
}

export async function loadDownloadSegment(
  taskId: string,
  index: number
): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null;
  const namespace = activeNamespace();
  if (!namespace) return null;
  const generation = getDownloadStorageGeneration();
  try {
    const cache = await caches.open(downloadSegmentCacheName(namespace));
    if (
      generation !== getDownloadStorageGeneration() ||
      !isDownloadNamespaceActive(namespace)
    )
      return null;
    const resp = await cache.match(segmentCacheKey(namespace, taskId, index));
    if (!resp) return null;
    const data = await resp.arrayBuffer();
    return generation === getDownloadStorageGeneration() &&
      isDownloadNamespaceActive(namespace)
      ? data
      : null;
  } catch {
    return null;
  }
}

export async function clearDownloadSegments(taskId: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const namespace = activeNamespace();
  if (!namespace) return;
  try {
    const cache = await caches.open(downloadSegmentCacheName(namespace));
    if (!isDownloadNamespaceActive(namespace)) return;
    const keys = await cache.keys();
    const prefix = new URL(
      `/__moontv_downloads__/${namespace}/${encodeURIComponent(taskId)}/`,
      window.location.origin
    ).href;
    await Promise.all(
      keys
        .filter((req) => req.url.startsWith(prefix))
        .map((req) => cache.delete(req))
    );
  } catch {
    // ignore
  }
}

/** 只有仍可取得完整位元組的片段才能略過，避免快取被清除後產出損毀檔案。 */
export async function restoreDownloadProgress(
  taskId: string,
  task: M3U8Task
): Promise<number> {
  if (!(task.downloadedSegments instanceof Map))
    task.downloadedSegments = new Map();
  const state = loadDownloadState(taskId);
  const rejectRestore = () => {
    task.downloadedSegments?.clear();
    task.finishList.forEach((item) => {
      if (item.status === 'success') item.status = '';
    });
    task.finishNum = 0;
    return 0;
  };
  if (!state || state.totalSegments !== task.tsUrlList.length)
    return rejectRestore();
  if (state.formatVersion === 2) {
    if (state.manifestIdentity !== manifestIdentity(task))
      return rejectRestore();
  } else if (
    state.formatVersion !== undefined ||
    needsModernIdentity(task) ||
    !state.segmentUrls
  ) {
    // Legacy decrypted/ranged bytes may have been produced by the old broken
    // parser. Unknown identity is not evidence that those bytes are reusable.
    return rejectRestore();
  }
  if (
    state.segmentUrls &&
    state.segmentUrls.some((url, index) => url !== task.tsUrlList[index])
  )
    return rejectRestore();
  const segments =
    task.downloadedSegments instanceof Map
      ? task.downloadedSegments
      : new Map<number, ArrayBuffer>();
  let restored = 0;
  for (let index = 0; index < task.finishList.length; index += 1) {
    if (state.finishList[index]?.status !== 'success') continue;
    const data =
      segments.get(index) ?? (await loadDownloadSegment(taskId, index));
    if (data) {
      segments.set(index, data);
      task.finishList[index].status = 'success';
      restored += 1;
    } else {
      task.finishList[index].status = '';
    }
  }
  task.downloadedSegments = segments;
  return restored;
}
