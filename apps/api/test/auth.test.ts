import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { loadDotEnvFile, loadEnv } from '@civicops/config';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { createRedisClient } from '../src/lib/redis.js';
import { createS3Client } from '../src/lib/s3.js';
import { assertSameTenantPermission, assertTenantScope } from '../src/plugins/auth.js';
import { AppError } from '../src/lib/errors.js';
import { refreshSessions, memberships, organisations, users } from '../src/db/schema/index.js';
import { eq } from 'drizzle-orm';

loadDotEnvFile();
const env = loadEnv({
  ...process.env,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  COOKIE_SECURE: 'false',
  APP_ORIGIN: 'http://localhost:5173',
});

describe('tenant scope & permission helpers', () => {
  const actor = {
    userId: 'u-1',
    orgId: 'org-a',
    role: 'officer' as const,
    deptId: 'd-1',
    zoneId: null,
    platformRole: 'none' as const,
    jti: 'j-1',
  };

  it('throws 404 NOT_FOUND on cross-tenant access (anti-enumeration)', () => {
    expect(() => assertTenantScope(actor, 'org-b')).toThrow(AppError);
    try {
      assertTenantScope(actor, 'org-b');
    } catch (err) {
      const e = err as AppError;
      expect(e.statusCode).toBe(404);
      expect(e.code).toBe('NOT_FOUND');
    }
  });

  it('throws 403 FORBIDDEN on same-tenant unauthorized action', () => {
    try {
      assertSameTenantPermission(false, 'nope');
    } catch (err) {
      const e = err as AppError;
      expect(e.statusCode).toBe(403);
      expect(e.code).toBe('FORBIDDEN');
    }
  });

  it('allows platform_admin when explicitly opted in', () => {
    expect(() =>
      assertTenantScope({ ...actor, platformRole: 'platform_admin' }, 'org-b', {
        allowPlatformAdmin: true,
      }),
    ).not.toThrow();
  });
});

describe('health endpoint (no DB required)', () => {
  let app: FastifyInstance;
  let closePool: () => Promise<void>;
  let disconnectRedis: () => void;

  beforeAll(async () => {
    const { pool, db } = createDb(env.DATABASE_URL, 2);
    const redis = createRedisClient(env.REDIS_URL);
    const s3 = createS3Client(env);
    closePool = () => pool.end();
    disconnectRedis = () => redis.disconnect();
    app = await buildApp({ env, db, redis, s3 });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    disconnectRedis();
    await closePool();
  });

  it('returns 200 ok + X-Request-Id header on GET /api/v1/health', async () => {
    const res = await request(app.server).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns standard 404 envelope on unknown route', async () => {
    const res = await request(app.server).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.requestId).toBeTruthy();
  });
});

const pgReachable = await (async () => {
  const { pool, db } = createDb(env.DATABASE_URL, 1);
  try {
    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
})();

describe.skipIf(!pgReachable)('auth flows (live PostgreSQL)', () => {
  let app: FastifyInstance;
  let dbCtx: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  const testSlug = `test-org-${Date.now()}`;
  const testEmail = `admin-${Date.now()}@test.example`;

  beforeAll(async () => {
    dbCtx = createDb(env.DATABASE_URL, 4);
    redis = createRedisClient(env.REDIS_URL);
    const s3 = createS3Client(env);
    app = await buildApp({ env, db: dbCtx.db, redis, s3 });
    await app.ready();
  });

  afterAll(async () => {
    const [org] = await dbCtx.db
      .select({ id: organisations.id })
      .from(organisations)
      .where(eq(organisations.slug, testSlug))
      .limit(1);
    const [user] = await dbCtx.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, testEmail))
      .limit(1);
    if (user) {
      await dbCtx.db.delete(refreshSessions).where(eq(refreshSessions.userId, user.id));
      await dbCtx.db.delete(memberships).where(eq(memberships.userId, user.id));
      await dbCtx.db.delete(users).where(eq(users.id, user.id));
    }
    if (org) {
      await dbCtx.db.delete(organisations).where(eq(organisations.id, org.id));
    }
    await app.close();
    redis.disconnect();
    await dbCtx.pool.end();
  });

  function extractCookie(setCookie: string[] | string | undefined, name: string): string {
    const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    const match = list.find((c) => c.startsWith(`${name}=`));
    return match ? match.split(';')[0]! : '';
  }

  it('registers, authenticates, enforces CSRF origin, rotates refresh, detects reuse, logs out', async () => {
    const reg = await request(app.server).post('/api/v1/auth/register').send({
      organisationName: 'Test Civic Org',
      organisationSlug: testSlug,
      fullName: 'Test Admin',
      email: testEmail,
      password: 'StrongPassword123!',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.membership.role).toBe('org_admin');

    const access1 = extractCookie(reg.headers['set-cookie'], 'civicops_access');
    const refresh1 = extractCookie(reg.headers['set-cookie'], 'civicops_refresh');
    expect(access1).toBeTruthy();
    expect(refresh1).toBeTruthy();

    // GET /auth/me succeeds with cookie
    const me = await request(app.server).get('/api/v1/auth/me').set('Cookie', [access1]);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(testEmail);

    // CSRF rejection without Origin header on cookie-authenticated POST
    const csrfFail = await request(app.server).post('/api/v1/auth/refresh').set('Cookie', [refresh1]);
    expect(csrfFail.status).toBe(403);
    expect(csrfFail.body.error.code).toBe('CSRF_REJECTED');

    // Valid refresh rotates tokens
    const rot = await request(app.server)
      .post('/api/v1/auth/refresh')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [refresh1]);
    expect(rot.status).toBe(200);
    const refresh2 = extractCookie(rot.headers['set-cookie'], 'civicops_refresh');
    expect(refresh2).toBeTruthy();
    expect(refresh2).not.toBe(refresh1);

    // Reusing old refresh1 MUST fail with 401 and revoke entire family (so refresh2 also fails!)
    const reuse = await request(app.server)
      .post('/api/v1/auth/refresh')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [refresh1]);
    expect(reuse.status).toBe(401);

    const familyCheck = await request(app.server)
      .post('/api/v1/auth/refresh')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [refresh2]);
    expect(familyCheck.status).toBe(401);

    // Login again and logout
    const login = await request(app.server).post('/api/v1/auth/login').send({
      email: testEmail,
      password: 'StrongPassword123!',
    });
    expect(login.status).toBe(200);
    const refresh3 = extractCookie(login.headers['set-cookie'], 'civicops_refresh');

    const logout = await request(app.server)
      .post('/api/v1/auth/logout')
      .set('Origin', env.APP_ORIGIN)
      .set('Cookie', [refresh3]);
    expect(logout.status).toBe(204);
  });
});
