import {
  MAX_BASE58_SUBSCRIPTION_CHARS,
  parseSubscriptionData,
} from './subscription-data';

describe('subscription data parsing', () => {
  it('parses raw JSON before applying the legacy Base58 limit', () => {
    const value = {
      api_site: {},
      padding: 'x'.repeat(MAX_BASE58_SUBSCRIPTION_CHARS),
    };

    expect(parseSubscriptionData(JSON.stringify(value))).toEqual(value);
  });

  it('rejects oversized valid Base58 before legacy decoding', () => {
    const oversized = 'z'.repeat(MAX_BASE58_SUBSCRIPTION_CHARS + 1);

    expect(() => parseSubscriptionData(oversized)).toThrow('超過大小限制');
  });

  it('preserves bounded Base58-encoded JSON subscriptions', () => {
    expect(parseSubscriptionData('AQ4')).toEqual({});
  });
});
