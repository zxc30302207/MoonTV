import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthInfo } from '@/lib/auth-server';
import { getCacheTime, getConfig } from '@/lib/config';
import { getDoubanRecommendations } from '@/lib/douban-recommendations';

export const runtime = 'nodejs';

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

  // 獲取參數
  const kind = searchParams.get('kind');
  const pageLimit = parseInt(searchParams.get('limit') || '20');
  const pageStart = parseInt(searchParams.get('start') || '0');
  const category = searchParams.get('category');
  const format = searchParams.get('format');
  const region = searchParams.get('region');
  const year = searchParams.get('year');
  const platform = searchParams.get('platform');
  const sort = searchParams.get('sort');
  const label = searchParams.get('label');

  if (!kind) {
    return NextResponse.json({ error: '缺少必要參數: kind' }, { status: 400 });
  }

  try {
    const response = await getDoubanRecommendations({
      kind,
      pageLimit,
      pageStart,
      category,
      format,
      region,
      year,
      platform,
      sort,
      label,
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
      { error: '獲取豆瓣數據失敗', details: (error as Error).message },
      { status: 500 }
    );
  }
}
