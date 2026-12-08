import { NextResponse } from 'next/server';

import { getRateLimitHeaders, rateLimitTrustedClient } from './rate-limit';

const CREDENTIAL_RATE_LIMIT = {
  limit: 10,
  windowMs: 60_000,
  // Login and every public alternate credential verifier must share this scope.
  prefix: 'login',
} as const;

export async function enforceCredentialRateLimit(request: {
  headers: Headers;
}): Promise<NextResponse | null> {
  const result = await rateLimitTrustedClient(request, CREDENTIAL_RATE_LIMIT);
  if (result.allowed) return null;

  return NextResponse.json(
    {
      error: result.unavailable
        ? '服務暫時無法使用，請稍後再試'
        : '請求過於頻繁，請稍後再試',
    },
    {
      status: result.unavailable ? 503 : 429,
      headers: getRateLimitHeaders(result),
    }
  );
}
