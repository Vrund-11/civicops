import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { SignJWT, jwtVerify } from 'jose';
import type { OrgRole, PlatformRole } from '@civicops/contracts';

const ARGON2_OPTS = {
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
};

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password, ARGON2_OPTS);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function maskIpPrefix(ip: string | undefined): string | null {
  if (!ip) return null;
  if (ip.includes('.')) {
    const parts = ip.split('.');
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : null;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').slice(0, 3);
    return `${parts.join(':')}::/48`;
  }
  return null;
}

export interface AccessTokenPayload {
  sub: string;
  orgId: string | null;
  role: OrgRole | null;
  deptId: string | null;
  zoneId: string | null;
  platformRole: PlatformRole;
  jti: string;
}

export async function signAccessToken(
  payload: Omit<AccessTokenPayload, 'jti'>,
  secret: string,
  ttlSec: number,
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    orgId: payload.orgId,
    role: payload.role,
    deptId: payload.deptId,
    zoneId: payload.zoneId,
    platformRole: payload.platformRole,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${ttlSec}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenPayload | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string' || typeof payload.jti !== 'string') return null;
    return {
      sub: payload.sub,
      orgId: typeof payload.orgId === 'string' ? payload.orgId : null,
      role: (payload.role as OrgRole | null) ?? null,
      deptId: typeof payload.deptId === 'string' ? payload.deptId : null,
      zoneId: typeof payload.zoneId === 'string' ? payload.zoneId : null,
      platformRole: payload.platformRole === 'platform_admin' ? 'platform_admin' : 'none',
      jti: payload.jti,
    };
  } catch {
    return null;
  }
}
