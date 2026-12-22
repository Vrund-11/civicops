import { describe, expect, it, vi } from 'vitest';
import {
  classifyReport,
  classifyWithKeywordRules,
  detectSafetyKeywords,
  RULES_MODEL_NAME,
  TRIAGE_PROMPT_VERSION,
} from '../src/ai/classifier.js';
import { classifyWithOllama, sanitizeForPrompt } from '../src/ai/ollama.js';

describe('keyword-rules-v1 classifier', () => {
  it('uses expected model name and prompt version', () => {
    const res = classifyWithKeywordRules({
      title: 'Streetlight out on Oak Ave',
      description: 'The lamp bulb has been dark and flickering all week.',
    });
    expect(res.source).toBe('keyword_rules');
    expect(res.modelName).toBe(RULES_MODEL_NAME);
    expect(res.promptVersion).toBe(TRIAGE_PROMPT_VERSION);
  });

  it.each([
    ['streetlight', 'Broken streetlight', 'No light near the lamp pole at dusk'],
    ['pothole', 'Deep road crater', 'Huge pothole on asphalt pavement'],
    ['garbage', 'Garbage dump on corner', 'Overflowing trash waste and bad smell'],
    ['water_leak', 'Water leak in street', 'Leaking pipe and pipe burst near curb'],
    ['drainage', 'Clogged storm drain', 'Sewer drain waterlogging after rain'],
    ['noise', 'Loud loudspeaker', 'Late night construction noise nuisance'],
    ['safety_hazard', 'Sparking pole', 'Exposed wire sparking near sidewalk'],
  ] as const)('classifies %s reports accurately', (expected, title, description) => {
    const res = classifyWithKeywordRules({ title, description });
    expect(res.category).toBe(expected);
    expect(res.explanation.length).toBeGreaterThan(0);
  });

  it('retains reporter category when no keywords match', () => {
    const res = classifyWithKeywordRules({
      title: 'Unusual issue on Elm',
      description: 'Please send someone to inspect the bench.',
      reporterCategory: 'other',
    });
    expect(res.category).toBe('other');
    expect(res.priority).toBe('low');
    expect(res.confidence).toBe(0.45);
  });

  it('escalates priority to high on urgency keywords', () => {
    const res = classifyWithKeywordRules({
      title: 'Deep pothole by crosswalk',
      description: 'Located right outside the elementary school entrance.',
    });
    expect(res.priority).toBe('high');
    expect(res.safetyFlagSuggested).toBe(false);
    expect(res.confidence).toBe(0.7);
  });

  it('detects all critical safety keywords deterministically', () => {
    const samples = [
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
    ];
    for (const kw of samples) {
      expect(detectSafetyKeywords(`Danger: ${kw} observed on Main St`)).toContain(kw);
      const res = classifyWithKeywordRules({
        title: `Report of ${kw}`,
        description: `There is a serious ${kw} blocking the street right now.`,
      });
      expect(res.safetyFlagSuggested).toBe(true);
      expect(res.priority).toBe('critical');
      expect(res.confidence).toBe(0.85);
    }
  });
});

describe('ollama integration and fallback', () => {
  const ollamaCfg = {
    baseUrl: 'http://localhost:11434',
    model: 'qwen2.5:3b',
    timeoutMs: 1000,
  };

  it('strips control chars and truncates input', () => {
    const clean = sanitizeForPrompt('hello\u0000\u0007world\nline2', 100);
    expect(clean).toBe('helloworld\nline2');
    expect(sanitizeForPrompt('a'.repeat(200), 50).length).toBe(50);
  });

  it('skips ollama when AI_ENABLED=false', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await classifyReport(
      {
        title: 'Pothole near park',
        description: 'Large pothole damaging asphalt tires.',
      },
      { aiEnabled: false, ollama: ollamaCfg, fetchImpl: fetchMock },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.source).toBe('keyword_rules');
  });

  it('OR-merges deterministic safety flag onto Ollama output when LLM misses hazard', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              category: 'streetlight',
              priority: 'medium',
              safetyCritical: false,
              confidence: 0.78,
              explanation: 'Looks like a streetlight issue.',
            }),
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const res = await classifyReport(
      {
        title: 'Fallen pole with live wire',
        description: 'Sparking cables lying across wet pavement.',
      },
      { aiEnabled: true, ollama: ollamaCfg, fetchImpl: fetchMock },
    );

    expect(res.source).toBe('ollama');
    expect(res.safetyFlagSuggested).toBe(true);
    expect(res.priority).toBe('critical');
    expect(res.rawOutput.safetyOverrideApplied).toBe(true);
    expect(res.matchedSafetyKeywords.length).toBeGreaterThan(0);
  });

  it('falls back to keyword-rules-v1 on Ollama timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('Timed out', 'TimeoutError'));

    const res = await classifyReport(
      {
        title: 'Open manhole on Market St',
        description: 'Missing cover on main road.',
      },
      { aiEnabled: true, ollama: ollamaCfg, fetchImpl: fetchMock },
    );

    expect(res.source).toBe('keyword_rules');
    expect(res.modelName).toBe(RULES_MODEL_NAME);
    expect(res.safetyFlagSuggested).toBe(true);
    expect(res.priority).toBe('critical');
    expect(res.rawOutput.ollamaFallbackReason).toContain('Timed out');
  });

  it('falls back to keyword-rules-v1 on malformed JSON from Ollama', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ message: { content: 'not valid json {{{' } }),
        { status: 200 },
      ),
    );

    const res = await classifyReport(
      {
        title: 'Garbage overflowing',
        description: 'Trash bin overflowing near bus stop.',
      },
      { aiEnabled: true, ollama: ollamaCfg, fetchImpl: fetchMock },
    );

    expect(res.source).toBe('keyword_rules');
    expect(res.category).toBe('garbage');
    expect(String(res.rawOutput.ollamaFallbackReason)).toMatch(/malformed JSON/i);
  });

  it('rejects schema-invalid Ollama JSON directly', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              category: 'aliens',
              priority: 'extreme',
              safetyCritical: 'yes',
              confidence: 5,
              explanation: 'bad',
            }),
          },
        }),
        { status: 200 },
      ),
    );

    await expect(
      classifyWithOllama(
        { title: 'Test report', description: 'Testing invalid schema handling.' },
        ollamaCfg,
        fetchMock,
      ),
    ).rejects.toThrow(/schema validation/i);
  });
});
