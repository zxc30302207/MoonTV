import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';

const MAX_CHALLENGE_BYTES = 1024;
const MAX_DIFFICULTY = 128;
const MAX_ITERATIONS = 1_000_000;
const MAX_WORKER_TIME_MS = 3000;

const WORKER_SOURCE = `
'use strict';
const { createHash } = require('node:crypto');
const { parentPort, workerData } = require('node:worker_threads');

function solve() {
  const prefix = '0'.repeat(workerData.difficulty);
  for (let nonce = 1; nonce <= workerData.maxIterations; nonce += 1) {
    const hash = createHash('sha512')
      .update(workerData.challenge + nonce)
      .digest('hex');
    if (hash.startsWith(prefix)) {
      parentPort.postMessage({ nonce });
      return;
    }
  }
  parentPort.postMessage({ error: 'iteration-limit' });
}

solve();
`;

type ProofOfWorkOptions = {
  signal: AbortSignal;
  timeoutMs: number;
  difficulty?: number;
  maxIterations?: number;
};

function signalError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Douban proof-of-work aborted', 'AbortError');
}

/** Run Douban's challenge away from the event loop with non-expandable budgets. */
export function solveDoubanProofOfWork(
  challenge: string,
  options: ProofOfWorkOptions
): Promise<number> {
  const difficulty = options.difficulty ?? 4;
  const requestedIterations = options.maxIterations ?? MAX_ITERATIONS;
  if (
    !challenge ||
    Buffer.byteLength(challenge, 'utf8') > MAX_CHALLENGE_BYTES ||
    !Number.isInteger(difficulty) ||
    difficulty < 0 ||
    difficulty > MAX_DIFFICULTY ||
    !Number.isSafeInteger(requestedIterations) ||
    requestedIterations < 1 ||
    !Number.isFinite(options.timeoutMs) ||
    options.timeoutMs <= 0
  ) {
    return Promise.reject(new Error('Invalid douban proof-of-work challenge'));
  }
  if (options.signal.aborted) {
    return Promise.reject(signalError(options.signal));
  }

  const maxIterations = Math.min(requestedIterations, MAX_ITERATIONS);
  const timeoutMs = Math.min(options.timeoutMs, MAX_WORKER_TIME_MS);
  const prefix = '0'.repeat(difficulty);

  return new Promise<number>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { challenge, difficulty, maxIterations },
    });
    let settled = false;

    const cleanup = () => {
      clearTimeout(timeoutId);
      options.signal.removeEventListener('abort', onAbort);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      reject(error);
    };
    const succeed = (nonce: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate();
      resolve(nonce);
    };
    const onAbort = () => fail(signalError(options.signal));
    const onError = (error: Error) => fail(error);
    const onExit = (code: number) => {
      if (!settled) {
        fail(new Error(`Douban proof-of-work worker exited with code ${code}`));
      }
    };
    const onMessage = (message: unknown) => {
      if (!message || typeof message !== 'object') {
        fail(new Error('Invalid douban proof-of-work worker response'));
        return;
      }
      const result = message as { error?: unknown; nonce?: unknown };
      if (result.error === 'iteration-limit') {
        fail(new Error('Douban proof-of-work iteration budget exceeded'));
        return;
      }
      if (
        !Number.isSafeInteger(result.nonce) ||
        (result.nonce as number) < 1 ||
        (result.nonce as number) > maxIterations
      ) {
        fail(new Error('Invalid douban proof-of-work worker response'));
        return;
      }
      const nonce = result.nonce as number;
      const hash = createHash('sha512')
        .update(`${challenge}${nonce}`)
        .digest('hex');
      if (!hash.startsWith(prefix)) {
        fail(new Error('Invalid douban proof-of-work solution'));
        return;
      }
      succeed(nonce);
    };
    const timeoutId = setTimeout(
      () => fail(new Error('Douban proof-of-work time budget exceeded')),
      timeoutMs
    );

    worker.once('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);
    options.signal.addEventListener('abort', onAbort, { once: true });
  });
}
