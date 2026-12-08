import { MessageChannel, MessagePort } from 'node:worker_threads';

import { fetchDoubanHtml, isDoubanVerificationHtml } from './douban';
import { solveDoubanProofOfWork } from './douban-proof-of-work';

jest.mock('./douban-proof-of-work', () => ({
  solveDoubanProofOfWork: jest.fn(),
}));

const mockSolveDoubanProofOfWork =
  solveDoubanProofOfWork as jest.MockedFunction<typeof solveDoubanProofOfWork>;

const originalFetch = global.fetch;

beforeAll(async () => {
  Object.assign(globalThis, { MessageChannel, MessagePort });
  const { Headers, Response } = await import('undici');
  Object.assign(globalThis, { Headers, Response });
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('douban fetch helpers', () => {
  it('detects Douban verification challenge pages', () => {
    const html = `
      <html>
        <body>
          <form action="https://sec.douban.com/b" method="post">
            <input type="hidden" name="tok" value="token" />
            <input type="hidden" name="cha" value="challenge" />
            <input type="hidden" name="red" value="https://movie.douban.com/" />
          </form>
        </body>
      </html>
    `;

    expect(isDoubanVerificationHtml(html)).toBe(true);
  });

  it('does not classify normal Douban comment pages as verification', () => {
    const html = `
      <html>
        <body>
          <div class="comment-item" data-cid="1001">
            <span class="short">好看，節奏很穩。</span>
          </div>
        </body>
      </html>
    `;

    expect(isDoubanVerificationHtml(html)).toBe(false);
  });

  it('coalesces concurrent verification while preserving normal HTML responses', async () => {
    const commentsUrl =
      'https://movie.douban.com/subject/1295644/comments?start=0&limit=20';
    const verificationUrl = 'https://sec.douban.com/b?redirect=comments';
    const normalHtml = '<div class="comment-item">ordinary comment</div>';
    mockSolveDoubanProofOfWork.mockResolvedValue(42);
    global.fetch = jest.fn(async (input, init) => {
      const target = input.toString();
      if (target === verificationUrl) {
        return new Response(
          '<input id="tok" value="token"><input id="cha" value="challenge"><input id="red" value="https://movie.douban.com/">'
        );
      }
      if (target === 'https://sec.douban.com/c') {
        return new Response(null, {
          status: 302,
          headers: { 'set-cookie': 'dbsawcv1=verified; Path=/' },
        });
      }
      const headers = new Headers(init?.headers);
      if (headers.get('Cookie') === 'dbsawcv1=verified') {
        return new Response(normalHtml);
      }
      return new Response(null, {
        status: 302,
        headers: { location: verificationUrl },
      });
    }) as jest.Mock;

    await expect(
      Promise.all([fetchDoubanHtml(commentsUrl), fetchDoubanHtml(commentsUrl)])
    ).resolves.toEqual([normalHtml, normalHtml]);

    expect(mockSolveDoubanProofOfWork).toHaveBeenCalledTimes(1);
    const verificationCalls = (global.fetch as jest.Mock).mock.calls.filter(
      ([input]) => input.toString() === verificationUrl
    );
    const submitCalls = (global.fetch as jest.Mock).mock.calls.filter(
      ([input]) => input.toString() === 'https://sec.douban.com/c'
    );
    expect(verificationCalls).toHaveLength(1);
    expect(submitCalls).toHaveLength(1);
    expect(verificationCalls[0][1].signal).toBe(submitCalls[0][1].signal);
    expect(mockSolveDoubanProofOfWork).toHaveBeenCalledWith(
      'challenge',
      expect.objectContaining({ signal: verificationCalls[0][1].signal })
    );
  });
});
