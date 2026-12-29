import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthInfo } from '@/lib/auth-server';
import { getCacheTime, getConfig } from '@/lib/config';
import {
  getDoubanCollectionData,
  isDoubanCollectionId,
} from '@/lib/douban-collection';

export const runtime = 'nodejs';

/**
 * 豆瓣榜單（Top250 / 每周口碑榜）伺服器代理。
 *
 * m.douban.com 的回應不帶 Access-Control-Allow-Origin，
 * 瀏覽器端直連會被 CORS 擋下，因此榜單改由伺服器請求後回傳，
 * 認證與快取策略比照 /api/douban/recommends。
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const { searchParams } = url;

  // 認證策略：已登錄用戶 或 TVBox 開啟（無需口令）
  const auth = await getVerifiedAuthInfo(request);
  if (!auth || !auth.username) {
    const cfg = await getConfig();
    const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
    const enabled =
      storageType === 'localstorage'
        ? process.env.TVBOX_ENABLED == null
          ? true
          : String(process.env.TVBOX_ENABLED).toLowerCase() === 'true'
        : cfg.SiteConfig.TVBoxEnabled === true;
    if (!enabled) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    // TVBox 已開啟，允許匿名訪問，無需口令
  }

  const id = searchParams.get('id');
  if (!isDoubanCollectionId(id)) {
    return NextResponse.json(
      { error: '缺少或不支援的參數: id' },
      { status: 400 }
    );
  }

  const pageLimit = parseInt(searchParams.get('limit') || '25', 10);
  const pageStart = parseInt(searchParams.get('start') || '0', 10);

  try {
    const response = await getDoubanCollectionData({
      collectionId: id,
      pageStart,
      pageLimit,
    });

    const cacheTime = await getCacheTime();
    return NextResponse.json(response, {
      headers: {
        'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
        'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
        'Netlify-Vary': 'query',
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: '獲取豆瓣榜單失敗', details: (error as Error).message },
      { status: 500 }
    );
  }
}
