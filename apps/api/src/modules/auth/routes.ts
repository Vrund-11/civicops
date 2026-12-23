import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { COOKIES, type AppEnv } from '@civicops/config';
import {
  ERROR_CODES,
  acceptInvitationSchema,
  loginSchema,
  registerSchema,
  switchOrganisationSchema,
  type OrgRole,
  type PlatformRole,
} from '@civicops/contracts';
import type { DbClient } from '../../db/client.js';
import {
  DEFAULT_ORG_SETTINGS,
  invitations,
  memberships,
  organisations,
  refreshSessions,
  users,
  workerProfiles,
} from '../../db/schema/index.js';
import {
  generateOpaqueToken,
  hashPassword,
  maskIpPrefix,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from '../../lib/crypto.js';
import { AppError, isPgErrorCode } from '../../lib/errors.js';
import type { createAuthHooks } from '../../plugins/auth.js';

interface AuthRouteDeps {
  db: DbClient;
  env: AppEnv;
  auth: ReturnType<typeof createAuthHooks>;
}

function setAuthCookies(
  reply: FastifyReply,
  env: AppEnv,
  accessToken: string,
  refreshToken: string,
): void {
  reply.setCookie(COOKIES.ACCESS, accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    path: '/api/v1',
    maxAge: env.JWT_ACCESS_TTL_SEC,
  });
  reply.setCookie(COOKIES.REFRESH, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE,
    path: '/api/v1/auth',
    maxAge: env.REFRESH_TTL_DAYS * 86400,
  });
}

function clearAuthCookies(reply: FastifyReply, env: AppEnv): void {
  reply.clearCookie(COOKIES.ACCESS, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/api/v1',
    secure: env.COOKIE_SECURE,
  });
  reply.clearCookie(COOKIES.REFRESH, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/api/v1/auth',
    secure: env.COOKIE_SECURE,
  });
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  { db, env, auth }: AuthRouteDeps,
): Promise<void> {
  const authRateLimit = {
    config: { rateLimit: { max: env.RATE_LIMIT_MAX_AUTH, timeWindow: '1 minute' } },
  };
  let dummyHashPromise: Promise<string> | null = null;
  const getDummyHash = () => {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword(randomUUID());
    }
    return dummyHashPromise;
  };

  app.post('/auth/register', authRateLimit, async (req, reply) => {
    const body = registerSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();
    const passwordHash = await hashPassword(body.password);

    const orgId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const refreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.REFRESH_TTL_DAYS * 86400 * 1000);

    try {
      await db.transaction(async (tx) => {
        await tx.insert(organisations).values({
          id: orgId,
          name: body.organisationName.trim(),
          slug: body.organisationSlug,
          timezone: 'UTC',
          status: 'active',
          settingsJson: DEFAULT_ORG_SETTINGS,
        });

        await tx.insert(users).values({
          id: userId,
          email,
          passwordHash,
          fullName: body.fullName.trim(),
          phone: body.phone ?? null,
          platformRole: 'none',
          status: 'active',
          lastLoginAt: new Date(),
        });

        await tx.insert(memberships).values({
          id: membershipId,
          organisationId: orgId,
          userId,
          role: 'org_admin',
          status: 'active',
        });

        await tx.insert(refreshSessions).values({
          id: sessionId,
          userId,
          organisationId: orgId,
          familyId,
          tokenHash: sha256Hex(refreshToken),
          userAgentHash: req.headers['user-agent']
            ? sha256Hex(req.headers['user-agent']).slice(0, 32)
            : null,
          ipPrefix: maskIpPrefix(req.ip),
          expiresAt,
        });
      });
    } catch (err) {
      if (isPgErrorCode(err, '23505')) {
        const msg = String((err as { cause?: { constraint?: string } }).cause?.constraint ?? '');
        if (msg.includes('slug')) {
          throw new AppError(409, ERROR_CODES.DUPLICATE_SLUG, 'Organisation slug already exists.');
        }
        throw new AppError(409, ERROR_CODES.DUPLICATE_EMAIL, 'Email address is already registered.');
      }
      throw err;
    }

    const accessToken = await signAccessToken(
      {
        sub: userId,
        orgId,
        role: 'org_admin',
        deptId: null,
        zoneId: null,
        platformRole: 'none',
      },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL_SEC,
    );
    setAuthCookies(reply, env, accessToken, refreshToken);

    return reply.status(201).send({
      user: {
        id: userId,
        email,
        fullName: body.fullName.trim(),
        phone: body.phone ?? null,
        platformRole: 'none',
        status: 'active',
      },
      organisation: {
        id: orgId,
        name: body.organisationName.trim(),
        slug: body.organisationSlug,
        timezone: 'UTC',
        status: 'active',
      },
      membership: {
        id: membershipId,
        role: 'org_admin',
        departmentId: null,
        zoneId: null,
        status: 'active',
      },
    });
  });

  app.post('/auth/login', authRateLimit, async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deletedAt)))
      .limit(1);

    if (!user || user.status !== 'active') {
      await verifyPassword(await getDummyHash(), body.password);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Invalid email or password.');
    }

    const valid = await verifyPassword(user.passwordHash, body.password);
    if (!valid) {
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Invalid email or password.');
    }

    const membershipRows = await db
      .select({
        membership: memberships,
        organisation: organisations,
      })
      .from(memberships)
      .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
      .where(
        and(
          eq(memberships.userId, user.id),
          eq(memberships.status, 'active'),
          isNull(memberships.deletedAt),
          isNull(organisations.deletedAt),
          eq(organisations.status, 'active'),
        ),
      );

    let active = membershipRows[0] ?? null;
    if (body.organisationSlug) {
      active =
        membershipRows.find((r) => r.organisation.slug === body.organisationSlug) ?? null;
      if (!active) {
        throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Invalid email or password.');
      }
    }

    const orgId = active?.organisation.id ?? null;
    const role = (active?.membership.role as OrgRole | undefined) ?? null;
    const deptId = active?.membership.departmentId ?? null;
    const zoneId = active?.membership.zoneId ?? null;
    const platformRole = user.platformRole as PlatformRole;

    if (!orgId && platformRole !== 'platform_admin') {
      throw new AppError(403, ERROR_CODES.FORBIDDEN, 'No active organisation membership found.');
    }

    const refreshToken = generateOpaqueToken();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + env.REFRESH_TTL_DAYS * 86400 * 1000);

    await db.transaction(async (tx) => {
      await tx.insert(refreshSessions).values({
        id: sessionId,
        userId: user.id,
        organisationId: orgId,
        familyId,
        tokenHash: sha256Hex(refreshToken),
        userAgentHash: req.headers['user-agent']
          ? sha256Hex(req.headers['user-agent']).slice(0, 32)
          : null,
        ipPrefix: maskIpPrefix(req.ip),
        expiresAt,
      });
      await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    });

    const accessToken = await signAccessToken(
      { sub: user.id, orgId, role, deptId, zoneId, platformRole },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL_SEC,
    );
    setAuthCookies(reply, env, accessToken, refreshToken);

    return reply.send({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        platformRole,
        status: user.status,
      },
      organisation: active
        ? {
            id: active.organisation.id,
            name: active.organisation.name,
            slug: active.organisation.slug,
            timezone: active.organisation.timezone,
            status: active.organisation.status,
          }
        : null,
      membership: active
        ? {
            id: active.membership.id,
            role: active.membership.role,
            departmentId: active.membership.departmentId,
            zoneId: active.membership.zoneId,
            status: active.membership.status,
          }
        : null,
    });
  });

  app.post('/auth/refresh', authRateLimit, async (req, reply) => {
    const rawRefresh = req.cookies?.[COOKIES.REFRESH];
    if (!rawRefresh) {
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Refresh token required.');
    }

    const tokenHash = sha256Hex(rawRefresh);
    const [existing] = await db
      .select()
      .from(refreshSessions)
      .where(eq(refreshSessions.tokenHash, tokenHash))
      .limit(1);

    if (!existing) {
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Invalid refresh session.');
    }

    if (existing.revokedAt) {
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date(), revokedReason: 'reuse_detected' })
        .where(
          and(eq(refreshSessions.familyId, existing.familyId), isNull(refreshSessions.revokedAt)),
        );
      req.log.warn(
        { userId: existing.userId, familyId: existing.familyId },
        'refresh token reuse detected; revoked session family',
      );
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Session revoked due to token reuse.');
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date(), revokedReason: 'expired' })
        .where(eq(refreshSessions.id, existing.id));
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Refresh session expired.');
    }

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, existing.userId), isNull(users.deletedAt)))
      .limit(1);

    if (!user || user.status !== 'active') {
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date(), revokedReason: 'user_inactive' })
        .where(
          and(eq(refreshSessions.familyId, existing.familyId), isNull(refreshSessions.revokedAt)),
        );
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'User account is inactive.');
    }

    let orgId: string | null = existing.organisationId;
    let role: OrgRole | null = null;
    let deptId: string | null = null;
    let zoneId: string | null = null;

    if (existing.organisationId) {
      const [m] = await db
        .select({
          membership: memberships,
          organisation: organisations,
        })
        .from(memberships)
        .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
        .where(
          and(
            eq(memberships.userId, user.id),
            eq(memberships.organisationId, existing.organisationId),
            eq(memberships.status, 'active'),
            isNull(memberships.deletedAt),
            eq(organisations.status, 'active'),
            isNull(organisations.deletedAt),
          ),
        )
        .limit(1);

      if (!m) {
        await db
          .update(refreshSessions)
          .set({ revokedAt: new Date(), revokedReason: 'membership_inactive' })
          .where(
            and(eq(refreshSessions.familyId, existing.familyId), isNull(refreshSessions.revokedAt)),
          );
        clearAuthCookies(reply, env);
        throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Membership is no longer active.');
      }
      orgId = m.organisation.id;
      role = m.membership.role as OrgRole;
      deptId = m.membership.departmentId;
      zoneId = m.membership.zoneId;
    }

    const newSessionId = randomUUID();
    const newRefreshToken = generateOpaqueToken();
    const newExpiresAt = new Date(Date.now() + env.REFRESH_TTL_DAYS * 86400 * 1000);

    const rotated = await db.transaction(async (tx) => {
      await tx.insert(refreshSessions).values({
        id: newSessionId,
        userId: user.id,
        organisationId: orgId,
        familyId: existing.familyId,
        tokenHash: sha256Hex(newRefreshToken),
        userAgentHash: req.headers['user-agent']
          ? sha256Hex(req.headers['user-agent']).slice(0, 32)
          : null,
        ipPrefix: maskIpPrefix(req.ip),
        expiresAt: newExpiresAt,
      });

      const updated = await tx
        .update(refreshSessions)
        .set({
          revokedAt: new Date(),
          revokedReason: 'rotated',
          replacedById: newSessionId,
        })
        .where(and(eq(refreshSessions.id, existing.id), isNull(refreshSessions.revokedAt)))
        .returning({ id: refreshSessions.id });

      if (updated.length === 0) {
        await tx
          .update(refreshSessions)
          .set({ revokedAt: new Date(), revokedReason: 'reuse_detected' })
          .where(
            and(
              eq(refreshSessions.familyId, existing.familyId),
              isNull(refreshSessions.revokedAt),
            ),
          );
        return false;
      }
      return true;
    });

    if (!rotated) {
      clearAuthCookies(reply, env);
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Session revoked due to token reuse.');
    }

    const accessToken = await signAccessToken(
      {
        sub: user.id,
        orgId,
        role,
        deptId,
        zoneId,
        platformRole: user.platformRole as PlatformRole,
      },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL_SEC,
    );
    setAuthCookies(reply, env, accessToken, newRefreshToken);

    return reply.send({ ok: true });
  });

  app.post('/auth/logout', async (req, reply) => {
    const rawRefresh = req.cookies?.[COOKIES.REFRESH];
    if (rawRefresh) {
      const [session] = await db
        .select({ familyId: refreshSessions.familyId })
        .from(refreshSessions)
        .where(eq(refreshSessions.tokenHash, sha256Hex(rawRefresh)))
        .limit(1);
      if (session) {
        await db
          .update(refreshSessions)
          .set({ revokedAt: new Date(), revokedReason: 'logout' })
          .where(
            and(
              eq(refreshSessions.familyId, session.familyId),
              isNull(refreshSessions.revokedAt),
            ),
          );
      }
    }
    clearAuthCookies(reply, env);
    return reply.status(204).send();
  });

  app.get('/auth/me', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        platformRole: users.platformRole,
        status: users.status,
      })
      .from(users)
      .where(and(eq(users.id, actor.userId), isNull(users.deletedAt)))
      .limit(1);

    if (!user) {
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'User not found.');
    }

    let organisation = null;
    let membership = null;
    if (actor.orgId) {
      const [row] = await db
        .select({
          org: {
            id: organisations.id,
            name: organisations.name,
            slug: organisations.slug,
            timezone: organisations.timezone,
            status: organisations.status,
          },
          m: {
            id: memberships.id,
            role: memberships.role,
            departmentId: memberships.departmentId,
            zoneId: memberships.zoneId,
            status: memberships.status,
          },
        })
        .from(memberships)
        .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
        .where(
          and(
            eq(memberships.userId, actor.userId),
            eq(memberships.organisationId, actor.orgId),
            isNull(memberships.deletedAt),
          ),
        )
        .limit(1);
      organisation = row?.org ?? null;
      membership = row?.m ?? null;
    }

    return reply.send({ user, organisation, membership });
  });

  app.get('/auth/memberships', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    const rows = await db
      .select({
        membershipId: memberships.id,
        organisationId: organisations.id,
        organisationName: organisations.name,
        organisationSlug: organisations.slug,
        timezone: organisations.timezone,
        role: memberships.role,
        departmentId: memberships.departmentId,
        zoneId: memberships.zoneId,
      })
      .from(memberships)
      .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
      .where(
        and(
          eq(memberships.userId, actor.userId),
          eq(memberships.status, 'active'),
          isNull(memberships.deletedAt),
          eq(organisations.status, 'active'),
          isNull(organisations.deletedAt),
        ),
      );

    return reply.send({
      data: rows.map((r) => ({
        ...r,
        current: r.organisationId === actor.orgId,
      })),
    });
  });

  app.post('/auth/switch-organisation', { preHandler: [auth.requireAuth] }, async (req, reply) => {
    const actor = req.actor!;
    const body = switchOrganisationSchema.parse(req.body);

    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, actor.userId), isNull(users.deletedAt)))
      .limit(1);

    if (!user || user.status !== 'active') {
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'User account is inactive.');
    }

    const orgCondition = body.organisationId
      ? eq(organisations.id, body.organisationId)
      : eq(organisations.slug, body.organisationSlug!);

    const [target] = await db
      .select({
        membership: memberships,
        organisation: organisations,
      })
      .from(memberships)
      .innerJoin(organisations, eq(memberships.organisationId, organisations.id))
      .where(
        and(
          eq(memberships.userId, actor.userId),
          eq(memberships.status, 'active'),
          isNull(memberships.deletedAt),
          eq(organisations.status, 'active'),
          isNull(organisations.deletedAt),
          orgCondition,
        ),
      )
      .limit(1);

    if (!target) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Organisation membership not found.');
    }

    const refreshToken = generateOpaqueToken();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + env.REFRESH_TTL_DAYS * 86400 * 1000);

    await db.insert(refreshSessions).values({
      id: sessionId,
      userId: user.id,
      organisationId: target.organisation.id,
      familyId,
      tokenHash: sha256Hex(refreshToken),
      userAgentHash: req.headers['user-agent']
        ? sha256Hex(req.headers['user-agent']).slice(0, 32)
        : null,
      ipPrefix: maskIpPrefix(req.ip),
      expiresAt,
    });

    const accessToken = await signAccessToken(
      {
        sub: user.id,
        orgId: target.organisation.id,
        role: target.membership.role as OrgRole,
        deptId: target.membership.departmentId,
        zoneId: target.membership.zoneId,
        platformRole: user.platformRole as PlatformRole,
      },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL_SEC,
    );
    setAuthCookies(reply, env, accessToken, refreshToken);

    return reply.send({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        platformRole: user.platformRole as PlatformRole,
        status: user.status,
      },
      organisation: {
        id: target.organisation.id,
        name: target.organisation.name,
        slug: target.organisation.slug,
        timezone: target.organisation.timezone,
        status: target.organisation.status,
      },
      membership: {
        id: target.membership.id,
        role: target.membership.role,
        departmentId: target.membership.departmentId,
        zoneId: target.membership.zoneId,
        status: target.membership.status,
      },
    });
  });

  app.get('/auth/invitations/:token', authRateLimit, async (req, reply) => {
    const rawToken = String((req.params as { token?: string }).token ?? '');
    if (rawToken.length < 16 || rawToken.length > 256) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Invitation not found.');
    }
    const tokenHash = sha256Hex(rawToken);
    const [row] = await db
      .select({
        email: invitations.email,
        role: invitations.role,
        expiresAt: invitations.expiresAt,
        acceptedAt: invitations.acceptedAt,
        organisationName: organisations.name,
        organisationSlug: organisations.slug,
      })
      .from(invitations)
      .innerJoin(organisations, eq(invitations.organisationId, organisations.id))
      .where(and(eq(invitations.tokenHash, tokenHash), isNull(organisations.deletedAt)))
      .limit(1);

    if (!row) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Invitation not found.');
    }

    return reply.send({
      email: row.email,
      role: row.role,
      organisationName: row.organisationName,
      organisationSlug: row.organisationSlug,
      expiresAt: row.expiresAt.toISOString(),
      expired: row.expiresAt.getTime() <= Date.now(),
      accepted: row.acceptedAt !== null,
    });
  });

  app.post('/auth/invitations/accept', authRateLimit, async (req, reply) => {
    const body = acceptInvitationSchema.parse(req.body);
    const tokenHash = sha256Hex(body.token);

    const newUserId = randomUUID();
    const membershipId = randomUUID();
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const refreshToken = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.REFRESH_TTL_DAYS * 86400 * 1000);

    const accepted = await db.transaction(async (tx) => {
      const [invite] = await tx
        .select()
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash))
        .for('update');

      if (!invite || invite.expiresAt.getTime() <= Date.now()) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Invitation is invalid or expired.');
      }
      if (invite.acceptedAt !== null) {
        throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'Invitation has already been accepted.');
      }

      const email = invite.email.toLowerCase();
      const [existingUser] = await tx
        .select()
        .from(users)
        .where(and(eq(users.email, email), isNull(users.deletedAt)))
        .limit(1);

      let finalUserId: string = newUserId;
      if (existingUser) {
        if (existingUser.platformRole === 'platform_admin') {
          throw new AppError(
            403,
            ERROR_CODES.FORBIDDEN,
            'Platform admin accounts cannot accept organisation invitations.',
          );
        }
        const sessionMatches = req.actor?.userId === existingUser.id;
        if (!sessionMatches) {
          const passwordValid = await verifyPassword(existingUser.passwordHash, body.password);
          if (!passwordValid) {
            throw new AppError(
              401,
              ERROR_CODES.UNAUTHENTICATED,
              'Existing account must authenticate with current password or active session.',
            );
          }
        }
        finalUserId = existingUser.id;
      } else {
        const passwordHash = await hashPassword(body.password);
        await tx.insert(users).values({
          id: newUserId,
          email,
          passwordHash,
          fullName: body.fullName.trim(),
          phone: body.phone ?? null,
          platformRole: 'none',
          status: 'active',
        });
      }

      const [claimedInvite] = await tx
        .update(invitations)
        .set({ acceptedAt: new Date() })
        .where(and(eq(invitations.id, invite.id), isNull(invitations.acceptedAt)))
        .returning({ id: invitations.id });

      if (!claimedInvite) {
        throw new AppError(409, ERROR_CODES.INVALID_TRANSITION, 'Invitation has already been accepted.');
      }

      const [existingMembership] = await tx
        .select()
        .from(memberships)
        .where(
          and(
            eq(memberships.organisationId, invite.organisationId),
            eq(memberships.userId, finalUserId),
            isNull(memberships.deletedAt),
          ),
        )
        .limit(1);

      let finalMembershipId: string = membershipId;
      if (existingMembership) {
        finalMembershipId = existingMembership.id;
        await tx
          .update(memberships)
          .set({
            role: invite.role,
            departmentId: invite.departmentId,
            zoneId: invite.zoneId,
            status: 'active',
            updatedAt: new Date(),
          })
          .where(eq(memberships.id, existingMembership.id));
      } else {
        await tx.insert(memberships).values({
          id: membershipId,
          organisationId: invite.organisationId,
          userId: finalUserId,
          role: invite.role,
          departmentId: invite.departmentId,
          zoneId: invite.zoneId,
          status: 'active',
        });
      }

      if (invite.role === 'worker') {
        await tx
          .insert(workerProfiles)
          .values({
            membershipId: finalMembershipId,
            organisationId: invite.organisationId,
            skills: [],
            maxActiveTasks: 5,
            homeZoneId: invite.zoneId,
            available: true,
          })
          .onConflictDoNothing();
      }

      await tx.insert(refreshSessions).values({
        id: sessionId,
        userId: finalUserId,
        organisationId: invite.organisationId,
        familyId,
        tokenHash: sha256Hex(refreshToken),
        userAgentHash: req.headers['user-agent']
          ? sha256Hex(req.headers['user-agent']).slice(0, 32)
          : null,
        ipPrefix: maskIpPrefix(req.ip),
        expiresAt,
      });

      return { finalUserId, invite };
    });

    const accessToken = await signAccessToken(
      {
        sub: accepted.finalUserId,
        orgId: accepted.invite.organisationId,
        role: accepted.invite.role as OrgRole,
        deptId: accepted.invite.departmentId,
        zoneId: accepted.invite.zoneId,
        platformRole: 'none',
      },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL_SEC,
    );
    setAuthCookies(reply, env, accessToken, refreshToken);

    return reply.status(201).send({
      ok: true,
      userId: accepted.finalUserId,
      organisationId: accepted.invite.organisationId,
    });
  });
}
