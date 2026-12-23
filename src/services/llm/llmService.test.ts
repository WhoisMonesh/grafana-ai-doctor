import { NEVER, Subject, of, throwError } from 'rxjs';
import { llm } from '@grafana/llm';
import { getBackendSrv } from '@grafana/runtime';
import {
  buildBoundedDiagnosticPrompt,
  detectLlmAvailability,
  parseAndValidateDiagnosticOutput,
  streamDiagnosticAnalysis,
  streamDiagnosticFollowUp,
} from './llmService';
import { settingsToRedactionPolicy } from '../../utils/security';

jest.mock('@grafana/llm', () => ({
  llm: {
    Model: { BASE: 'base', LARGE: 'large' },
    enabled: jest.fn(),
    health: jest.fn(),
    streamChatCompletions: jest.fn(),
    accumulateContent: jest.fn(() => (src: unknown) => src),
  },
}));

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
}));

describe('services/llm/llmService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('detects missing grafana-llm-app (404) with clear troubleshooting steps', async () => {
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockRejectedValue({ status: 404 }),
    });

    const status = await detectLlmAvailability();
    expect(status.installed).toBe(false);
    expect(status.ok).toBe(false);
    expect(status.troubleshootingSteps.length).toBeGreaterThan(0);
  });

  it('detects enabled & healthy LLM provider when configured', async () => {
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockResolvedValue({ enabled: true }),
    });
    (llm.enabled as jest.Mock).mockResolvedValue(true);
    (llm.health as jest.Mock).mockResolvedValue({
      configured: true,
      ok: true,
      models: { base: { ok: true }, large: { ok: true } },
    });

    const status = await detectLlmAvailability();
    expect(status.installed).toBe(true);
    expect(status.enabled).toBe(true);
    expect(status.providerConfigured).toBe(true);
    expect(status.ok).toBe(true);
  });

  it('detects installed LLM app with missing provider configuration', async () => {
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockResolvedValue({ enabled: true }),
    });
    (llm.enabled as jest.Mock).mockResolvedValue(false);
    (llm.health as jest.Mock).mockResolvedValue({
      configured: false,
      ok: false,
      error: 'No provider configured',
    });

    const status = await detectLlmAvailability();
    expect(status.installed).toBe(true);
    expect(status.enabled).toBe(false);
    expect(status.providerConfigured).toBe(false);
    expect(status.troubleshootingSteps.some((s) => s.includes('provider'))).toBe(true);
  });

  it('surfaces detailed model error when provider is configured but quota/health fails', async () => {
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockResolvedValue({ enabled: true }),
    });
    (llm.enabled as jest.Mock).mockResolvedValue(false);
    (llm.health as jest.Mock).mockResolvedValue({
      configured: true,
      ok: false,
      error: 'No functioning models are available',
      models: { base: { ok: false, error: '429 credit_balance_exhausted' } },
    });

    const status = await detectLlmAvailability();
    expect(status.providerConfigured).toBe(true);
    expect(status.ok).toBe(false);
    expect(status.error).toContain('429 credit_balance_exhausted');
    expect(status.troubleshootingSteps[0]).toContain('billing/quota');
  });

  it('enforces token budget and redacts secrets before sending prompt', () => {
    const largeLogs = 'Bearer secret-abc-1234567890 '.repeat(2000);
    const { messages, redactionCount, tokensEstimated } = buildBoundedDiagnosticPrompt({
      title: 'Test Dashboard',
      taskType: 'dashboard',
      evidencePayload: { logs: largeLogs },
      deterministicFindings: [{ id: '1', title: 'Error' }],
      maxContextTokens: 2000,
      redactionPolicy: settingsToRedactionPolicy({ redactionEnabled: true }),
    });

    expect(redactionCount).toBeGreaterThan(0);
    expect(messages[1].content).not.toContain('secret-abc-1234567890');
    expect(tokensEstimated).toBeLessThanOrEqual(2000);
  });

  it('distills healthy panels and optimizes 5k/10k token payloads without hanging bloat', () => {
    const { messages, tokensEstimated } = buildBoundedDiagnosticPrompt({
      title: 'Large Multi-Signal Outage',
      taskType: 'dashboard',
      evidencePayload: {
        panels: [
          {
            id: 1,
            title: 'Hot Disk Z:',
            executionStatus: 'ok',
            queryErrors: [],
            dataSummary: { numericStats: [{ fieldName: 'disk{volume="Z:"}', latest: 99, max: 100 }] },
          },
          ...Array.from({ length: 10 }, (_, i) => ({
            id: i + 2,
            title: `Healthy CPU ${i}`,
            executionStatus: 'ok',
            queryErrors: [],
            dataSummary: { numericStats: [{ fieldName: `cpu_${i}`, latest: 12, max: 20 }] },
          })),
        ],
      },
      deterministicFindings: Array.from({ length: 12 }, (_, i) => ({ id: `f-${i}`, evidence: 'Saturation detected '.repeat(12) })),
      maxContextTokens: 10000,
      redactionPolicy: settingsToRedactionPolicy({ redactionEnabled: true }),
    });
    expect(tokensEstimated).toBeLessThanOrEqual(2200);
    expect(messages[1].content).toContain('Hot Disk Z:');
    expect(messages[1].content).toContain('healthyPanelsOmitted');
    expect(messages[1].content).toContain('omittedCount');
  });

  it('deduplicates redundant StructuredDiagnosticOutput fields in deterministicFindings and runs parallel shard map-reduce for 10k overflow', async () => {
    const bloatedFallback = {
      executiveSummary: 'Full fallback summary',
      overallSeverity: 'critical',
      affectedResources: ['billing-api'],
      confirmedObservations: ['Obs 1'],
      stronglySupportedConclusions: [],
      possibleExplanations: [],
      unknownInformation: [],
      detectedIssues: [{ id: '1', title: 'OOM on billing-api', severity: 'critical', affectedComponent: 'billing-api', category: 'saturation', evidence: ['99% mem'], likelyCause: 'Leak', confidence: 'high' }],
      rootCauseHypotheses: [{ rank: 1, statement: 'Heap leak', confidence: 'high', supportingEvidence: ['OOMKilled'], contradictingOrMissingEvidence: [] }],
      recommendedFixes: [{ id: 'fix-1', title: 'Duplicate verbose fix '.repeat(30), category: 'recommended', affectedComponent: 'billing-api', rationale: 'x', steps: ['a', 'b'], risk: 'low', verificationProcedure: 'v' }],
      suggestedQueries: [{ label: 'Q1', datasourceType: 'prometheus', query: 'up == 0 '.repeat(25), purpose: 'check' }],
      verificationSteps: [{ description: 'Step', query: 'q', expectedOutcome: 'ok' }],
      confidence: 'high',
      operationalImpact: 'High',
      generatedBy: 'deterministic_fallback',
      generatedAt: '2026-12-23T00:00:00Z',
    };

    const bigEvidence: Record<string, string> = {};
    for (let i = 0; i < 45; i++) {
      bigEvidence[`metric_${i}`] = `host-node-${i} memory saturation 98.5% ENOSPC write error shard-${i}`.padEnd(140, 'x');
    }

    const { messages, overflowShards, tokensEstimated } = buildBoundedDiagnosticPrompt({
      title: '10k Dense Payload',
      taskType: 'rca',
      evidencePayload: bigEvidence,
      deterministicFindings: bloatedFallback,
      maxContextTokens: 8000,
      redactionPolicy: settingsToRedactionPolicy({ redactionEnabled: true }),
    });

    expect(tokensEstimated).toBeLessThanOrEqual(2200);
    expect(messages[1].content).not.toContain('Duplicate verbose fix');
    expect(messages[1].content).not.toContain('suggestedQueries');
    expect(overflowShards.length).toBeGreaterThan(0);
    expect(messages[1].content).toContain('overflow_digest');

    (llm.streamChatCompletions as jest.Mock).mockReturnValue(
      of('<diagnostic_json>{"executiveSummary":"Correlated memory saturation across nodes","overallSeverity":"critical","confidence":"high","operationalImpact":"Writes failing","affectedResources":["host-node-25"],"rootCauseHypotheses":[{"rank":1,"statement":"Memory exhaustion","confidence":"high","supportingEvidence":["98.5%"],"contradictingOrMissingEvidence":[]}],"recommendedFixes":[]}</diagnostic_json>')
    );
    (llm.accumulateContent as jest.Mock).mockReturnValue((src: unknown) => src);

    await new Promise<void>((resolve, reject) => {
      streamDiagnosticAnalysis(
        {
          title: '10k Dense Payload',
          taskType: 'rca',
          evidencePayload: bigEvidence,
          deterministicFindings: bloatedFallback,
          maxContextTokens: 8000,
          redactionPolicy: settingsToRedactionPolicy({ redactionEnabled: true }),
        },
        {
          onChunk: jest.fn(),
          onComplete: (res) => {
            expect(res.executiveSummary).toBe('Correlated memory saturation across nodes');
            expect((llm.streamChatCompletions as jest.Mock).mock.calls.length).toBe(1);
            resolve();
          },
          onError: reject,
        }
      );
    });
  });

  it('triggers first-token watchdog when LLM stalls silently and salvages partial mid-stream text', () => {
    jest.useFakeTimers();
    (llm.streamChatCompletions as jest.Mock).mockReturnValue(NEVER);
    (llm.accumulateContent as jest.Mock).mockReturnValue((src: unknown) => src);

    const errSpy = jest.fn();
    streamDiagnosticAnalysis(
      {
        title: 'Hung Stream',
        taskType: 'dashboard',
        evidencePayload: {},
        deterministicFindings: {},
        timeoutMs: 12000,
        redactionPolicy: settingsToRedactionPolicy(),
      },
      { onChunk: jest.fn(), onComplete: jest.fn(), onError: errSpy }
    );
    jest.advanceTimersByTime(8000);
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0][0].message).toContain('first-token watchdog');

    // Now test mid-stream stall salvage
    const subj = new Subject<string>();
    (llm.streamChatCompletions as jest.Mock).mockReturnValue(subj.asObservable());
    const completeSpy = jest.fn();
    const errSpy2 = jest.fn();
    streamDiagnosticAnalysis(
      {
        title: 'Stalled Mid-Stream',
        taskType: 'panel',
        evidencePayload: {},
        deterministicFindings: {},
        timeoutMs: 12000,
        redactionPolicy: settingsToRedactionPolicy(),
      },
      { onChunk: jest.fn(), onComplete: completeSpy, onError: errSpy2 }
    );
    subj.next('Observed Z: drive at 100% capacity causing billing-worker ENOSPC write failures across the node.');
    jest.advanceTimersByTime(7000);
    expect(errSpy2).not.toHaveBeenCalled();
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(completeSpy.mock.calls[0][0].executiveSummary).toContain('Z: drive at 100%');
    jest.useRealTimers();
  });

  it('streams chunks, parses <diagnostic_json>, and handles stream errors cleanly', (done) => {
    const payload =
      'Summary text\n<diagnostic_json>{"executiveSummary":"CPU saturated","overallSeverity":"critical","confidence":"confirmed","affectedResources":["api-pod"],"confirmedObservations":["CPU 98%"],"stronglySupportedConclusions":[],"possibleExplanations":[],"unknownInformation":[],"detectedIssues":[],"rootCauseHypotheses":[{"rank":1,"statement":"Traffic spike","confidence":"high","supportingEvidence":["RPS 4x"],"contradictingOrMissingEvidence":[]}],"operationalImpact":"Elevated p95","recommendedFixes":[],"suggestedQueries":[],"verificationSteps":[]}</diagnostic_json>';

    (llm.streamChatCompletions as jest.Mock).mockReturnValue(of('Summary text', payload));
    (llm.accumulateContent as jest.Mock).mockReturnValue((src: unknown) => src);

    const chunks: string[] = [];
    streamDiagnosticAnalysis(
      {
        title: 'API Health',
        taskType: 'dashboard',
        evidencePayload: { cpu: 98 },
        deterministicFindings: [],
        redactionPolicy: settingsToRedactionPolicy(),
      },
      {
        onChunk: (txt) => chunks.push(txt),
        onComplete: (res) => {
          expect(chunks.length).toBeGreaterThan(0);
          expect(res.executiveSummary).toBe('CPU saturated');
          expect(res.overallSeverity).toBe('critical');
          expect(res.rootCauseHypotheses[0].statement).toBe('Traffic spike');

          // Also verify error path
          (llm.streamChatCompletions as jest.Mock).mockReturnValue(throwError(() => new Error('Stream timeout')));
          streamDiagnosticAnalysis(
            {
              title: 'API Health',
              taskType: 'dashboard',
              evidencePayload: {},
              deterministicFindings: [],
              redactionPolicy: settingsToRedactionPolicy(),
            },
            {
              onChunk: jest.fn(),
              onComplete: jest.fn(),
              onError: (err) => {
                expect(err.message).toContain('Stream timeout');
                done();
              },
            }
          );
        },
        onError: done.fail,
      }
    );
  });

  it('gracefully handles malformed non-JSON LLM output and skips markdown headings', () => {
    const res = parseAndValidateDiagnosticOutput('# Executive Summary\n\nPlain text response without JSON block.\n\n<diagnostic_json>{"executiveSummary":', 'llm');
    expect(res.executiveSummary).toContain('Plain text response without JSON block.');
    expect(res.executiveSummary).not.toMatch(/^# Executive Summary$/);
    expect(res.rawNarrative).not.toContain('<diagnostic_json>');
    expect(res.unknownInformation.length).toBeGreaterThan(0);
  });

  it('extracts JSON wrapped in markdown fences inside <diagnostic_json> or followed by commentary', () => {
    const fencedInsideTag =
      'Summary headline.\n<diagnostic_json>\n```json\n{"executiveSummary":"PG pool saturated at 98.9%","overallSeverity":"critical","confidence":"confirmed","affectedResources":["pg-otel-pool"],"confirmedObservations":["98.9% active"],"stronglySupportedConclusions":[],"possibleExplanations":[],"unknownInformation":[],"detectedIssues":[],"rootCauseHypotheses":[{"rank":1,"statement":"Pool exhaustion","confidence":"confirmed","supportingEvidence":["pg-otel-pool 98.9%"],"contradictingOrMissingEvidence":[],}],"operationalImpact":"503 errors","recommendedFixes":[],"suggestedQueries":[],"verificationSteps":[]}\n```\n</diagnostic_json>\nHope that helps!';
    const parsed = parseAndValidateDiagnosticOutput(fencedInsideTag, 'llm');
    expect(parsed.executiveSummary).toBe('PG pool saturated at 98.9%');
    expect(parsed.overallSeverity).toBe('critical');
    expect(parsed.confidence).toBe('confirmed');
    expect(parsed.rootCauseHypotheses[0]?.statement).toBe('Pool exhaustion');
    expect(parsed.rawNarrative).toContain('Summary headline.');
    expect(parsed.rawNarrative).not.toContain('Pool exhaustion');
  });

  it('redacts secrets in follow-up SRE questions and streams grounded response', (done) => {
    (llm.streamChatCompletions as jest.Mock).mockReturnValue(of('Check /var/log on Z: safely.'));
    (llm.accumulateContent as jest.Mock).mockReturnValue((src: unknown) => src);

    const mockDiag = parseAndValidateDiagnosticOutput('Z: drive 100% full on credit-cards', 'deterministic_fallback');
    const handle = streamDiagnosticFollowUp(
      'Why is Z: full with Bearer secret-follow-up-token-999?',
      mockDiag,
      settingsToRedactionPolicy({ redactionEnabled: true }),
      'base',
      10000,
      {
        onChunk: jest.fn(),
        onComplete: (txt, redactionCount) => {
          expect(txt).toContain('Z:');
          expect(redactionCount).toBeGreaterThanOrEqual(1);
          const sentPrompt = (llm.streamChatCompletions as jest.Mock).mock.calls[0][0].messages[1].content as string;
          expect(sentPrompt).not.toContain('secret-follow-up-token-999');
          done();
        },
        onError: done.fail,
      }
    );
    expect(handle.redactionCount).toBeGreaterThanOrEqual(1);
  });
});
