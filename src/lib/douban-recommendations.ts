import { fetchDoubanData } from '@/lib/douban';
import { DoubanResult } from '@/lib/types';
import { toSimplified } from '@/lib/zh';

interface DoubanRecommendApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    year: string;
    type: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

export interface DoubanRecommendationParams {
  kind: string;
  pageLimit: number;
  pageStart: number;
  category?: string | null;
  format?: string | null;
  region?: string | null;
  year?: string | null;
  platform?: string | null;
  sort?: string | null;
  label?: string | null;
}

export async function getDoubanRecommendations({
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
}: DoubanRecommendationParams): Promise<DoubanResult> {
  const normalizedCategory = category === 'all' ? '' : category || '';
  const normalizedFormat = format === 'all' ? '' : format || '';
  const normalizedRegion = region === 'all' ? '' : region || '';
  const normalizedYear = year === 'all' ? '' : year || '';
  const normalizedPlatform = platform === 'all' ? '' : platform || '';
  const normalizedSort = sort === 'T' ? '' : sort || '';
  const normalizedLabel = label === 'all' ? '' : label || '';

  const selectedCategories: Record<string, string> = {};
  if (normalizedFormat) {
    selectedCategories[toSimplified('形式')] = toSimplified(normalizedFormat);
  }
  if (normalizedRegion) {
    selectedCategories[toSimplified('地區')] = toSimplified(normalizedRegion);
  }

  const tags: string[] = [];
  if (normalizedCategory) {
    tags.push(toSimplified(normalizedCategory));
  }
  if (!normalizedCategory && normalizedFormat) {
    tags.push(toSimplified(normalizedFormat));
  }
  if (normalizedLabel) {
    tags.push(toSimplified(normalizedLabel));
  }
  if (normalizedRegion) {
    tags.push(toSimplified(normalizedRegion));
  }
  if (normalizedYear) {
    tags.push(normalizedYear);
  }
  if (normalizedPlatform) {
    tags.push(toSimplified(normalizedPlatform));
  }

  const baseUrl = `https://m.douban.com/rexxar/api/v2/${kind}/recommend`;
  const params = new URLSearchParams();
  params.append('refresh', '0');
  params.append('start', pageStart.toString());
  params.append('count', pageLimit.toString());
  params.append('selected_categories', JSON.stringify(selectedCategories));
  params.append('uncollect', 'false');
  params.append('score_range', '0,10');
  params.append('tags', tags.join(','));
  if (normalizedSort) {
    params.append('sort', normalizedSort);
  }

  const doubanData = await fetchDoubanData<DoubanRecommendApiResponse>(
    `${baseUrl}?${params.toString()}`
  );
  const list = doubanData.items
    .filter((item) => item.type == 'movie' || item.type == 'tv')
    .map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.pic?.normal || item.pic?.large || '',
      rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
      year: item.year,
    }));

  return {
    code: 200,
    message: '獲取成功',
    list,
  };
}
