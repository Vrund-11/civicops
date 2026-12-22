import type { FastifyReply, FastifyRequest } from 'fastify';
import { COOKIES } from '@civicops/config';
import type { OrgRole, PlatformRole } from '@civicops/contracts';
import { ERROR_CODES } from '@civicops/contracts';
import { verifyAccessToken } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

export interface AuthActor {
  userId: string;
  orgId: string | null;
  role: OrgRole | null;
  deptId: string | null;
  zoneId: string | null;
  platformRole: PlatformRole;
  jti: string;
  exp?: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor: AuthActor | null;
  }
}

export function createAuthHooks(jwtSecret: string, appOrigin: string) {
  async function attachActor(req: FastifyRequest): Promise<void> {
    const token = req.cookies?.[COOKIES.ACCESS];
    if (!token) {
      req.actor = null;
      return;
    }
    const payload = await verifyAccessToken(token, jwtSecret);
    if (!payload) {
      req.actor = null;
      return;
    }
    req.actor = {
      userId: payload.sub,
      orgId: payload.orgId,
      role: payload.role,
      deptId: payload.deptId,
      zoneId: payload.zoneId,
      platformRole: payload.platformRole,
      jti: payload.jti,
      exp: payload.exp,
    };
  }

  async function requireAuth(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (!req.actor) {
      await attachActor(req);
    }
    if (!req.actor) {
      throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Authentication required.');
    }
  }

  function requireRoles(...allowed: OrgRole[]) {
    return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
      await requireAuth(req, reply);
      const actor = req.actor!;
      if (!actor.orgId || !actor.role || !allowed.includes(actor.role)) {
        throw new AppError(
          403,
          ERROR_CODES.FORBIDDEN,
          'You do not have permission for this action.',
        );
      }
    };
  }

  async function requirePlatformAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    await requireAuth(req, reply);
    if (req.actor!.platformRole !== 'platform_admin') {
      throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Platform admin access required.');
    }
  }

  async function verifyCsrfOrigin(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

    const origin = req.headers.origin;
    const hasAuthCookie = Boolean(req.cookies?.[COOKIES.ACCESS] || req.cookies?.[COOKIES.REFRESH]);

    if (origin && origin !== appOrigin) {
      throw new AppError(403, ERROR_CODES.CSRF_REJECTED, 'Invalid request origin.');
    }
    if (hasAuthCookie && origin !== appOrigin) {
      throw new AppError(403, ERROR_CODES.CSRF_REJECTED, 'Missing or invalid Origin header.');
    }
  }

  return {
    attachActor,
    requireAuth,
    requireRoles,
    requirePlatformAdmin,
    verifyCsrfOrigin,
  };
}

/**
 * Anti-enumeration tenant check: returns 404 NOT_FOUND for cross-tenant resource IDs.
 * Platform admins may pass allowPlatformAdmin=true on explicit audited routes.
 */
export function assertTenantScope(
  actor: AuthActor,
  resourceOrgId: string,
  options?: { allowPlatformAdmin?: boolean },
): void {
  if (options?.allowPlatformAdmin && actor.platformRole === 'platform_admin') {
    return;
  }
  if (!actor.orgId || actor.orgId !== resourceOrgId) {
    throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Resource not found.');
  }
}

export function assertSameTenantPermission(condition: boolean, message?: string): void {
  if (!condition) {
    throw new AppError(
      403,
      ERROR_CODES.FORBIDDEN,
      message ?? 'You do not have permission for this resource.',
    );
  }
}
