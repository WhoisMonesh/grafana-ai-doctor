import { of, throwError } from 'rxjs';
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
    expect(tokensEstimated).toBeLessThan(2600);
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

  it('gracefully handles malformed non-JSON LLM output', () => {
    const res = parseAndValidateDiagnosticOutput('Plain text response without JSON block.', 'llm');
    expect(res.executiveSummary).toContain('Plain text response');
    expect(res.unknownInformation.length).toBeGreaterThan(0);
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
