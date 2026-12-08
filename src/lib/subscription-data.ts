const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// Legacy Base58 decoding uses a growing BigInt, so keep its synchronous work
// far below the independent response-size limit used for ordinary JSON.
export const MAX_BASE58_SUBSCRIPTION_CHARS = 16 * 1024;

function decodeBase58(value: string): string {
  // @ts-expect-error BigInt is supported by the Node.js route runtime
  let number = 0n;
  for (const character of value) {
    const index = BASE58_ALPHABET.indexOf(character);
    if (index === -1) throw new Error('Invalid Base58 character');
    // @ts-expect-error BigInt is supported by the Node.js route runtime
    number = number * 58n + BigInt(index);
  }

  const reversedBytes: number[] = [];
  // @ts-expect-error BigInt is supported by the Node.js route runtime
  while (number > 0n) {
    // @ts-expect-error BigInt is supported by the Node.js route runtime
    reversedBytes.push(Number(number & 0xffn));
    // @ts-expect-error BigInt is supported by the Node.js route runtime
    number >>= 8n;
  }

  return new TextDecoder().decode(new Uint8Array(reversedBytes.reverse()));
}

export function parseSubscriptionData(text: string): unknown {
  try {
    // Raw JSON is the primary documented format and does not need Base58 work.
    return JSON.parse(text);
  } catch {
    // Fall through to the bounded legacy format.
  }

  if (text.length > MAX_BASE58_SUBSCRIPTION_CHARS) {
    throw new Error('Base58 訂閱資料超過大小限制');
  }

  return JSON.parse(decodeBase58(text));
}
