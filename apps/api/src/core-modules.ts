import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from './lib/context.js';
import { registerOrganisationRoutes } from './modules/organisations/routes.js';
import { registerUserRoutes } from './modules/users/routes.js';
import { registerDepartmentRoutes } from './modules/departments/routes.js';
import { registerZoneRoutes } from './modules/zones/routes.js';
import { registerWorkerRoutes } from './modules/workers/routes.js';
import { registerReportRoutes } from './modules/reports/routes.js';
import { registerAssignmentRoutes } from './modules/assignments/routes.js';
import { registerVerificationRoutes } from './modules/verification/routes.js';
import { registerAttachmentRoutes } from './modules/attachments/routes.js';
import { registerDeduplicationRoutes } from './modules/deduplication/routes.js';
import { registerAiRoutes } from './modules/ai/routes.js';
import { registerAnalyticsRoutes } from './modules/analytics/routes.js';
import { registerNotificationRoutes } from './modules/notifications/routes.js';
import { registerSseRoutes } from './modules/events-sse/routes.js';
import { registerAdminDlqRoutes } from './modules/admin-dlq/routes.js';

export async function registerCoreModules(
  api: FastifyInstance,
  ctx: ModuleDeps,
): Promise<void> {
  await registerOrganisationRoutes(api, ctx);
  await registerUserRoutes(api, ctx);
  await registerDepartmentRoutes(api, ctx);
  await registerZoneRoutes(api, ctx);
  await registerWorkerRoutes(api, ctx);
  await registerReportRoutes(api, ctx);
  await registerAssignmentRoutes(api, ctx);
  await registerVerificationRoutes(api, ctx);
  await registerAttachmentRoutes(api, ctx);
  await registerDeduplicationRoutes(api, ctx);
  await registerAiRoutes(api, ctx);
  await registerAnalyticsRoutes(api, ctx);
  await registerNotificationRoutes(api, ctx);
  await registerSseRoutes(api, ctx);
  await registerAdminDlqRoutes(api, ctx);
}
