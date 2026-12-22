import type { S3Client } from '@aws-sdk/client-s3';
import type { Redis } from 'ioredis';
import type { AppEnv } from '@civicops/config';
import {
  ERROR_CODES,
  decodeCursor,
  encodeCursor,
  uuidSchema,
  type SeqCursor,
  type TimeCursor,
} from '@civicops/contracts';
import type { DbClient } from '../db/client.js';
import type { createAuthHooks } from '../plugins/auth.js';
import { AppError } from './errors.js';

export interface ModuleDeps {
  db: DbClient;
  env: AppEnv;
  redis: Redis;
  s3: S3Client;
  auth: ReturnType<typeof createAuthHooks>;
}

export function parseUuidParam(raw: unknown, label = 'id'): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, `Invalid ${label}.`);
  }
  return parsed.data;
}

export function parseTimeCursor(raw: string | undefined): TimeCursor | null {
  if (!raw) return null;
  const decoded = decodeCursor<TimeCursor>(raw);
  if (!decoded || typeof decoded.t !== 'string' || typeof decoded.id !== 'string') {
    throw new AppError(400, ERROR_CODES.INVALID_CURSOR, 'Malformed pagination cursor.');
  }
  const date = new Date(decoded.t);
  if (Number.isNaN(date.getTime()) || !uuidSchema.safeParse(decoded.id).success) {
    throw new AppError(400, ERROR_CODES.INVALID_CURSOR, 'Malformed pagination cursor.');
  }
  return decoded;
}

export function parseSeqCursor(raw: string | undefined): SeqCursor | null {
  if (!raw) return null;
  const decoded = decodeCursor<SeqCursor>(raw);
  if (!decoded || typeof decoded.seq !== 'number') {
    throw new AppError(400, ERROR_CODES.INVALID_CURSOR, 'Malformed pagination cursor.');
  }
  return decoded;
}

export function buildTimePage<T extends { id: string; createdAt: Date | string }>(
  rows: T[],
  limit: number,
): { data: T[]; page: { nextCursor: string | null; hasMore: boolean; limit: number } } {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          v: 1,
          t: last.createdAt instanceof Date ? last.createdAt.toISOString() : last.createdAt,
          id: last.id,
        })
      : null;
  return {
    data: slice,
    page: { nextCursor, hasMore, limit },
  };
}

export function buildSeqPage<T extends { seq: number }>(
  rows: T[],
  limit: number,
): { data: T[]; page: { nextCursor: string | null; hasMore: boolean; limit: number } } {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          v: 1,
          seq: last.seq,
        })
      : null;
  return {
    data: slice,
    page: { nextCursor, hasMore, limit },
  };
}
