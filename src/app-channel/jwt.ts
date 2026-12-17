import { createHmac, timingSafeEqual } from 'node:crypto';

export interface JwtClaims {
  sub: string;
  email: string;
  exp?: number;
}

/**
 * Verifies an HS256 JWT issued by the Job Hunt backend (same JWT_SECRET), so the app signs in once
 * and both backends trust the same token. Returns null for anything invalid or expired.
 */
export function verifyJwt(token: string, secret: string, now: () => number = Date.now): JwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  try {
    const h = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { alg?: string };
    if (h.alg !== 'HS256') return null;
    const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as JwtClaims;
    if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') return null;
    if (claims.exp !== undefined && claims.exp * 1000 <= now()) return null;
    return claims;
  } catch {
    return null;
  }
}

/** For tests and tools: signs an HS256 JWT. */
export function signJwt(claims: Record<string, unknown>, secret: string): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(claims)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
