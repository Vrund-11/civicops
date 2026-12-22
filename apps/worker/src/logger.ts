import pino, { type Logger } from 'pino';

export const REDACT_PATHS = [
  'email',
  'phone',
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'tokenHash',
  'token_hash',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
  'smtpPass',
  'SMTP_PASS',
  '*.email',
  '*.phone',
  '*.password',
  '*.passwordHash',
  '*.password_hash',
  '*.token',
  '*.tokenHash',
  '*.token_hash',
  '*.authorization',
  '*.cookie',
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
