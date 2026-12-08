import {
  clearAllDownloadStorage,
  DOWNLOAD_STORAGE_OWNER_KEY,
  downloadSegmentCacheName,
  downloadTasksKey,
  getDownloadOwnerNamespace,
  prepareDownloadStorage,
  readDownloadTasks,
  writeDownloadTasks,
} from './download-storage';

describe('account-scoped download storage', () => {
  const alice = { username: 'alice' };
  const bob = { username: 'bob' };
  const aliceNamespace = getDownloadOwnerNamespace(alice);
  if (!aliceNamespace) throw new Error('Expected a test owner namespace');
  const bobNamespace = getDownloadOwnerNamespace(bob);
  if (!bobNamespace) throw new Error('Expected a test owner namespace');
  const deleteCache = jest.fn(async () => true);
  const listCaches = jest.fn(async (): Promise<string[]> => []);

  beforeAll(() => {
    Object.assign(globalThis, {
      caches: {
        keys: listCaches,
        delete: deleteCache,
      },
    });
  });

  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
  });

  it('preserves downloads only for their recorded owner', async () => {
    await expect(prepareDownloadStorage(alice)).resolves.toBe(aliceNamespace);
    expect(writeDownloadTasks(aliceNamespace, '[{"title":"Alice"}]')).toBe(
      true
    );
    await expect(prepareDownloadStorage(alice)).resolves.toBe(aliceNamespace);
    expect(readDownloadTasks(aliceNamespace)).toContain('Alice');
    expect(localStorage.getItem(DOWNLOAD_STORAGE_OWNER_KEY)).toBe(
      aliceNamespace
    );
  });

  it('removes the prior owner before adopting another account', async () => {
    await prepareDownloadStorage(alice);
    writeDownloadTasks(aliceNamespace, '[{"title":"Private"}]');
    listCaches.mockResolvedValueOnce([
      downloadSegmentCacheName(aliceNamespace),
      'unrelated-cache',
    ]);

    await expect(prepareDownloadStorage(bob)).resolves.toBe(bobNamespace);

    expect(localStorage.getItem(downloadTasksKey(aliceNamespace))).toBeNull();
    expect(readDownloadTasks(aliceNamespace)).toBeNull();
    expect(deleteCache).toHaveBeenCalledWith(
      downloadSegmentCacheName(aliceNamespace)
    );
    expect(deleteCache).not.toHaveBeenCalledWith('unrelated-cache');
  });

  it('discards unowned legacy metadata instead of migrating it', async () => {
    localStorage.setItem('downloadTasks', '[{"title":"Unknown"}]');
    localStorage.setItem('downloadTaskStates', '{"task":{}}');

    await prepareDownloadStorage(alice);

    expect(localStorage.getItem('downloadTasks')).toBeNull();
    expect(localStorage.getItem('downloadTaskStates')).toBeNull();
    expect(readDownloadTasks(aliceNamespace)).toBeNull();
  });

  it('revokes metadata synchronously during cleanup', async () => {
    await prepareDownloadStorage(alice);
    writeDownloadTasks(aliceNamespace, '[{"title":"Alice"}]');

    const cleanup = clearAllDownloadStorage();

    expect(localStorage.getItem(DOWNLOAD_STORAGE_OWNER_KEY)).toBeNull();
    expect(localStorage.getItem(downloadTasksKey(aliceNamespace))).toBeNull();
    await cleanup;
  });
});
