import pino, { type Logger } from 'pino';

export const REDACT_PATHS = [
  'email',
  'phone',
  'fullName',
  'password',
  'passwordHash',
  'password_hash',
  'secret',
  'token',
  'tokenHash',
  'token_hash',
  'inviteToken',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
  'set-cookie',
  'smtpPass',
  'SMTP_PASS',
  'S3_SECRET_KEY',
  'DATABASE_URL',
  'JWT_ACCESS_SECRET',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.email',
  '*.phone',
  '*.fullName',
  '*.password',
  '*.passwordHash',
  '*.password_hash',
  '*.secret',
  '*.token',
  '*.tokenHash',
  '*.token_hash',
  '*.inviteToken',
  '*.authorization',
  '*.cookie',
  '*.*.fullName',
  '*.*.secret',
];

export function createLogger(level = 'info'): Logger {
  return pino({
    name: 'civicops-worker',
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
  });
}
