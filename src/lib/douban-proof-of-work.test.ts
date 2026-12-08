/** @jest-environment node */

import { solveDoubanProofOfWork } from './douban-proof-of-work';

test('returns a worker result for a bounded legitimate challenge', async () => {
  const controller = new AbortController();

  await expect(
    solveDoubanProofOfWork('ordinary-challenge', {
      signal: controller.signal,
      timeoutMs: 1000,
      difficulty: 0,
      maxIterations: 1,
    })
  ).resolves.toBe(1);
});

test('stops worker computation when the shared deadline aborts', async () => {
  const controller = new AbortController();
  const result = solveDoubanProofOfWork('bounded-challenge', {
    signal: controller.signal,
    timeoutMs: 1000,
    difficulty: 128,
    maxIterations: 1_000_000,
  });
  let heartbeatObserved = false;
  await new Promise<void>((resolve) => {
    setImmediate(() => {
      heartbeatObserved = true;
      resolve();
    });
  });

  expect(heartbeatObserved).toBe(true);

  controller.abort(Object.assign(new Error('deadline'), { name: 'TimeoutError' }));

  await expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
});

test('rejects after the fixed iteration budget without a solution', async () => {
  const controller = new AbortController();

  await expect(
    solveDoubanProofOfWork('bounded-challenge', {
      signal: controller.signal,
      timeoutMs: 1000,
      difficulty: 128,
      maxIterations: 1,
    })
  ).rejects.toThrow('iteration budget');
});
