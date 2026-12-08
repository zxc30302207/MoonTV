/**
 * A per-operation stall deadline with optional aggregate-time and body-size
 * limits for callers that handle small metadata responses.
 */
export class MediaRequestDeadline {
  timedOut = false;
  private readonly expiresAt: number | undefined;

  constructor(
    private readonly controller: AbortController,
    private readonly timeoutMs = 15_000,
    totalTimeoutMs?: number
  ) {
    this.expiresAt =
      totalTimeoutMs === undefined ? undefined : Date.now() + totalTimeoutMs;
  }

  wait<T>(operation: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const signal = this.controller.signal;
      const remainingTotal =
        this.expiresAt === undefined
          ? this.timeoutMs
          : Math.max(0, this.expiresAt - Date.now());
      const timeoutMs = Math.min(this.timeoutMs, remainingTotal);
      const aggregateDeadlineReached =
        this.expiresAt !== undefined && remainingTotal <= this.timeoutMs;
      const aborted = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        this.timedOut = true;
        signal.removeEventListener('abort', aborted);
        reject(
          new DOMException(
            aggregateDeadlineReached
              ? 'Media request deadline exceeded'
              : 'Media request stalled',
            'TimeoutError'
          )
        );
        this.controller.abort();
      }, timeoutMs);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      operation.then(
        (result) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', aborted);
          resolve(result);
        },
        (error) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', aborted);
          reject(error);
        }
      );
    });
  }

  async readBody(response: Response, maxBytes?: number): Promise<ArrayBuffer> {
    const contentLength = Number(response.headers?.get('content-length'));
    if (
      maxBytes !== undefined &&
      Number.isFinite(contentLength) &&
      contentLength > maxBytes
    ) {
      void response.body?.cancel().catch(() => undefined);
      this.controller.abort();
      throw new Error('Media response exceeds size limit');
    }

    // Real fetch responses expose a stream. Keep compatibility with adapters
    // and tests that provide only arrayBuffer() or text(), then enforce the
    // same result-size invariant before returning their data.
    if (!response.body?.getReader) {
      const result = response.arrayBuffer
        ? await this.wait(response.arrayBuffer())
        : new TextEncoder().encode(await this.wait(response.text())).buffer;
      if (maxBytes !== undefined && result.byteLength > maxBytes) {
        this.controller.abort();
        throw new Error('Media response exceeds size limit');
      }
      return result;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await this.wait(reader.read());
        if (done) break;
        if (
          maxBytes !== undefined &&
          value.byteLength > maxBytes - length
        ) {
          this.controller.abort();
          throw new Error('Media response exceeds size limit');
        }
        chunks.push(value);
        length += value.byteLength;
      }
      const result = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return result.buffer;
    } catch (error) {
      // Do not let a broken stream's cancellation block the retry slot.
      void reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The aborted read may still be settling in a browser adapter.
      }
    }
  }
}
