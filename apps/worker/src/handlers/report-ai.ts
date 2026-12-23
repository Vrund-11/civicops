import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { classifyReport, TRIAGE_PROMPT_VERSION } from '../ai/classifier.js';
import type { OllamaConfig } from '../ai/ollama.js';

export interface ReportAiJobPayload {
  outboxId?: string;
  organisationId: string;
  reportId: string;
  eventType?: string;
}

export interface ReportAiDeps {
  pool: Pool;
  logger: Logger;
  aiEnabled: boolean;
  ollama?: OllamaConfig;
}

interface ReportRow {
  id: string;
  organisation_id: string;
  title: string;
  description: string;
  location_text: string;
  category: string;
}

export async function handleReportAiJob(
  payload: ReportAiJobPayload,
  deps: ReportAiDeps,
): Promise<{ skipped: boolean; suggestionId?: string; source?: string }> {
  const isReopened = payload.eventType === 'report.reopened';
  if (!isReopened) {
    const existing = await deps.pool.query<{ id: string }>(
      `SELECT id FROM ai_suggestions
       WHERE report_id = $1
         AND suggestion_type = 'classification'
         AND prompt_version = $2
       LIMIT 1`,
      [payload.reportId, TRIAGE_PROMPT_VERSION],
    );
    if (existing.rows[0]) {
      return { skipped: true, suggestionId: existing.rows[0].id };
    }
  }

  const reportRes = await deps.pool.query<ReportRow>(
    `SELECT id, organisation_id, title, description, location_text, category
     FROM reports
     WHERE id = $1 AND organisation_id = $2 AND deleted_at IS NULL`,
    [payload.reportId, payload.organisationId],
  );
  const report = reportRes.rows[0];
  if (!report) {
    deps.logger.warn(
      { reportId: payload.reportId, organisationId: payload.organisationId },
      'report-ai skipped: report missing or deleted',
    );
    return { skipped: true };
  }

  const result = await classifyReport(
    {
      title: report.title,
      description: report.description,
      locationText: report.location_text,
      reporterCategory: report.category,
    },
    {
      aiEnabled: deps.aiEnabled,
      ollama: deps.ollama,
      logger: deps.logger,
    },
  );

  // NEVER mutate reports table; store strictly in ai_suggestions with idempotent conflict guard
  const id = randomUUID();
  const conflictClause = isReopened
    ? `DO UPDATE SET
         source = EXCLUDED.source,
         model_name = EXCLUDED.model_name,
         suggested_category = EXCLUDED.suggested_category,
         suggested_priority = EXCLUDED.suggested_priority,
         safety_flag_suggested = EXCLUDED.safety_flag_suggested,
         confidence = EXCLUDED.confidence,
         explanation = EXCLUDED.explanation,
         raw_output_json = EXCLUDED.raw_output_json,
         reviewer_id = NULL,
         review_decision = NULL,
         reviewed_at = NULL,
         created_at = now()`
    : 'DO NOTHING';

  const insertRes = await deps.pool.query<{ id: string }>(
    `INSERT INTO ai_suggestions (
       id, organisation_id, report_id, suggestion_type, source, model_name, prompt_version,
       suggested_category, suggested_priority, safety_flag_suggested, confidence, explanation, raw_output_json
     ) VALUES ($1, $2, $3, 'classification', $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
     ON CONFLICT (report_id, suggestion_type, prompt_version)
       WHERE suggestion_type = 'classification'
     ${conflictClause}
     RETURNING id`,
    [
      id,
      report.organisation_id,
      report.id,
      result.source,
      result.modelName,
      result.promptVersion,
      result.category,
      result.priority,
      result.safetyFlagSuggested,
      result.confidence,
      result.explanation,
      JSON.stringify(result.rawOutput),
    ],
  );

  if (!insertRes.rows[0]) {
    return { skipped: true };
  }

  deps.logger.info(
    {
      reportId: report.id,
      suggestionId: insertRes.rows[0].id,
      source: result.source,
      modelName: result.modelName,
      category: result.category,
      priority: result.priority,
      safetyFlagSuggested: result.safetyFlagSuggested,
    },
    'ai suggestion persisted',
  );

  return { skipped: false, suggestionId: insertRes.rows[0].id, source: result.source };
}
