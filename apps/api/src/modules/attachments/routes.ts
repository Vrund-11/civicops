import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { and, eq, isNull } from 'drizzle-orm';
import {
  ERROR_CODES,
  EVIDENCE_STAGE_ENUM,
  presignAttachmentSchema,
} from '@civicops/contracts';
import {
  assignments,
  reportAttachments,
  reports,
} from '../../db/schema/index.js';
import { getOrgSettings } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { canActorViewReport, isStaffActor } from '../../lib/projection.js';
import {
  MAX_UPLOAD_BYTES,
  extForMime,
  sanitizeFilename,
  verifyUploadBuffer,
} from '../../lib/upload-verify.js';
import { parseUuidParam, type ModuleDeps } from '../../lib/context.js';
import type { AuthActor } from '../../plugins/auth.js';

function createPublicS3Client(env: ModuleDeps['env'], internal: S3Client): S3Client {
  if (env.S3_PUBLIC_ENDPOINT === env.S3_ENDPOINT) {
    return internal;
  }
  return new S3Client({
    endpoint: env.S3_PUBLIC_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
  });
}

async function isAssignedWorker(
  db: ModuleDeps['db'],
  orgId: string,
  reportId: string,
  workerId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.organisationId, orgId),
        eq(assignments.reportId, reportId),
        eq(assignments.workerId, workerId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function assertCanUploadToReport(
  db: ModuleDeps['db'],
  actor: AuthActor,
  reportId: string,
): Promise<{ id: string; organisationId: string; reporterId: string }> {
  const orgId = actor.orgId!;
  const [report] = await db
    .select({
      id: reports.id,
      organisationId: reports.organisationId,
      reporterId: reports.reporterId,
    })
    .from(reports)
    .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
    .limit(1);

  if (!report) {
    throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Report not found.');
  }
  if (isStaffActor(actor) || report.reporterId === actor.userId) {
    return report;
  }
  if (actor.role === 'worker') {
    const assigned = await isAssignedWorker(db, orgId, reportId, actor.userId);
    if (assigned) return report;
  }
  throw new AppError(403, ERROR_CODES.FORBIDDEN, 'Not authorized to upload attachments to this report.');
}

async function streamToBuffer(body: unknown, maxBytes: number): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  const chunks: Buffer[] = [];
  let total = 0;
  const iterable = body as AsyncIterable<Uint8Array>;
  for await (const chunk of iterable) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new AppError(
        413,
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        `Uploaded file exceeds maximum allowed size of ${maxBytes} bytes.`,
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function registerAttachmentRoutes(
  app: FastifyInstance,
  { db, env, s3, auth }: ModuleDeps,
): Promise<void> {
  const publicS3 = createPublicS3Client(env, s3);

  app.post(
    '/reports/:reportId/attachments/presign',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const orgId = actor.orgId;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      await assertCanUploadToReport(db, actor, reportId);

      const body = presignAttachmentSchema.parse(req.body);
      if (body.sizeBytes > Math.min(MAX_UPLOAD_BYTES, env.MAX_UPLOAD_BYTES)) {
        throw new AppError(
          413,
          ERROR_CODES.PAYLOAD_TOO_LARGE,
          'Attachment size exceeds allowed limit.',
        );
      }

      const attachmentId = randomUUID();
      const ext = extForMime(body.mimeType);
      const objectKey = `org/${orgId}/reports/${reportId}/${attachmentId}.${ext}`;
      const originalFilename = sanitizeFilename(body.filename);

      let uploadUrl: string;
      try {
        uploadUrl = await getSignedUrl(
          publicS3,
          new PutObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: objectKey,
            ContentType: body.mimeType,
            ContentLength: body.sizeBytes,
          }),
          { expiresIn: 300 },
        );
      } catch {
        throw new AppError(
          503,
          ERROR_CODES.ATTACHMENT_STORAGE_UNAVAILABLE,
          'Attachment storage is temporarily unavailable.',
        );
      }

      await db.insert(reportAttachments).values({
        id: attachmentId,
        organisationId: orgId,
        reportId,
        objectKey,
        originalFilename,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
        checksumSha256: body.checksumSha256.toLowerCase(),
        evidenceStage: body.evidenceStage,
        uploadStatus: 'pending',
        uploadedBy: actor.userId,
      });

      return reply.status(201).send({
        attachmentId,
        objectKey,
        uploadUrl,
        expiresIn: 300,
        method: 'PUT',
        requiredHeaders: {
          'Content-Type': body.mimeType,
        },
      });
    },
  );

  app.post(
    '/reports/:reportId/attachments/:attachmentId/complete',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const orgId = actor.orgId;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const attachmentId = parseUuidParam(
        (req.params as { attachmentId?: string }).attachmentId,
        'attachmentId',
      );
      await assertCanUploadToReport(db, actor, reportId);

      const [att] = await db
        .select()
        .from(reportAttachments)
        .where(
          and(
            eq(reportAttachments.id, attachmentId),
            eq(reportAttachments.reportId, reportId),
            eq(reportAttachments.organisationId, orgId),
            isNull(reportAttachments.deletedAt),
          ),
        )
        .limit(1);

      if (!att) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }

      if (att.uploadStatus === 'verified') {
        return reply.send({
          id: att.id,
          uploadStatus: att.uploadStatus,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          checksumSha256: att.checksumSha256,
          evidenceStage: att.evidenceStage,
        });
      }

      const maxBytes = Math.min(MAX_UPLOAD_BYTES, env.MAX_UPLOAD_BYTES);
      let headLength: number | undefined;
      let objectBytes: Buffer;
      try {
        const head = await s3.send(
          new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: att.objectKey }),
        );
        headLength = head.ContentLength;
        if (headLength !== undefined && headLength > maxBytes) {
          await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: att.objectKey })).catch(() => {});
          await db
            .update(reportAttachments)
            .set({ uploadStatus: 'failed', updatedAt: new Date() })
            .where(eq(reportAttachments.id, att.id));
          throw new AppError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, 'Uploaded object exceeds size limit.');
        }

        const obj = await s3.send(
          new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: att.objectKey }),
        );
        objectBytes = await streamToBuffer(obj.Body, maxBytes);
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(
          503,
          ERROR_CODES.ATTACHMENT_STORAGE_UNAVAILABLE,
          'Unable to verify uploaded attachment in object storage.',
        );
      }

      try {
        const verified = verifyUploadBuffer(objectBytes, {
          declaredMime: att.mimeType,
          expectedSizeBytes: att.sizeBytes,
          expectedSha256: att.checksumSha256,
          maxBytes,
        });

        const [updated] = await db
          .update(reportAttachments)
          .set({
            uploadStatus: 'verified',
            mimeType: verified.mimeType,
            sizeBytes: verified.sizeBytes,
            checksumSha256: verified.checksumSha256,
            updatedAt: new Date(),
          })
          .where(eq(reportAttachments.id, att.id))
          .returning();

        return reply.send({
          id: updated!.id,
          uploadStatus: updated!.uploadStatus,
          mimeType: updated!.mimeType,
          sizeBytes: updated!.sizeBytes,
          checksumSha256: updated!.checksumSha256,
          evidenceStage: updated!.evidenceStage,
          originalFilename: updated!.originalFilename,
          createdAt: updated!.createdAt.toISOString(),
        });
      } catch (err) {
        // Clean up spoofed/invalid object from storage
        await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: att.objectKey })).catch(() => {});
        await db
          .update(reportAttachments)
          .set({ uploadStatus: 'failed', updatedAt: new Date() })
          .where(eq(reportAttachments.id, att.id));
        throw err;
      }
    },
  );

  app.post(
    '/reports/:reportId/attachments',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const orgId = actor.orgId;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      await assertCanUploadToReport(db, actor, reportId);

      const filePart = await req.file();
      if (!filePart) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Multipart file field is required.');
      }

      const maxBytes = Math.min(MAX_UPLOAD_BYTES, env.MAX_UPLOAD_BYTES);
      let buffer: Buffer;
      try {
        buffer = await filePart.toBuffer();
      } catch {
        throw new AppError(
          413,
          ERROR_CODES.PAYLOAD_TOO_LARGE,
          `Uploaded file exceeds maximum allowed size of ${maxBytes} bytes.`,
        );
      }

      const queryStage = (req.query as { evidenceStage?: string } | undefined)?.evidenceStage;
      const fieldStageRaw = filePart.fields?.evidenceStage;
      const fieldStage =
        fieldStageRaw && !Array.isArray(fieldStageRaw) && 'value' in fieldStageRaw
          ? String(fieldStageRaw.value)
          : undefined;
      const stageParsed = EVIDENCE_STAGE_ENUM.safeParse(fieldStage ?? queryStage ?? 'initial');
      if (!stageParsed.success) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, 'Invalid evidenceStage.');
      }

      const verified = verifyUploadBuffer(buffer, { maxBytes });
      const attachmentId = randomUUID();
      const ext = extForMime(verified.mimeType);
      const objectKey = `org/${orgId}/reports/${reportId}/${attachmentId}.${ext}`;
      const originalFilename = sanitizeFilename(filePart.filename || 'attachment');

      try {
        await s3.send(
          new PutObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: objectKey,
            Body: buffer,
            ContentType: verified.mimeType,
            ContentLength: verified.sizeBytes,
          }),
        );
      } catch {
        throw new AppError(
          503,
          ERROR_CODES.ATTACHMENT_STORAGE_UNAVAILABLE,
          'Attachment storage is temporarily unavailable.',
        );
      }

      const [created] = await db
        .insert(reportAttachments)
        .values({
          id: attachmentId,
          organisationId: orgId,
          reportId,
          objectKey,
          originalFilename,
          mimeType: verified.mimeType,
          sizeBytes: verified.sizeBytes,
          checksumSha256: verified.checksumSha256,
          evidenceStage: stageParsed.data,
          uploadStatus: 'verified',
          uploadedBy: actor.userId,
        })
        .returning();

      return reply.status(201).send({
        id: created!.id,
        uploadStatus: created!.uploadStatus,
        mimeType: created!.mimeType,
        sizeBytes: created!.sizeBytes,
        checksumSha256: created!.checksumSha256,
        evidenceStage: created!.evidenceStage,
        originalFilename: created!.originalFilename,
        createdAt: created!.createdAt.toISOString(),
      });
    },
  );

  app.get(
    '/reports/:reportId/attachments/:attachmentId/download',
    { preHandler: [auth.requireAuth] },
    async (req, reply) => {
      const actor = req.actor!;
      if (!actor.orgId) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'No active organisation.');
      }
      const orgId = actor.orgId;
      const reportId = parseUuidParam((req.params as { reportId?: string }).reportId, 'reportId');
      const attachmentId = parseUuidParam(
        (req.params as { attachmentId?: string }).attachmentId,
        'attachmentId',
      );
      const redirectFlag = (req.query as { redirect?: string } | undefined)?.redirect;

      const [report] = await db
        .select({
          id: reports.id,
          organisationId: reports.organisationId,
          reporterId: reports.reporterId,
        })
        .from(reports)
        .where(and(eq(reports.id, reportId), eq(reports.organisationId, orgId), isNull(reports.deletedAt)))
        .limit(1);

      if (!report) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }

      const assigned =
        actor.role === 'worker' ? await isAssignedWorker(db, orgId, reportId, actor.userId) : false;
      const settings = actor.role === 'citizen' ? await getOrgSettings(db, orgId) : null;
      if (
        !canActorViewReport(report, actor, {
          isAssignedWorker: assigned,
          publicFeedEnabled: Boolean(settings?.public_report_feed_enabled),
        })
      ) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }

      const [att] = await db
        .select()
        .from(reportAttachments)
        .where(
          and(
            eq(reportAttachments.id, attachmentId),
            eq(reportAttachments.reportId, reportId),
            eq(reportAttachments.organisationId, orgId),
            eq(reportAttachments.uploadStatus, 'verified'),
            isNull(reportAttachments.deletedAt),
          ),
        )
        .limit(1);

      if (!att) {
        throw new AppError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }

      let downloadUrl: string;
      try {
        downloadUrl = await getSignedUrl(
          publicS3,
          new GetObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: att.objectKey,
            ResponseContentDisposition: `inline; filename="${att.originalFilename}"`,
            ResponseContentType: att.mimeType,
          }),
          { expiresIn: 300 },
        );
      } catch {
        throw new AppError(
          503,
          ERROR_CODES.ATTACHMENT_STORAGE_UNAVAILABLE,
          'Attachment storage is temporarily unavailable.',
        );
      }

      if (redirectFlag === '1' || redirectFlag === 'true') {
        return reply.redirect(downloadUrl, 302);
      }

      return reply.send({
        url: downloadUrl,
        expiresIn: 300,
        mimeType: att.mimeType,
        filename: att.originalFilename,
        sizeBytes: att.sizeBytes,
      });
    },
  );
}
