import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthInfo } from '@/lib/auth-server';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const authInfo = await getVerifiedAuthInfo(request);
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (!authInfo) {
    if (storageType === 'localstorage' && !process.env.PASSWORD) {
      return NextResponse.json({ user: { mode: 'localstorage' } });
    }
    return NextResponse.json({ user: null });
  }
  if (!authInfo.username && authInfo.mode !== 'localstorage')
    return NextResponse.json({ user: null });

  return NextResponse.json({
    user: {
      username: authInfo.username,
      role: authInfo.role || 'user',
      mode: authInfo.mode,
    },
  });
}
