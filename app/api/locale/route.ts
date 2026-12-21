import { NextRequest, NextResponse } from 'next/server';
import { LOCALE_COOKIE } from '@/lib/i18n';
import { consumeRateLimit, getClientIp, RATE_LIMITS } from '@/lib/rate-limit';

export async function POST(request: NextRequest) {
  // Public (signed-out) endpoint: bound abuse per client IP before doing any work.
  const limit = consumeRateLimit(`locale:ip:${await getClientIp()}`, RATE_LIMITS.LOCALE_PER_IP);
  if (!limit.allowed) {
    return NextResponse.json(
      { success: false, error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } }
    );
  }

  // Lazy-load env to avoid build-time DATABASE_URL requirement
  const { env } = await import('@/lib/env');

  // Validate content type
  const contentType = request.headers.get('content-type');
  if (!contentType || !/^application\/json(;\s*charset=.*)?$/i.test(contentType)) {
    return NextResponse.json(
      { success: false, error: 'Content-Type must be application/json' },
      { status: 415 }
    );
  }

  let locale: string | null = null;
  try {
    const body = await request.json();
    
    // Require a plain JSON object, not array or primitive
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: 'Request body must be a JSON object' },
        { status: 400 }
      );
    }
    
    // Require locale property
    locale = body.locale;
    if (typeof locale !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Locale must be a string' },
        { status: 400 }
      );
    }
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON' }, { status: 400 });
  }

  // Validate locale - only accept exact supported values
  if (locale !== 'en' && locale !== 'ar') {
    return NextResponse.json({ success: false, error: 'Invalid locale' }, { status: 400 });
  }

  const safeLocale = locale;

  // Create response with cookie
  const response = NextResponse.json({ success: true, locale: safeLocale });

  // Set locale cookie
  response.cookies.set(LOCALE_COOKIE, safeLocale, {
    path: '/',
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: 60 * 60 * 24 * 365, // 1 year
  });

  return response;
}
