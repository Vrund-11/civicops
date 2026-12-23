import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { S3Client } from '@aws-sdk/client-s3';
import { ZodError } from 'zod';
import type { AppEnv } from '@civicops/config';
import { ERROR_CODES } from '@civicops/contracts';
import type { DbClient } from './db/client.js';
import { AppError } from './lib/errors.js';
import { pingRedis } from './lib/redis.js';
import { pingS3 } from './lib/s3.js';
import { createAuthHooks } from './plugins/auth.js';
import { registerAuthRoutes } from './modules/auth/routes.js';

export interface AppDeps {
  env: AppEnv;
  db: DbClient;
  redis: Redis;
  s3: S3Client;
  registerCoreModules?: (
    api: FastifyInstance,
    ctx: { db: DbClient; env: AppEnv; redis: Redis; s3: S3Client; auth: ReturnType<typeof createAuthHooks> },
  ) => Promise<void>;
}

const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

const REDACT_FIELDS = [
  'password',
  'passwordHash',
  'token',
  'tokenHash',
  'refreshToken',
  'inviteToken',
  'secret',
  'email',
  'phone',
  'fullName',
  'DATABASE_URL',
  'JWT_ACCESS_SECRET',
  'S3_SECRET_KEY',
  'SMTP_PASS',
];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env, db, redis, s3 } = deps;

  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    logger: {
      level: env.LOG_LEVEL,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          ...REDACT_FIELDS,
          ...REDACT_FIELDS.map((f) => `*.${f}`),
          ...REDACT_FIELDS.map((f) => `*.*.${f}`),
        ],
        censor: '[REDACTED]',
      },
    },
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      if (typeof incoming === 'string' && REQUEST_ID_RE.test(incoming)) {
        return incoming;
      }
      return `req-${randomUUID()}`;
    },
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('actor', null);

  await app.register(helmet, {
    contentSecurityPolicy:
      env.NODE_ENV === 'production'
        ? {
            directives: {
              defaultSrc: ["'self'"],
              imgSrc: [
                "'self'",
                'data:',
                'https://tile.openstreetmap.org',
                'https://tile.openstreetmap.de',
                env.S3_PUBLIC_ENDPOINT,
              ],
              connectSrc: ["'self'", env.S3_PUBLIC_ENDPOINT],
            },
          }
        : false,
    hsts: env.NODE_ENV === 'production',
  });

  await app.register(cors, {
    origin: env.APP_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  await app.register(cookie);

  const redisOnline = await pingRedis(redis, 500);
  const rateLimitNamespace =
    env.NODE_ENV === 'test' ? `civicops:rl:${randomUUID()}:` : 'civicops:rl:';
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX_GLOBAL,
    timeWindow: '1 minute',
    ...(redisOnline ? { redis, nameSpace: rateLimitNamespace, skipOnError: true } : {}),
    errorResponseBuilder: (_req, context) =>
      new AppError(
        context.statusCode,
        ERROR_CODES.RATE_LIMITED,
        `Rate limit exceeded. Retry in ${context.after}.`,
      ),
  });

  await app.register(multipart, {
    limits: {
      fileSize: env.MAX_UPLOAD_BYTES,
      files: 1,
    },
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'CivicOps API',
        version: '1.0.0',
        description: 'Civic issue reporting, triage, dispatch, and verification API.',
      },
    },
    transform: jsonSchemaTransform,
  });

  if (env.NODE_ENV !== 'production') {
    await app.register(swaggerUi, {
      routePrefix: '/docs',
    });
  }

  const auth = createAuthHooks(env.JWT_ACCESS_SECRET, env.APP_ORIGIN);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Request-Id', req.id);
  });

  app.addHook('preValidation', async (req, reply) => {
    await auth.attachActor(req);
    await auth.verifyCsrfOrigin(req, reply);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
        requestId: req.id,
      });
    }

    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Request validation failed.',
          details: { issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
        },
        requestId: req.id,
      });
    }

    const fastifyErr = err as { statusCode?: number; validation?: unknown; message?: string };
    if (fastifyErr.validation) {
      return reply.status(400).send({
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: fastifyErr.message ?? 'Request validation failed.',
        },
        requestId: req.id,
      });
    }

    if (fastifyErr.statusCode && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      return reply.status(fastifyErr.statusCode).send({
        error: {
          code:
            fastifyErr.statusCode === 429
              ? ERROR_CODES.RATE_LIMITED
              : fastifyErr.statusCode === 413
                ? ERROR_CODES.PAYLOAD_TOO_LARGE
                : ERROR_CODES.VALIDATION_ERROR,
          message: fastifyErr.message ?? 'Bad request.',
        },
        requestId: req.id,
      });
    }

    req.log.error({ err }, 'unhandled request error');
    return reply.status(500).send({
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'An unexpected error occurred.',
      },
      requestId: req.id,
    });
  });

  app.setNotFoundHandler((req, reply) => {
    return reply.status(404).send({
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: 'Route not found.',
      },
      requestId: req.id,
    });
  });

  await app.register(
    async (api) => {
      api.get('/health', async () => ({
        status: 'ok' as const,
        uptimeSec: Math.round(process.uptime()),
      }));

      api.get('/ready', async (_req, reply) => {
        const [pgOk, redisOk, minioOk] = await Promise.all([
          Promise.race([
            db
              .execute(sql`SELECT 1`)
              .then(() => true)
              .catch(() => false),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
          ]),
          pingRedis(redis, 1000),
          pingS3(s3, env.S3_BUCKET, 2000),
        ]);

        const status = !pgOk ? 'unavailable' : !redisOk || !minioOk ? 'degraded' : 'ok';
        return reply.status(pgOk ? 200 : 503).send({
          status,
          checks: {
            postgres: pgOk ? 'ok' : 'down',
            redis: redisOk ? 'ok' : 'down',
            minio: minioOk ? 'ok' : 'down',
          },
        });
      });

      await registerAuthRoutes(api, { db, env, auth });

      if (deps.registerCoreModules) {
        await deps.registerCoreModules(api, { db, env, redis, s3, auth });
      }
    },
    { prefix: '/api/v1' },
  );

  return app;
}
