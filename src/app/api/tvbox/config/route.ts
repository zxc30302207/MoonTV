import { NextResponse } from 'next/server';

import { isUserSessionCurrent } from '@/lib/auth-server';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { enforceCredentialRateLimit } from '@/lib/credential-rate-limit';
import { getRequestOrigin } from '@/lib/request-origin';
import { verifyTVBoxTokenPayload } from '@/lib/tvbox-auth';
import {
  getTVBoxAccessConfig,
  isValidTVBoxPassword,
  verifyTVBoxPassword,
} from '@/lib/tvbox-security';

export const runtime = 'nodejs';

/**
 * TVBox 配置接口
 * 參考常見 TVBox JSON 結構，最小可用字段：sites
 * 未來可擴展 parses、lives、ads 等
 */
export async function GET(request: Request) {
  try {
    const rateLimitResponse = await enforceCredentialRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const url = new URL(request.url);
    const allowQueryPassword =
      process.env.TVBOX_ALLOW_QUERY_PASSWORD === 'true';
    const inputPassword =
      request.headers.get('x-tvbox-password') ||
      (allowQueryPassword
        ? url.searchParams.get('pwd') || url.searchParams.get('password')
        : '') ||
      '';
    const token = url.searchParams.get('token') || '';
    const legacyUn = url.searchParams.get('un') || '';

    const adminConfig = await getConfig();
    const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';

    let username = '';
    if (storageType !== 'localstorage') {
      if (token.trim()) {
        const payload = await verifyTVBoxTokenPayload(token);
        const activeMember =
          payload &&
          (payload.username === process.env.USERNAME ||
            adminConfig.UserConfig.Users.some(
              (user) => user.username === payload.username && !user.banned
            ));
        if (
          !payload ||
          !activeMember ||
          !(await isUserSessionCurrent(
            payload.username,
            payload.timestamp,
            payload.sessionVersion
          ))
        ) {
          return NextResponse.json(
            { error: 'TVBox token 無效或已過期' },
            { status: 401 }
          );
        }
        username = payload.username;
      } else if (!legacyUn.trim()) {
        return NextResponse.json({ error: '缺少參數 token' }, { status: 400 });
      }
    }

    const { enabled, password } = getTVBoxAccessConfig(adminConfig);

    if (!enabled) {
      return NextResponse.json({ error: 'TVBox 接口未開啟' }, { status: 403 });
    }

    if (!isValidTVBoxPassword(password)) {
      return NextResponse.json(
        { error: 'TVBox 密碼配置無效' },
        { status: 503 }
      );
    }

    if (!verifyTVBoxPassword(inputPassword, password)) {
      return NextResponse.json({ error: '密碼錯誤或未提供' }, { status: 401 });
    }

    const sites = await getAvailableApiSites(username || undefined);

    // 將內部 SourceConfig 映射為 TVBox 兼容的 sites
    // 常見字段：key/api/name/type/searchable/quickSearch
    const tvboxSites = sites.map((s) => ({
      key: s.key,
      api: s.api,
      name: s.name,
      type: 1,
      searchable: 1,
      quickSearch: 1,
      ext: s.detail || '',
    }));

    // 插入「豆瓣｜自定義」為第一個站點，指向分類接口
    const origin = getRequestOrigin(request);
    const doubanCustomSiteUrl = new URL(`${origin}/api/tvbox/categories`);
    if (allowQueryPassword && password) {
      doubanCustomSiteUrl.searchParams.set('pwd', password);
    }
    const doubanCustomSite = {
      key: 'douban_custom',
      api: doubanCustomSiteUrl.toString(),
      name: '豆瓣｜自定義',
      type: 1,
      searchable: 0,
      ext: '',
    };

    const payload: Record<string, unknown> = {
      sites: [doubanCustomSite, ...tvboxSites],
      parses: [],
      lives: [],
      ads: [],
    };

    return NextResponse.json(payload, {
      headers: {
        'Cache-Control': 'private, no-store',
        Vary: 'x-tvbox-password',
      },
    });
  } catch (e) {
    return NextResponse.json(
      { sites: [], parses: [], lives: [], ads: [] },
      {
        status: 500,
      }
    );
  }
}
