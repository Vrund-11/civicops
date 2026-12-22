import {
  CATEGORY_VALUES,
  type ReportCategory,
  type ReportPriority,
} from '@civicops/contracts';
import type { Logger } from 'pino';
import { classifyWithOllama, type OllamaConfig } from './ollama.js';

export const RULES_MODEL_NAME = 'keyword-rules-v1';
export const TRIAGE_PROMPT_VERSION = 'triage-v1.0.0';

export const SAFETY_KEYWORDS: readonly string[] = [
  'exposed wire',
  'live wire',
  'open manhole',
  'gas leak',
  'collapse',
  'flood',
  'fallen pole',
  'sparks',
  'sparking',
  'sewage overflow',
  'fire hazard',
  'fire',
  'electrocution',
  'fallen tree',
];

const HIGH_URGENCY_KEYWORDS: readonly string[] = [
  'school',
  'hospital',
  'crosswalk',
  'burst',
  'flooding',
  'elderly',
  'accident',
  'deep pothole',
  'dark highway',
];

const CATEGORY_KEYWORDS: Readonly<Record<Exclude<ReportCategory, 'other'>, readonly string[]>> = {
  streetlight: [
    'streetlight',
    'street light',
    'lamp',
    'bulb',
    'pole dark',
    'no light',
    'lighting',
    'flickering',
  ],
  pothole: [
    'pothole',
    'pot hole',
    'crater',
    'damaged road',
    'asphalt',
    'broken pavement',
    'bump',
  ],
  garbage: [
    'garbage',
    'trash',
    'waste',
    'dump',
    'litter',
    'bin overflowing',
    'smell',
    'dead animal',
  ],
  water_leak: [
    'water leak',
    'pipe burst',
    'leaking pipe',
    'main break',
    'flooded road',
    'no water',
    'contamination',
  ],
  drainage: [
    'drain',
    'sewer',
    'sewage',
    'manhole',
    'clogged',
    'overflowing drain',
    'stormwater',
    'waterlogging',
  ],
  noise: ['noise', 'loudspeaker', 'construction noise', 'nuisance', 'loud music'],
  safety_hazard: [
    'live wire',
    'exposed wire',
    'sparking',
    'sparks',
    'open manhole',
    'fallen tree',
    'fallen pole',
    'gas leak',
    'collapse',
    'fire hazard',
    'fire',
    'electrocution',
  ],
};

export interface ClassificationInput {
  title: string;
  description: string;
  locationText?: string | null;
  reporterCategory?: ReportCategory | string;
}

export interface ClassificationResult {
  source: 'ollama' | 'keyword_rules';
  modelName: string;
  promptVersion: string;
  category: ReportCategory;
  priority: ReportPriority;
  safetyFlagSuggested: boolean;
  confidence: number;
  explanation: string;
  matchedSafetyKeywords: string[];
  rawOutput: Record<string, unknown>;
}

function normalizeText(input: ClassificationInput): string {
  return `${input.title} ${input.description} ${input.locationText ?? ''}`
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack);
}

export function detectSafetyKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  return SAFETY_KEYWORDS.filter((kw) => matchesPhrase(lower, kw));
}

function isValidCategory(value: string | undefined): value is ReportCategory {
  return value !== undefined && (CATEGORY_VALUES as readonly string[]).includes(value);
}

export function classifyWithKeywordRules(input: ClassificationInput): ClassificationResult {
  const text = normalizeText(input);
  const matchedSafety = detectSafetyKeywords(text);
  const matchedUrgency = HIGH_URGENCY_KEYWORDS.filter((kw) => matchesPhrase(text, kw));

  const scores: Partial<Record<Exclude<ReportCategory, 'other'>, string[]>> = {};
  let bestCategory: ReportCategory | null = null;
  let bestHits: string[] = [];

  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS) as Array<
    [Exclude<ReportCategory, 'other'>, readonly string[]]
  >) {
    const hits = keywords.filter((kw) => matchesPhrase(text, kw));
    if (hits.length > 0) {
      scores[category] = hits;
      if (hits.length > bestHits.length) {
        bestCategory = category;
        bestHits = hits;
      }
    }
  }

  const reporterCat: ReportCategory = isValidCategory(input.reporterCategory)
    ? input.reporterCategory
    : 'other';
  const category: ReportCategory =
    bestCategory ?? (matchedSafety.length > 0 ? 'safety_hazard' : reporterCat);

  let priority: ReportPriority;
  let safetyFlagSuggested = false;
  let confidence: number;
  let explanation: string;

  if (matchedSafety.length > 0) {
    priority = 'critical';
    safetyFlagSuggested = true;
    confidence = 0.85;
    explanation = `Matched safety keyword: '${matchedSafety[0]}' -> suggested critical priority for human review.`;
  } else if (matchedUrgency.length > 0) {
    priority = 'high';
    confidence = 0.7;
    explanation = `Matched urgency keyword: '${matchedUrgency[0]}'${bestHits.length > 0 ? ` and ${category} keywords (${bestHits.slice(0, 3).join(', ')})` : ''} -> suggested high priority.`;
  } else if (bestHits.length >= 2) {
    priority = 'medium';
    confidence = 0.65;
    explanation = `Matched ${bestHits.length} ${category} keywords (${bestHits.slice(0, 4).join(', ')}) -> suggested ${category}/medium.`;
  } else if (bestHits.length === 1) {
    priority = category === 'noise' ? 'low' : 'medium';
    confidence = 0.45;
    explanation = `Matched keyword '${bestHits[0]}' -> suggested ${category}/${priority}.`;
  } else {
    priority = category === 'noise' || category === 'other' ? 'low' : 'medium';
    confidence = 0.45;
    explanation = `No rule keywords matched; retained reporter category '${category}' with ${priority} priority.`;
  }

  return {
    source: 'keyword_rules',
    modelName: RULES_MODEL_NAME,
    promptVersion: TRIAGE_PROMPT_VERSION,
    category,
    priority,
    safetyFlagSuggested,
    confidence,
    explanation,
    matchedSafetyKeywords: matchedSafety,
    rawOutput: {
      engine: RULES_MODEL_NAME,
      matchedCategoryHits: scores,
      matchedSafetyKeywords: matchedSafety,
      matchedUrgencyKeywords: matchedUrgency,
    },
  };
}

export interface ClassifyReportOptions {
  aiEnabled: boolean;
  ollama?: OllamaConfig;
  logger?: Logger;
  fetchImpl?: typeof fetch;
}

export async function classifyReport(
  input: ClassificationInput,
  options: ClassifyReportOptions,
): Promise<ClassificationResult> {
  const rulesResult = classifyWithKeywordRules(input);

  if (!options.aiEnabled || !options.ollama) {
    return rulesResult;
  }

  try {
    const llm = await classifyWithOllama(input, options.ollama, options.fetchImpl);
    const mergedSafetyFlag = llm.safetyCritical || rulesResult.safetyFlagSuggested;
    const mergedPriority: ReportPriority =
      rulesResult.safetyFlagSuggested && llm.priority !== 'critical' ? 'critical' : llm.priority;
    const explanation =
      rulesResult.safetyFlagSuggested && !llm.safetyCritical
        ? `${llm.explanation} Safety override: matched '${rulesResult.matchedSafetyKeywords[0]}'.`.slice(
            0,
            400,
          )
        : llm.explanation;

    return {
      source: 'ollama',
      modelName: options.ollama.model,
      promptVersion: TRIAGE_PROMPT_VERSION,
      category: llm.category,
      priority: mergedPriority,
      safetyFlagSuggested: mergedSafetyFlag,
      confidence: llm.confidence,
      explanation,
      matchedSafetyKeywords: rulesResult.matchedSafetyKeywords,
      rawOutput: {
        ollama: llm,
        safetyOverrideApplied: rulesResult.safetyFlagSuggested && !llm.safetyCritical,
        matchedSafetyKeywords: rulesResult.matchedSafetyKeywords,
      },
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown ollama error';
    options.logger?.warn({ reason }, 'ollama classification failed; falling back to keyword-rules-v1');
    return {
      ...rulesResult,
      rawOutput: {
        ...rulesResult.rawOutput,
        ollamaFallbackReason: reason,
      },
    };
  }
}

export interface DailySummaryMetrics {
  metricDate: string;
  openCount: number;
  createdCount: number;
  resolvedCount: number;
  verifiedCount: number;
  reopenedCount: number;
  duplicateCount: number;
  slaMetCount: number;
  slaBreachedCount: number;
  topCategory?: string | null;
  topZone?: string | null;
}

export function buildDailySummaryText(m: DailySummaryMetrics): string {
  const lines = [
    `Daily operations summary (${m.metricDate}):`,
    `- Created: ${m.createdCount} | Open: ${m.openCount}`,
    `- Resolved (pending verification): ${m.resolvedCount} | Verified: ${m.verifiedCount}`,
    `- Reopened: ${m.reopenedCount} | Duplicates merged: ${m.duplicateCount}`,
    `- SLA met: ${m.slaMetCount} | SLA breached: ${m.slaBreachedCount}`,
  ];
  if (m.topCategory) {
    lines.push(`- Top category: ${m.topCategory}`);
  }
  if (m.topZone) {
    lines.push(`- Top zone: ${m.topZone}`);
  }
  return lines.join('\n');
}
