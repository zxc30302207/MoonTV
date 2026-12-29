import { fetchDoubanData } from '@/lib/douban';
import { DoubanResult } from '@/lib/types';

/**
 * 豆瓣榜單類型（subject_collection 主題合集）
 */
export type DoubanCollectionId =
  | 'movie_top250' // 豆瓣電影 Top250
  | 'movie_weekly_best'; // 每周口碑榜

export const DOUBAN_COLLECTION_IDS: readonly DoubanCollectionId[] = [
  'movie_top250',
  'movie_weekly_best',
];

export function isDoubanCollectionId(
  value: string | null | undefined
): value is DoubanCollectionId {
  return (
    value != null &&
    (DOUBAN_COLLECTION_IDS as readonly string[]).includes(value)
  );
}

interface DoubanCollectionItem {
  id: string;
  title: string;
  card_subtitle: string;
  cover_url?: string;
  pic?: { large?: string; normal?: string };
  rating?: { value: number } | null;
  rank?: number;
}

interface DoubanCollectionResponse {
  total: number;
  subject_collection_items: DoubanCollectionItem[];
}

export interface DoubanCollectionParams {
  collectionId: DoubanCollectionId;
  pageStart?: number;
  pageLimit?: number;
}

function clampPageStart(value: number | undefined): number {
  if (!Number.isFinite(value) || (value as number) < 0) return 0;
  return Math.floor(value as number);
}

function clampPageLimit(value: number | undefined): number {
  if (!Number.isFinite(value) || (value as number) <= 0) return 25;
  return Math.min(Math.floor(value as number), 100);
}

/**
 * 獲取豆瓣榜單數據（Top250 / 每周口碑榜），伺服器端執行。
 *
 * 數據源：rexxar `subject_collection/<id>/items`，條目帶 rank（排名）、
 * cover_url/pic（海報）、rating.value（評分）、card_subtitle（含年份）。
 *
 * 必須在伺服器端請求：m.douban.com 的回應不帶
 * Access-Control-Allow-Origin，瀏覽器端直連會被 CORS 擋下，
 * 因此榜單頁改走自家 /api/douban/collection 代理。
 */
export async function getDoubanCollectionData({
  collectionId,
  pageStart,
  pageLimit,
}: DoubanCollectionParams): Promise<DoubanResult> {
  const start = clampPageStart(pageStart);
  const count = clampPageLimit(pageLimit);
  const url = `https://m.douban.com/rexxar/api/v2/subject_collection/${collectionId}/items?start=${start}&count=${count}`;

  const data = await fetchDoubanData<DoubanCollectionResponse>(url);
  const list = (data.subject_collection_items || []).map((item) => ({
    id: item.id,
    title: item.title,
    poster: item.cover_url || item.pic?.large || item.pic?.normal || '',
    rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
    year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
  }));

  return { code: 200, message: '獲取成功', list };
}
