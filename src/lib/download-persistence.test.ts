/* eslint-disable @typescript-eslint/no-var-requires */
import { clearAuthInfoCache } from './auth-client';
import {
  clearDownloadSegments,
  loadDownloadState,
  persistDownloadState,
  restoreDownloadProgress,
  saveDownloadSegment,
} from './download-persistence';
import {
  DOWNLOAD_STORAGE_OWNER_KEY,
  downloadSegmentCacheName,
  downloadStateKey,
  getDownloadOwnerNamespace,
} from './download-storage';
import type { M3U8Task } from './m3u8-downloader';

const aliceNamespace = getDownloadOwnerNamespace({ username: 'alice' });

if (!aliceNamespace) throw new Error('Expected a test owner namespace');

function authenticate(username: string) {
  clearAuthInfoCache();
  sessionStorage.setItem(
    'moontv_auth_cache',
    JSON.stringify({ username, role: 'user' })
  );
}

const makeTask = (): M3U8Task =>
  ({
    tsUrlList: ['https://cdn.test/1.ts', 'https://cdn.test/2.ts'],
    finishList: [
      { title: '1', status: 'success' },
      { title: '2', status: '' },
    ],
  } as M3U8Task);

describe('download resume integrity', () => {
  const cache = {
    put: jest.fn(),
    match: jest.fn(),
    keys: jest.fn(),
    delete: jest.fn(),
  };
  beforeAll(() => {
    const { MessageChannel, MessagePort } = require('worker_threads');
    Object.assign(globalThis, { MessageChannel, MessagePort });
    const { Response } = require('undici');
    Object.assign(globalThis, {
      Response,
      caches: { open: jest.fn(async () => cache) },
    });
  });
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    authenticate('alice');
    localStorage.setItem(DOWNLOAD_STORAGE_OWNER_KEY, aliceNamespace);
    jest.clearAllMocks();
  });
  it('uses valid namespaced HTTP cache keys', async () => {
    await saveDownloadSegment('task:a', 0, new Uint8Array([1, 2]).buffer);
    expect(caches.open).toHaveBeenCalledWith(
      downloadSegmentCacheName(aliceNamespace)
    );
    expect(cache.put.mock.calls[0][0]).toBe(
      `http://localhost/__moontv_downloads__/${aliceNamespace}/task%3Aa/0`
    );
  });
  it('reuses a complete cached segment', async () => {
    const task = makeTask();
    persistDownloadState('one', task);
    task.finishList[0].status = '';
    cache.match.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    await expect(restoreDownloadProgress('one', task)).resolves.toBe(1);
    expect(task.finishList[0].status).toBe('success');
    expect(task.downloadedSegments?.get(0)?.byteLength).toBe(2);
  });
  it('redownloads success markers when bytes were evicted', async () => {
    const task = makeTask();
    persistDownloadState('one', task);
    cache.match.mockResolvedValue(undefined);
    await expect(restoreDownloadProgress('one', task)).resolves.toBe(0);
    expect(task.finishList[0].status).toBe('');
  });
  it('does not reuse a changed playlist with the same segment count', async () => {
    const task = makeTask();
    persistDownloadState('one', task);
    task.tsUrlList[0] = 'https://cdn.test/new.ts';
    await expect(restoreDownloadProgress('one', task)).resolves.toBe(0);
    expect(cache.match).not.toHaveBeenCalled();
  });
  it('clears only this task, not similarly named tasks', async () => {
    const own = {
      url: `http://localhost/__moontv_downloads__/${aliceNamespace}/abc/0`,
    };
    cache.keys.mockResolvedValue([
      own,
      {
        url: `http://localhost/__moontv_downloads__/${aliceNamespace}/abc2/0`,
      },
    ]);
    await clearDownloadSegments('abc');
    expect(cache.delete).toHaveBeenCalledTimes(1);
    expect(cache.delete).toHaveBeenCalledWith(own);
  });
  it('ignores malformed saved state', () => {
    localStorage.setItem(
      downloadStateKey(aliceNamespace),
      '{"one":{"totalSegments":2}}'
    );
    expect(loadDownloadState('one')).toBeNull();
  });
  it('does not read another account namespace', () => {
    const task = makeTask();
    persistDownloadState('one', task);
    const bobNamespace = getDownloadOwnerNamespace({ username: 'bob' });
    if (!bobNamespace) throw new Error('Expected a test owner namespace');
    authenticate('bob');
    localStorage.setItem(DOWNLOAD_STORAGE_OWNER_KEY, bobNamespace);
    expect(loadDownloadState('one')).toBeNull();
  });
});

// Older caches contain already-decrypted bytes, so fixing the parser alone must
// not silently trust their old success markers.
describe('resume manifest identity', () => {
  const encryption = {
    method: 'AES-128',
    uri: 'https://cdn.test/key',
    iv: '0x0000000000000000000000000000002a',
    key: 'secret-test-key',
  };
  const legacy = (task: M3U8Task) => {
    localStorage.setItem(
      downloadStateKey(aliceNamespace),
      JSON.stringify({
        one: {
          finishList: task.finishList,
          totalSegments: task.tsUrlList.length,
          segmentUrls: task.tsUrlList,
          updatedAt: 1,
        },
      })
    );
  };
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    authenticate('alice');
    localStorage.setItem(DOWNLOAD_STORAGE_OWNER_KEY, aliceNamespace);
  });
  it.each(['encryption', 'range'])(
    'rejects legacy %s bytes without a trusted identity',
    async (kind) => {
      const task = makeTask();
      if (kind === 'encryption') task.segmentEncryption = [encryption, null];
      else task.segmentByteRanges = [{ start: 0, end: 2 }, undefined];
      task.downloadedSegments = new Map([[0, new ArrayBuffer(2)]]);
      legacy(task);
      expect(await restoreDownloadProgress('one', task)).toBe(0);
      expect(task.finishList[0].status).toBe('');
      expect(task.downloadedSegments.size).toBe(0);
    }
  );
  it('preserves legacy plain-segment compatibility when the exact URLs and bytes match', async () => {
    const task = makeTask();
    task.downloadedSegments = new Map([[0, new ArrayBuffer(2)]]);
    legacy(task);
    expect(await restoreDownloadProgress('one', task)).toBe(1);
  });
  it.each(['iv', 'key', 'range'])(
    'redownloads when %s changes despite identical media URLs',
    async (field) => {
      const task = makeTask();
      task.segmentEncryption = [{ ...encryption }, null];
      task.downloadedSegments = new Map([[0, new ArrayBuffer(2)]]);
      persistDownloadState('one', task);
      if (field === 'iv')
        task.segmentEncryption[0] = {
          ...encryption,
          iv: '0x0000000000000000000000000000002b',
        };
      else if (field === 'key')
        task.segmentEncryption[0] = { ...encryption, key: 'new-secret' };
      else task.segmentByteRanges = [{ start: 0, end: 2 }, undefined];
      expect(await restoreDownloadProgress('one', task)).toBe(0);
      expect(task.finishList[0].status).toBe('');
    }
  );
  it('restores matching encrypted bytes while persisting no raw key material', async () => {
    const task = makeTask();
    task.segmentEncryption = [{ ...encryption }, null];
    task.downloadedSegments = new Map([[0, new ArrayBuffer(2)]]);
    persistDownloadState('one', task);
    expect(
      localStorage.getItem(downloadStateKey(aliceNamespace))
    ).not.toContain(encryption.key);
    expect(await restoreDownloadProgress('one', task)).toBe(1);
  });
});
