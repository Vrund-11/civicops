import { randomUUID } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Pool } from 'pg';
import type { Logger } from 'pino';

export interface NotificationPrefs {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  eventTypes: Record<string, boolean>;
}

export const DEFAULT_EVENT_PREFS: Readonly<Record<string, boolean>> = {
  'report.created': true,
  'report.triaged': true,
  'assignment.created': true,
  'report.in_progress': false,
  'report.resolved_pending_verification': true,
  'report.verified': true,
  'report.reopened': true,
  'sla.escalated': true,
};

export function isChannelAllowedByPrefs(
  prefs: NotificationPrefs | null,
  eventType: string,
  channel: 'in_app' | 'email',
): boolean {
  if (!prefs) {
    return DEFAULT_EVENT_PREFS[eventType] ?? true;
  }
  const channelEnabled = channel === 'in_app' ? prefs.inAppEnabled : prefs.emailEnabled;
  if (!channelEnabled) return false;
  if (Object.prototype.hasOwnProperty.call(prefs.eventTypes, eventType)) {
    return prefs.eventTypes[eventType] !== false;
  }
  return DEFAULT_EVENT_PREFS[eventType] ?? true;
}

export interface SmtpConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
}

export function createSmtpTransporter(cfg: SmtpConfig): Transporter {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass ?? '' } : undefined,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
  });
}

export interface NotificationJobPayload {
  outboxId: string;
  organisationId: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
  reportId?: string | null;
  recipientUserIds?: string[];
  recipientUserId?: string;
  title?: string;
  body?: string;
  payload?: Record<string, unknown>;
}

export interface NotificationDeps {
  pool: Pool;
  transporter: Transporter;
  smtpFrom: string;
  appOrigin?: string;
  logger: Logger;
}

interface UserPrefRow {
  user_id: string;
  email: string;
  in_app_enabled: boolean | null;
  email_enabled: boolean | null;
  event_types_json: Record<string, boolean> | null;
}

interface NotificationStateRow {
  id: string;
  delivery_status: string;
}

export function buildCopy(
  job: NotificationJobPayload,
  appOrigin = 'http://localhost:5173',
): { title: string; body: string } {
  const reportNumber =
    typeof job.payload?.reportNumber === 'string' ? job.payload.reportNumber : undefined;
  const label = reportNumber ? `Report ${reportNumber}` : 'CivicOps Report';

  if (job.title && job.body) {
    return { title: job.title, body: job.body };
  }

  switch (job.eventType) {
    case 'report.created':
      return {
        title: job.title ?? `${label} submitted`,
        body: job.body ?? `A new civic report (${label}) has been submitted for triage.`,
      };
    case 'report.triaged':
      return {
        title: job.title ?? `${label} triaged`,
        body: job.body ?? `${label} has been triaged and prioritized.`,
      };
    case 'report.rejected':
      return {
        title: job.title ?? `${label} rejected`,
        body: job.body ?? `${label} was rejected during triage.`,
      };
    case 'report.cancelled':
      return {
        title: job.title ?? `${label} cancelled`,
        body: job.body ?? `${label} has been cancelled.`,
      };
    case 'assignment.created':
      return {
        title: job.title ?? `Assigned: ${label}`,
        body: job.body ?? `You have been assigned to handle ${label}.`,
      };
    case 'assignment.accepted':
      return {
        title: job.title ?? `Assignment accepted: ${label}`,
        body: job.body ?? `The assigned worker has accepted ${label}.`,
      };
    case 'assignment.reassignment_requested':
      return {
        title: job.title ?? `Reassignment requested: ${label}`,
        body: job.body ?? `The assigned worker requested reassignment for ${label}.`,
      };
    case 'report.in_progress':
      return {
        title: job.title ?? `${label} in progress`,
        body: job.body ?? `Work has started on ${label}.`,
      };
    case 'report.blocked':
      return {
        title: job.title ?? `${label} blocked`,
        body: job.body ?? `Work on ${label} is currently blocked and needs supervisor review.`,
      };
    case 'report.unblocked':
      return {
        title: job.title ?? `${label} unblocked`,
        body: job.body ?? `${label} has been unblocked and work can resume.`,
      };
    case 'report.resolved_pending_verification':
      return {
        title: job.title ?? `${label} awaiting verification`,
        body: job.body ?? `${label} was marked resolved and awaits supervisor verification.`,
      };
    case 'report.verified':
      return {
        title: job.title ?? `${label} verified`,
        body: job.body ?? `${label} has been verified complete.`,
      };
    case 'report.verification_rejected':
      return {
        title: job.title ?? `Verification rejected: ${label}`,
        body:
          job.body ??
          `Verification for ${label} was rejected. Please review the feedback and re-work.`,
      };
    case 'report.reopened':
      return {
        title: job.title ?? `${label} reopened`,
        body: job.body ?? `${label} has been reopened for follow-up.`,
      };
    case 'sla.escalated':
      return {
        title: job.title ?? `SLA escalated: ${label}`,
        body: job.body ?? `${label} exceeded its SLA target and requires immediate attention.`,
      };
    case 'report.merged':
      return {
        title: job.title ?? `${label} merged`,
        body: job.body ?? `${label} was merged into a canonical report.`,
      };
    case 'invitation.created': {
      const role = typeof job.payload?.role === 'string' ? job.payload.role : 'member';
      const token = typeof job.payload?.token === 'string' ? job.payload.token : undefined;
      const origin = appOrigin.replace(/\/+$/, '');
      const inviteLink = token ? `${origin}/invite/${encodeURIComponent(token)}` : undefined;
      return {
        title: job.title ?? 'You have been invited to CivicOps',
        body:
          job.body ??
          (inviteLink
            ? `You have been invited to join CivicOps as ${role}. Accept your invitation: ${inviteLink}`
            : `You have been invited to join CivicOps as ${role}.`),
      };
    }
    default:
      return {
        title: job.title ?? `${label} updated`,
        body: job.body ?? `${label} emitted event ${job.eventType}.`,
      };
  }
}

export async function resolveRecipients(pool: Pool, job: NotificationJobPayload): Promise<string[]> {
  const explicit = new Set<string>();
  if (Array.isArray(job.recipientUserIds)) {
    for (const id of job.recipientUserIds) {
      if (typeof id === 'string' && id.length > 0) explicit.add(id);
    }
  }
  if (typeof job.recipientUserId === 'string' && job.recipientUserId.length > 0) {
    explicit.add(job.recipientUserId);
  }
  if (Array.isArray(job.payload?.recipientUserIds)) {
    for (const id of job.payload.recipientUserIds) {
      if (typeof id === 'string' && id.length > 0) explicit.add(id);
    }
  }
  if (
    typeof job.payload?.workerId === 'string' &&
    job.payload.workerId.length > 0 &&
    (job.eventType === 'assignment.created' || job.eventType === 'report.verification_rejected')
  ) {
    explicit.add(job.payload.workerId);
  }
  if (explicit.size > 0) {
    return Array.from(explicit);
  }

  const reportId =
    job.reportId ?? (job.aggregateType === 'report' ? job.aggregateId : null) ?? null;
  if (!reportId) return [];

  const repRes = await pool.query<{ reporter_id: string; department_id: string | null }>(
    `SELECT reporter_id, department_id
     FROM reports
     WHERE id = $1 AND organisation_id = $2 AND deleted_at IS NULL`,
    [reportId, job.organisationId],
  );
  const report = repRes.rows[0];
  if (!report) return [];

  const staffEvents = new Set([
    'sla.escalated',
    'report.created',
    'report.reopened',
    'assignment.reassignment_requested',
    'report.blocked',
    'report.unblocked',
    'assignment.accepted',
  ]);

  if (staffEvents.has(job.eventType)) {
    const staffRes = await pool.query<{ user_id: string }>(
      `SELECT m.user_id
       FROM memberships m
       WHERE m.organisation_id = $1
         AND m.status = 'active'
         AND m.deleted_at IS NULL
         AND m.role IN ('supervisor', 'officer', 'org_admin')
         AND ($2::uuid IS NULL OR m.department_id = $2::uuid OR m.role IN ('supervisor', 'org_admin'))`,
      [job.organisationId, report.department_id],
    );
    for (const row of staffRes.rows) explicit.add(row.user_id);
  } else if (job.eventType === 'report.verification_rejected') {
    const assignRes = await pool.query<{ worker_id: string }>(
      `SELECT worker_id
       FROM assignments
       WHERE report_id = $1 AND organisation_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [reportId, job.organisationId],
    );
    if (assignRes.rows[0]?.worker_id) {
      explicit.add(assignRes.rows[0].worker_id);
    }
  } else if (job.eventType === 'report.resolved_pending_verification') {
    const supRes = await pool.query<{ user_id: string }>(
      `SELECT m.user_id
       FROM memberships m
       WHERE m.organisation_id = $1
         AND m.status = 'active'
         AND m.deleted_at IS NULL
         AND m.role IN ('supervisor', 'org_admin')`,
      [job.organisationId],
    );
    for (const row of supRes.rows) explicit.add(row.user_id);
    explicit.add(report.reporter_id);
  } else {
    explicit.add(report.reporter_id);
  }

  return Array.from(explicit);
}

export async function handleNotificationJob(
  job: NotificationJobPayload,
  deps: NotificationDeps,
): Promise<{ processed: number; emailsSent: number; skippedPref: number }> {
  if (job.eventType === 'invitation.created') {
    const email = typeof job.payload?.email === 'string' ? job.payload.email.trim() : '';
    const token = typeof job.payload?.token === 'string' ? job.payload.token.trim() : '';
    if (!email || !token) {
      throw new UnrecoverableError(
        'Malformed invitation.created payload: missing email or token',
      );
    }
    const copy = buildCopy(job, deps.appOrigin);
    await deps.transporter.sendMail({
      from: deps.smtpFrom,
      to: email,
      subject: copy.title,
      text: copy.body,
    });
    deps.logger.info(
      { outboxId: job.outboxId, organisationId: job.organisationId },
      'invitation email dispatched',
    );
    return { processed: 1, emailsSent: 1, skippedPref: 0 };
  }

  const recipientIds = await resolveRecipients(deps.pool, job);
  if (recipientIds.length === 0) {
    deps.logger.debug(
      { outboxId: job.outboxId, eventType: job.eventType },
      'notification skipped: no recipients resolved',
    );
    return { processed: 0, emailsSent: 0, skippedPref: 0 };
  }

  const reportId =
    job.reportId ?? (job.aggregateType === 'report' ? job.aggregateId : null) ?? null;
  const copy = buildCopy(job, deps.appOrigin);
  const payloadJson = JSON.stringify(job.payload ?? {});

  const userRes = await deps.pool.query<UserPrefRow>(
    `SELECT u.id AS user_id, u.email,
            p.in_app_enabled, p.email_enabled, p.event_types_json
     FROM users u
     INNER JOIN memberships m
       ON m.user_id = u.id
      AND m.organisation_id = $1
      AND m.status = 'active'
      AND m.deleted_at IS NULL
     LEFT JOIN user_notification_preferences p
       ON p.organisation_id = $1 AND p.user_id = u.id
     WHERE u.id = ANY($2::uuid[]) AND u.deleted_at IS NULL`,
    [job.organisationId, recipientIds],
  );

  let emailsSent = 0;
  let skippedPref = 0;
  let firstSmtpError: unknown = null;

  for (const row of userRes.rows) {
    const prefs: NotificationPrefs | null =
      row.in_app_enabled !== null && row.email_enabled !== null
        ? {
            inAppEnabled: row.in_app_enabled,
            emailEnabled: row.email_enabled,
            eventTypes: row.event_types_json ?? {},
          }
        : null;

    // 1. In-app notification (idempotent via uq_notifications_dedup)
    const inAppAllowed = isChannelAllowedByPrefs(prefs, job.eventType, 'in_app');
    await deps.pool.query(
      `INSERT INTO notifications (
         id, organisation_id, user_id, report_id, source_event_id,
         channel, type, title, body, payload_json, delivery_status
       ) VALUES ($1, $2, $3, $4, $5, 'in_app', $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (source_event_id, user_id, channel)
         WHERE source_event_id IS NOT NULL
       DO NOTHING`,
      [
        randomUUID(),
        job.organisationId,
        row.user_id,
        reportId,
        job.outboxId,
        job.eventType,
        copy.title,
        copy.body,
        payloadJson,
        inAppAllowed ? 'sent' : 'skipped_pref',
      ],
    );
    if (!inAppAllowed) skippedPref += 1;

    // 2. Email notification (check prefs + SMTP retryable error)
    const emailAllowed = isChannelAllowedByPrefs(prefs, job.eventType, 'email');
    const initialEmailStatus = emailAllowed ? 'pending' : 'skipped_pref';

    const insertEmail = await deps.pool.query<NotificationStateRow>(
      `INSERT INTO notifications (
         id, organisation_id, user_id, report_id, source_event_id,
         channel, type, title, body, payload_json, delivery_status
       ) VALUES ($1, $2, $3, $4, $5, 'email', $6, $7, $8, $9::jsonb, $10)
       ON CONFLICT (source_event_id, user_id, channel)
         WHERE source_event_id IS NOT NULL
       DO NOTHING
       RETURNING id, delivery_status`,
      [
        randomUUID(),
        job.organisationId,
        row.user_id,
        reportId,
        job.outboxId,
        job.eventType,
        copy.title,
        copy.body,
        payloadJson,
        initialEmailStatus,
      ],
    );

    let emailRow = insertEmail.rows[0];
    if (!emailRow) {
      const existing = await deps.pool.query<NotificationStateRow>(
        `SELECT id, delivery_status
         FROM notifications
         WHERE source_event_id = $1 AND user_id = $2 AND channel = 'email'`,
        [job.outboxId, row.user_id],
      );
      emailRow = existing.rows[0];
    }

    if (!emailRow) continue;

    if (!emailAllowed) {
      if (emailRow.delivery_status !== 'skipped_pref' && emailRow.delivery_status !== 'sent') {
        await deps.pool.query(
          `UPDATE notifications SET delivery_status = 'skipped_pref' WHERE id = $1`,
          [emailRow.id],
        );
      }
      skippedPref += 1;
      continue;
    }

    if (emailRow.delivery_status === 'sent' || emailRow.delivery_status === 'skipped_pref') {
      continue;
    }

    try {
      await deps.transporter.sendMail({
        from: deps.smtpFrom,
        to: row.email,
        subject: copy.title,
        text: copy.body,
      });
      await deps.pool.query(`UPDATE notifications SET delivery_status = 'sent' WHERE id = $1`, [
        emailRow.id,
      ]);
      emailsSent += 1;
    } catch (err) {
      await deps.pool.query(`UPDATE notifications SET delivery_status = 'failed' WHERE id = $1`, [
        emailRow.id,
      ]);
      deps.logger.warn(
        {
          outboxId: job.outboxId,
          notificationId: emailRow.id,
          userId: row.user_id,
          eventType: job.eventType,
          error: err instanceof Error ? err.message : String(err),
        },
        'smtp delivery failed; marking retryable error for BullMQ backoff',
      );
      if (firstSmtpError === null) {
        firstSmtpError = err;
      }
    }
  }

  if (firstSmtpError !== null) {
    throw firstSmtpError instanceof Error
      ? firstSmtpError
      : new Error(`SMTP delivery failed: ${String(firstSmtpError)}`);
  }

  return { processed: userRes.rows.length, emailsSent, skippedPref };
}
