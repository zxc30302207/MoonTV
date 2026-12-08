import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthInfo } from '@/lib/auth-server';
import { readBoundedText } from '@/lib/bounded-response';
import {
  canAccessAdultContent,
  getAvailableApiSites,
  getConfig,
} from '@/lib/config';
import { getRequestOrigin } from '@/lib/request-origin';
import { SearchResult } from '@/lib/types';
import { accessibleStore, validPlayPath } from '@/lib/watch-room/access';
import { handleRoomAction } from '@/lib/watch-room/service';
import { roomTransaction } from '@/lib/watch-room/transaction';
import {
  cleanText,
  MAX_NAME_LENGTH,
  RoomRequest,
} from '@/lib/watch-room/types';
import { isYellowSearchResult } from '@/lib/yellow';

export const runtime = 'nodejs';
const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
  Vary: 'Cookie',
};
const MAX_BODY_BYTES = 8 * 1024;
const ACTIONS = new Set([
  'create',
  'myRooms',
  'publicRooms',
  'setPublic',
  'close',
  'delete',
  'enterOwned',
  'activateOwned',
  'hasPersistentRoom',
  'join',
  'sync',
  'setSyncMode',
  'control',
  'chat',
  'leave',
]);

class RoomAuthorizationError extends Error {
  constructor(readonly status: 401 | 403, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: PRIVATE_HEADERS });
}

export async function POST(request: NextRequest) {
  const auth = await getVerifiedAuthInfo(request);
  if (!auth?.username) return json({ ok: false, error: '請先登入' }, 401);
  const origin = request.headers.get('origin');
  if (!origin || origin !== getRequestOrigin(request))
    return json({ ok: false, error: '不允許跨站請求' }, 403);
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES)
    return json({ ok: false, error: '請求過大' }, 413);
  let input: RoomRequest;
  try {
    const body = JSON.parse(
      await readBoundedText(new Response(request.body), MAX_BODY_BYTES, 5000)
    );
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !ACTIONS.has(body.action)
    )
      return json({ ok: false, error: '操作無效' }, 400);
    input = body;
  } catch {
    return json({ ok: false, error: '請求格式無效或超過大小限制' }, 400);
  }
  try {
    const username = auth.username;
    const loadAuthorization = async (
      suppliedAuth?: Awaited<ReturnType<typeof getVerifiedAuthInfo>>
    ) => {
      const currentAuth = suppliedAuth ?? (await getVerifiedAuthInfo(request));
      if (!currentAuth?.username || currentAuth.username !== username)
        throw new RoomAuthorizationError(401, '請先登入');
      const [config, sites] = await Promise.all([
        getConfig(),
        getAvailableApiSites(currentAuth.username),
      ]);
      const allowAdult = canAccessAdultContent(config, currentAuth.username);
      const canAccess = (path: string, title: string) => {
        if (!validPlayPath(path)) return false;
        const params = new URL(path, 'https://moontv.invalid').searchParams;
        if (params.has('url')) return false;
        const source = params.get('source');
        // Empty rooms can be created from the lobby before choosing a film.
        if (!source) return !params.has('id') && !params.size;
        const site = sites.find((item) => item.key === source);
        return (
          !!site &&
          (allowAdult ||
            !isYellowSearchResult({
              source,
              source_name: site.name,
              title,
            } as SearchResult))
        );
      };
      if (
        (input.action === 'create' || input.action === 'sync') &&
        input.playPath &&
        !canAccess(input.playPath, input.title || '')
      )
        throw new RoomAuthorizationError(403, '播放來源未授權');
      return {
        canAccess,
        identity: {
          name: cleanText(currentAuth.username, MAX_NAME_LENGTH),
          owner: currentAuth.username,
        },
        policy: JSON.stringify([
          currentAuth.username,
          allowAdult,
          sites.map((site) => [site.key, site.name]),
        ]),
      };
    };

    await loadAuthorization(auth);
    let attemptPolicy = '';
    const result = await roomTransaction(
      async (store) => {
        const authorization = await loadAuthorization();
        attemptPolicy = authorization.policy;
        return handleRoomAction(
          input,
          authorization.identity,
          accessibleStore(store, authorization.canAccess)
        );
      },
      {
        beforeCommit: async () =>
          (await loadAuthorization()).policy === attemptPolicy,
      }
    );
    return json(result, result.ok ? 200 : 400);
  } catch (error) {
    if (error instanceof RoomAuthorizationError)
      return json({ ok: false, error: error.message }, error.status);
    return json({ ok: false, error: '觀影室暫時無法使用，請稍後重試' }, 503);
  }
}
