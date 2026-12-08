import { NextResponse } from 'next/server';

import { getConfig } from '@/lib/config';
import { enforceCredentialRateLimit } from '@/lib/credential-rate-limit';
import { getDoubanRecommendations } from '@/lib/douban-recommendations';
import {
  getTVBoxAccessConfig,
  isValidTVBoxPassword,
  verifyTVBoxPassword,
} from '@/lib/tvbox-security';

export const runtime = 'nodejs';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' ? (value as UnknownRecord) : null;
}

export async function GET(request: Request) {
  const rateLimitResponse = await enforceCredentialRateLimit(request);
  if (rateLimitResponse) return rateLimitResponse;

  const url = new URL(request.url);
  const allowQueryPassword = process.env.TVBOX_ALLOW_QUERY_PASSWORD === 'true';
  const inputPassword =
    request.headers.get('x-tvbox-password') ||
    (allowQueryPassword
      ? url.searchParams.get('pwd') || url.searchParams.get('password')
      : '') ||
    '';

  const adminConfig = await getConfig();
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

  try {
    const cfg = await getConfig();

    // 豆瓣默認分類（來源於 README 可用分類）
    const doubanDefaults = {
      movie: ['熱門', '最新', '經典', '豆瓣高分'],
      tv: ['熱門', '美劇', '英劇', '韓劇', '日劇', '國產劇', '日本動畫'],
    };

    // 用戶自定義分類（從配置獲取）
    const custom = (cfg.CustomCategories || []).map((c) => ({
      name: c.name || c.query,
      type: c.type,
      query: c.query,
    }));

    // Apple CMS 類似分類返回（參考 provide/vod 的分類結構）
    const classes: { type_id: number; type_name: string }[] = [];
    let nextId = 1;

    doubanDefaults.movie.forEach((name) => {
      classes.push({ type_id: nextId++, type_name: `電影·${name}` });
    });
    doubanDefaults.tv.forEach((name) => {
      classes.push({ type_id: nextId++, type_name: `劇集·${name}` });
    });
    custom.forEach((c) => {
      classes.push({ type_id: nextId++, type_name: `${c.name}` });
    });

    // 分頁參數：t（分類 id），pg（頁碼，默認1），wd（關鍵字）
    const tParam = Number(url.searchParams.get('t') || '');
    const wdParam = url.searchParams.get('wd') || '';
    const pgParam = Math.max(1, parseInt(url.searchParams.get('pg') || '1'));
    const pageSize = Math.max(
      1,
      Math.min(50, parseInt(url.searchParams.get('pagesize') || '20'))
    );

    if (tParam || wdParam) {
      // 重建與 classes 相同順序的選擇器映射
      const selectors: Array<{
        kind: 'movie' | 'tv';
        category?: string;
        label?: string;
      }> = [];
      doubanDefaults.movie.forEach((name) =>
        selectors.push({ kind: 'movie', category: name })
      );
      doubanDefaults.tv.forEach((name) =>
        selectors.push({ kind: 'tv', category: name })
      );
      custom.forEach((c) => selectors.push({ kind: c.type, label: c.query }));

      let kind: 'movie' | 'tv' = 'movie';
      let category = '';
      let label = '';
      let sort = '';
      let year = '';
      if (tParam && tParam >= 1 && tParam <= selectors.length) {
        const sel = selectors[tParam - 1];
        kind = sel.kind;
        category = sel.category || '';
        label = sel.label || '';
      }
      if (wdParam) {
        label = wdParam;
      }

      // 處理「熱門/最新」無數據的問題：
      // - 熱門：不傳 category/label，由後端按默認推薦返回
      // - 最新：不傳 category/label，傳 sort=time
      if (category === '最新') {
        sort = 'time';
        category = '';
        label = '';
        // 按首頁策略靠近「最新上映」：限定年份為當年
        year = String(new Date().getFullYear());
      } else if (category === '熱門') {
        category = '';
        label = '';
      }

      let data: unknown;
      try {
        data = await getDoubanRecommendations({
          kind,
          pageLimit: pageSize,
          pageStart: (pgParam - 1) * pageSize,
          category,
          label,
          year,
          sort,
        });
      } catch {
        // Preserve the previous self-call behavior for upstream error responses.
        data = { list: [] };
      }
      const dataRecord = asRecord(data);
      const rawList = dataRecord?.list;
      const list = Array.isArray(rawList)
        ? rawList
            .map((item) => asRecord(item))
            .filter((item): item is UnknownRecord => !!item)
        : [];

      const payload = {
        code: 1,
        msg: 'success',
        page: pgParam,
        pagecount: 999,
        limit: pageSize,
        total: 0,
        list: list.map((item) => ({
          vod_id: String(item.id ?? ''),
          vod_name: String(item.title ?? ''),
          vod_pic: String(item.poster ?? ''),
          vod_year: String(item.year ?? ''),
          vod_remarks: String(item.rate ?? ''),
        })),
      };

      return NextResponse.json(payload, {
        headers: {
          'Cache-Control': 'private, no-store',
          Vary: 'x-tvbox-password',
        },
      });
    }

    // 返回分類
    return NextResponse.json(
      { code: 1, msg: 'success', class: classes, list: [] },
      {
        headers: {
          'Cache-Control': 'private, no-store',
          Vary: 'x-tvbox-password',
        },
      }
    );
  } catch (e) {
    return NextResponse.json(
      { code: 0, msg: 'error', class: [], list: [] },
      { status: 500 }
    );
  }
}
