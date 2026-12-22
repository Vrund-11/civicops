import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { ERROR_CODES, canonicalJsonStringify } from '@civicops/contracts';
import type { DbClient } from '../db/client.js';
import { idempotencyKeys } from '../db/schema/index.js';
import { sha256Hex } from './crypto.js';
import { AppError, isPgErrorCode } from './errors.js';
import type { DbTx } from './audit.js';

export interface IdempotentResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

export async function withIdempotency<T>(
  db: DbClient,
  req: FastifyRequest,
  reply: FastifyReply,
  payloadForHash: unknown,
  handler: (tx: DbTx) => Promise<{ statusCode: number; body: T; afterCommit?: () => Promise<void> }>,
): Promise<IdempotentResult<T>> {
  const actor = req.actor;
  if (!actor || !actor.orgId) {
    throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, 'Authentication required.');
  }

  const rawKey = req.headers['idempotency-key'];
  if (!rawKey || typeof rawKey !== 'string' || rawKey.trim().length === 0) {
    throw new AppError(
      400,
      ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
      'Idempotency-Key header is required for this endpoint.',
    );
  }
  const key = rawKey.trim();
  if (key.length < 8 || key.length > 128) {
    throw new AppError(
      400,
      ERROR_CODES.VALIDATION_ERROR,
      'Idempotency-Key header must be between 8 and 128 characters.',
    );
  }

  const routeTemplate = req.routeOptions?.url ?? req.url.split('?')[0] ?? req.url;
  const method = req.method.toUpperCase();
  const requestHash = sha256Hex(canonicalJsonStringify(payloadForHash ?? null));
  const idempotencyId = randomUUID();
  const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);

  let reserved = false;
  try {
    await db.insert(idempotencyKeys).values({
      id: idempotencyId,
      organisationId: actor.orgId,
      key,
      actorId: actor.userId,
      method,
      path: routeTemplate,
      requestHash,
      status: 'in_progress',
      expiresAt,
    });
    reserved = true;
  } catch (err) {
    if (!isPgErrorCode(err, '23505')) throw err;

    const [existing] = await db
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.organisationId, actor.orgId),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.actorId, actor.userId),
          eq(idempotencyKeys.method, method),
          eq(idempotencyKeys.path, routeTemplate),
        ),
      )
      .limit(1);

    if (!existing) {
      reply.header('Retry-After', '1');
      throw new AppError(
        409,
        ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
        'A request with this Idempotency-Key is currently in progress.',
      );
    }

    if (existing.status === 'in_progress') {
      reply.header('Retry-After', '1');
      throw new AppError(
        409,
        ERROR_CODES.IDEMPOTENCY_IN_PROGRESS,
        'A request with this Idempotency-Key is currently in progress.',
      );
    }

    if (existing.requestHash !== requestHash) {
      throw new AppError(
        422,
        ERROR_CODES.IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
        'Idempotency-Key was already used with a different request payload.',
      );
    }

    reply.header('Idempotency-Replayed', 'true');
    return {
      statusCode: existing.responseStatus ?? 200,
      body: existing.responseJson as T,
      replayed: true,
    };
  }

  try {
    const result = await db.transaction(async (tx) => {
      const outcome = await handler(tx);
      await tx
        .update(idempotencyKeys)
        .set({
          status: 'completed',
          responseStatus: outcome.statusCode,
          responseJson: outcome.body as Record<string, unknown>,
        })
        .where(eq(idempotencyKeys.id, idempotencyId));
      return outcome;
    });

    if (result.afterCommit) {
      await result.afterCommit().catch(() => {
        // Post-commit hooks (e.g. Redis Pub/Sub) must not fail committed HTTP response.
      });
    }

    reply.header('Idempotency-Replayed', 'false');
    return {
      statusCode: result.statusCode,
      body: result.body,
      replayed: false,
    };
  } catch (err) {
    if (reserved) {
      await db
        .delete(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.id, idempotencyId),
            eq(idempotencyKeys.status, 'in_progress'),
          ),
        )
        .catch(() => {});
    }
    throw err;
  }
}
