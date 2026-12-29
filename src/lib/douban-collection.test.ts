import { fetchDoubanData } from './douban';
import {
  getDoubanCollectionData,
  isDoubanCollectionId,
} from './douban-collection';

jest.mock('./douban', () => ({
  fetchDoubanData: jest.fn(),
}));

const fetchMock = fetchDoubanData as jest.MockedFunction<
  typeof fetchDoubanData
>;

describe('douban-collection', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('only accepts known collection ids', () => {
    expect(isDoubanCollectionId('movie_top250')).toBe(true);
    expect(isDoubanCollectionId('movie_weekly_best')).toBe(true);
    expect(isDoubanCollectionId('../../etc')).toBe(false);
    expect(isDoubanCollectionId(null)).toBe(false);
    expect(isDoubanCollectionId(undefined)).toBe(false);
  });

  it('requests the subject_collection endpoint server-side and maps items', async () => {
    fetchMock.mockResolvedValue({
      total: 250,
      subject_collection_items: [
        {
          id: '1292052',
          title: '肖申克的救赎',
          card_subtitle: '1994 / 美国 / 剧情 犯罪',
          cover_url: 'https://img.example.com/poster.jpg',
          rating: { value: 9.7 },
          rank: 1,
        },
        {
          id: '1291546',
          title: '霸王別姬',
          card_subtitle: '1993 / 中国大陆 中国香港 / 剧情 爱情',
          pic: { normal: 'https://img.example.com/normal.jpg' },
          rating: null,
          rank: 2,
        },
      ],
    });

    const result = await getDoubanCollectionData({
      collectionId: 'movie_top250',
      pageStart: 0,
      pageLimit: 25,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/subject_collection/movie_top250/items?start=0&count=25'
    );
    expect(result).toEqual({
      code: 200,
      message: '獲取成功',
      list: [
        {
          id: '1292052',
          title: '肖申克的救赎',
          poster: 'https://img.example.com/poster.jpg',
          rate: '9.7',
          year: '1994',
        },
        {
          id: '1291546',
          title: '霸王別姬',
          poster: 'https://img.example.com/normal.jpg',
          rate: '',
          year: '1993',
        },
      ],
    });
  });

  it('clamps invalid pagination instead of forwarding it upstream', async () => {
    fetchMock.mockResolvedValue({ total: 0, subject_collection_items: [] });

    await getDoubanCollectionData({
      collectionId: 'movie_weekly_best',
      pageStart: -5,
      pageLimit: 10000,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/subject_collection/movie_weekly_best/items?start=0&count=100'
    );
  });
});
