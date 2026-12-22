import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { withTransaction } from '../db.js';

export const DEDUP_MODEL_NAME = 'dedup-hybrid-v1';
export const DEDUP_PROMPT_VERSION = 'dedup-v1.0.0';
export const DEDUP_MIN_SCORE = 0.45;
export const DEDUP_HIGH_SIMILARITY = 0.7;
export const DEDUP_MAX_CANDIDATES = 10;

const CLOSED_STATUSES = ['verified', 'rejected', 'cancelled'];
const EARTH_RADIUS_METERS = 6_371_000;

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_METERS * c;
}

export interface DuplicateScoreInput {
  sameCategory: boolean;
  bothHaveCoords: boolean;
  distanceMeters: number | null;
  radiusMeters: number;
  sameZone: boolean;
  ftsRank: number;
  trigramSimilarity: number;
}

export function computeDuplicateScore(input: DuplicateScoreInput): number {
  const categoryBonus = input.sameCategory ? 0.15 : 0.0;
  const geoScore =
    input.bothHaveCoords && input.distanceMeters !== null
      ? Math.max(0, 1 - input.distanceMeters / Math.max(1, input.radiusMeters))
      : input.sameZone
        ? 0.4
        : 0.0;
  const ftsNorm = Math.min(1, Math.max(0, input.ftsRank) / 0.5);
  const trgm = Math.min(1, Math.max(0, input.trigramSimilarity));
  const textScore = 0.5 * ftsNorm + 0.5 * trgm;
  return Math.round((0.45 * geoScore + 0.4 * textScore + categoryBonus) * 1000) / 1000;
}

export interface DeduplicationJobPayload {
  outboxId?: string;
  organisationId: string;
  reportId: string;
}

interface SourceReportRow {
  id: string;
  organisation_id: string;
  report_number: string;
  category: string;
  title: string;
  description: string;
  zone_id: string | null;
  latitude: number | null;
  longitude: number | null;
  status: string;
  canonical_report_id: string | null;
  created_at: Date;
  settings_json: {
    duplicate_radius_meters?: number;
    duplicate_window_days?: number;
  } | null;
}

interface CandidateRow {
  id: string;
  report_number: string;
  category: string;
  title: string;
  status: string;
  zone_id: string | null;
  latitude: number | null;
  longitude: number | null;
  fts_rank: number;
  trgm_sim: number;
  created_at: Date;
}

export interface DuplicateCandidate {
  reportId: string;
  reportNumber: string;
  category: string;
  title: string;
  status: string;
  distanceMeters: number | null;
  similarityScore: number;
  highSimilarity: boolean;
  ftsRank: number;
  trigramSimilarity: number;
}

export async function handleDeduplicationJob(
  payload: DeduplicationJobPayload,
  pool: Pool,
  logger: Logger,
): Promise<{ skipped: boolean; candidateCount: number; suggestionId?: string }> {
  const srcRes = await pool.query<SourceReportRow>(
    `SELECT r.id, r.organisation_id, r.report_number, r.category, r.title, r.description,
            r.zone_id, r.latitude, r.longitude, r.status, r.canonical_report_id, r.created_at,
            o.settings_json
     FROM reports r
     JOIN organisations o ON o.id = r.organisation_id
     WHERE r.id = $1 AND r.organisation_id = $2 AND r.deleted_at IS NULL`,
    [payload.reportId, payload.organisationId],
  );

  const src = srcRes.rows[0];
  if (!src) {
    logger.warn(
      { reportId: payload.reportId, organisationId: payload.organisationId },
      'deduplication skipped: report missing or deleted',
    );
    return { skipped: true, candidateCount: 0 };
  }

  if (src.canonical_report_id !== null || CLOSED_STATUSES.includes(src.status)) {
    logger.debug(
      { reportId: src.id, status: src.status, canonicalReportId: src.canonical_report_id },
      'deduplication skipped: already merged or closed',
    );
    return { skipped: true, candidateCount: 0 };
  }

  const radiusMeters =
    typeof src.settings_json?.duplicate_radius_meters === 'number' &&
    src.settings_json.duplicate_radius_meters > 0
      ? src.settings_json.duplicate_radius_meters
      : 150;
  const windowDays =
    typeof src.settings_json?.duplicate_window_days === 'number' &&
    src.settings_json.duplicate_window_days > 0
      ? src.settings_json.duplicate_window_days
      : 14;

  const queryText = `${src.title} ${src.description}`.trim();
  const hasCoords = src.latitude !== null && src.longitude !== null;

  let candidatesRes: { rows: CandidateRow[] };
  if (hasCoords) {
    const lat = src.latitude as number;
    const lng = src.longitude as number;
    const deltaLat = radiusMeters / 111_320;
    const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
    const deltaLng = radiusMeters / (111_320 * cosLat);

    candidatesRes = await pool.query<CandidateRow>(
      `SELECT c.id, c.report_number, c.category, c.title, c.status, c.zone_id,
              c.latitude, c.longitude, c.created_at,
              COALESCE(ts_rank_cd(c.search_tsv, plainto_tsquery('english', $3)), 0)::float8 AS fts_rank,
              COALESCE(similarity(lower(c.title || ' ' || c.description), lower($3)), 0)::float8 AS trgm_sim
       FROM reports c
       WHERE c.organisation_id = $1
         AND c.id <> $2
         AND c.deleted_at IS NULL
         AND c.canonical_report_id IS NULL
         AND c.status NOT IN ('verified', 'rejected', 'cancelled')
         AND c.created_at >= ($4::timestamptz - make_interval(days => $5::int))
         AND c.latitude IS NOT NULL
         AND c.longitude IS NOT NULL
         AND c.latitude BETWEEN $6 AND $7
         AND c.longitude BETWEEN $8 AND $9
       LIMIT 100`,
      [
        src.organisation_id,
        src.id,
        queryText,
        src.created_at.toISOString(),
        windowDays,
        lat - deltaLat,
        lat + deltaLat,
        lng - deltaLng,
        lng + deltaLng,
      ],
    );
  } else {
    candidatesRes = await pool.query<CandidateRow>(
      `SELECT c.id, c.report_number, c.category, c.title, c.status, c.zone_id,
              c.latitude, c.longitude, c.created_at,
              COALESCE(ts_rank_cd(c.search_tsv, plainto_tsquery('english', $3)), 0)::float8 AS fts_rank,
              COALESCE(similarity(lower(c.title || ' ' || c.description), lower($3)), 0)::float8 AS trgm_sim
       FROM reports c
       WHERE c.organisation_id = $1
         AND c.id <> $2
         AND c.deleted_at IS NULL
         AND c.canonical_report_id IS NULL
         AND c.status NOT IN ('verified', 'rejected', 'cancelled')
         AND c.created_at >= ($4::timestamptz - make_interval(days => $5::int))
         AND c.category = $6
         AND ($7::uuid IS NULL OR c.zone_id = $7::uuid)
       LIMIT 100`,
      [
        src.organisation_id,
        src.id,
        queryText,
        src.created_at.toISOString(),
        windowDays,
        src.category,
        src.zone_id,
      ],
    );
  }

  const scored: DuplicateCandidate[] = [];
  for (const c of candidatesRes.rows) {
    const bothHaveCoords =
      hasCoords && c.latitude !== null && c.longitude !== null;
    const distanceMeters = bothHaveCoords
      ? Math.round(
          haversineMeters(
            src.latitude as number,
            src.longitude as number,
            c.latitude as number,
            c.longitude as number,
          ) * 10,
        ) / 10
      : null;

    if (bothHaveCoords && distanceMeters !== null && distanceMeters > radiusMeters) {
      continue;
    }

    const similarityScore = computeDuplicateScore({
      sameCategory: c.category === src.category,
      bothHaveCoords,
      distanceMeters,
      radiusMeters,
      sameZone: src.zone_id !== null && c.zone_id === src.zone_id,
      ftsRank: Number(c.fts_rank) || 0,
      trigramSimilarity: Number(c.trgm_sim) || 0,
    });

    if (similarityScore >= DEDUP_MIN_SCORE) {
      scored.push({
        reportId: c.id,
        reportNumber: c.report_number,
        category: c.category,
        title: c.title,
        status: c.status,
        distanceMeters,
        similarityScore,
        highSimilarity: similarityScore >= DEDUP_HIGH_SIMILARITY,
        ftsRank: Math.round((Number(c.fts_rank) || 0) * 1000) / 1000,
        trigramSimilarity: Math.round((Number(c.trgm_sim) || 0) * 1000) / 1000,
      });
    }
  }

  scored.sort((a, b) => b.similarityScore - a.similarityScore);
  const topCandidates = scored.slice(0, DEDUP_MAX_CANDIDATES);

  // Persist non-mutating candidate summary idempotently in ai_suggestions
  const suggestionId = await withTransaction(pool, async (client) => {
    await client.query(
      `DELETE FROM ai_suggestions
       WHERE report_id = $1
         AND suggestion_type = 'duplicate_summary'
         AND prompt_version = $2`,
      [src.id, DEDUP_PROMPT_VERSION],
    );

    if (topCandidates.length === 0) {
      return undefined;
    }

    const top = topCandidates[0]!;
    const id = randomUUID();
    const explanation =
      `Found ${topCandidates.length} potential duplicate report${topCandidates.length === 1 ? '' : 's'} ` +
      `within ${radiusMeters}m / ${windowDays}d (top match: ${top.reportNumber}, score ${top.similarityScore.toFixed(2)}).`;

    await client.query(
      `INSERT INTO ai_suggestions (
         id, organisation_id, report_id, suggestion_type, source, model_name, prompt_version,
         safety_flag_suggested, confidence, explanation, raw_output_json
       ) VALUES ($1, $2, $3, 'duplicate_summary', 'keyword_rules', $4, $5, false, $6, $7, $8::jsonb)`,
      [
        id,
        src.organisation_id,
        src.id,
        DEDUP_MODEL_NAME,
        DEDUP_PROMPT_VERSION,
        top.similarityScore,
        explanation,
        JSON.stringify({
          radiusMeters,
          windowDays,
          candidates: topCandidates,
        }),
      ],
    );
    return id;
  });

  logger.info(
    { reportId: src.id, candidateCount: topCandidates.length, suggestionId },
    'deduplication scan completed',
  );

  return { skipped: false, candidateCount: topCandidates.length, suggestionId };
}
