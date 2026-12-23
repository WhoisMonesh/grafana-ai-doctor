import { act, renderHook } from '@testing-library/react';
import { useDiagnosticStream } from './useDiagnosticStream';
import { streamDiagnosticAnalysis } from '../services/llm/llmService';
import { StructuredDiagnosticOutput } from '../types';
import { settingsToRedactionPolicy } from '../utils/security';

jest.mock('../services/llm/llmService', () => ({
  streamDiagnosticAnalysis: jest.fn(),
}));

describe('hooks/useDiagnosticStream', () => {
  const fallback: StructuredDiagnosticOutput = {
    executiveSummary: 'Deterministic summary',
    overallSeverity: 'medium',
    affectedResources: ['panel-1'],
    confirmedObservations: ['Obs 1'],
    stronglySupportedConclusions: [],
    possibleExplanations: [],
    unknownInformation: [],
    detectedIssues: [],
    rootCauseHypotheses: [],
    confidence: 'high',
    operationalImpact: 'Moderate',
    recommendedFixes: [],
    suggestedQueries: [],
    verificationSteps: [],
    generatedBy: 'deterministic_fallback',
    generatedAt: '2026-12-16T00:00:00Z',
  };

  it('uses deterministic fallback immediately when LLM is disabled', () => {
    const { result } = renderHook(() => useDiagnosticStream());
    act(() => {
      result.current.startStream(
        {
          title: 'Dash',
          taskType: 'dashboard',
          evidencePayload: {},
          deterministicFindings: {},
          redactionPolicy: settingsToRedactionPolicy(),
        },
        fallback,
        false
      );
    });

    expect(result.current.state.status).toBe('completed');
    expect(result.current.state.structured?.generatedBy).toBe('deterministic_fallback');
  });

  it('supports streaming chunks and cancellation', () => {
    const cancelSpy = jest.fn();
    (streamDiagnosticAnalysis as jest.Mock).mockImplementation((_req, cb) => {
      cb.onChunk('Partial token...');
      return { cancel: cancelSpy, redactionCount: 0, tokensEstimated: 120 };
    });

    const { result } = renderHook(() => useDiagnosticStream());
    act(() => {
      result.current.startStream(
        {
          title: 'Dash',
          taskType: 'dashboard',
          evidencePayload: {},
          deterministicFindings: {},
          redactionPolicy: settingsToRedactionPolicy(),
        },
        fallback,
        true
      );
    });

    expect(result.current.state.status).toBe('streaming');
    expect(result.current.state.streamedText).toBe('Partial token...');

    act(() => {
      result.current.cancel();
    });
    expect(cancelSpy).toHaveBeenCalled();
    expect(result.current.state.status).toBe('cancelled');
  });

  it('preserves deterministic severity, hypotheses, and impact when LLM lacks structured JSON', () => {
    (streamDiagnosticAnalysis as jest.Mock).mockImplementation((_req, cb) => {
      cb.onComplete(
        {
          executiveSummary: 'Narrative explanation from model',
          overallSeverity: 'info',
          affectedResources: [],
          confirmedObservations: [],
          stronglySupportedConclusions: [],
          possibleExplanations: [],
          unknownInformation: ['Model response did not include machine-parseable structured JSON; raw narrative preserved.'],
          detectedIssues: [],
          rootCauseHypotheses: [],
          confidence: 'low',
          operationalImpact: 'Review the streamed narrative and deterministic evidence below.',
          recommendedFixes: [],
          suggestedQueries: [],
          verificationSteps: [],
          rawNarrative: '# Executive Summary\n\nNarrative explanation from model',
          generatedBy: 'llm',
          generatedAt: '2026-12-22T00:00:00Z',
        },
        0
      );
      return { cancel: jest.fn(), redactionCount: 0, tokensEstimated: 100 };
    });

    const critFallback: StructuredDiagnosticOutput = {
      ...fallback,
      overallSeverity: 'critical',
      operationalImpact: 'Service outage on payment-service',
      rootCauseHypotheses: [{ rank: 1, statement: 'DB pool exhaustion', confidence: 'high', supportingEvidence: ['HikariPool-1'], contradictingOrMissingEvidence: [] }],
    };

    const { result } = renderHook(() => useDiagnosticStream());
    act(() => {
      result.current.startStream(
        {
          title: 'Dash',
          taskType: 'dashboard',
          evidencePayload: {},
          deterministicFindings: {},
          redactionPolicy: settingsToRedactionPolicy(),
        },
        critFallback,
        true
      );
    });

    expect(result.current.state.structured?.overallSeverity).toBe('critical');
    expect(result.current.state.structured?.operationalImpact).toBe('Service outage on payment-service');
    expect(result.current.state.structured?.rootCauseHypotheses).toHaveLength(1);
    expect(result.current.state.structured?.rawNarrative).toContain('Narrative explanation from model');
  });

  it('extracts clean executiveSummary preview while compact JSON streams and merges deterministic arrays', () => {
    const critFallback: StructuredDiagnosticOutput = {
      ...fallback,
      overallSeverity: 'high',
      detectedIssues: [{ id: 'i-1', title: 'High error burst', severity: 'high', affectedComponent: 'api', category: 'error_spike', evidence: ['120 errors'], likelyCause: 'DB timeout', confidence: 'high' }],
      suggestedQueries: [{ label: 'Errors', datasourceType: 'loki', query: '{app="api"} |= "error"', purpose: 'inspect' }],
      verificationSteps: [{ description: 'Verify 5xx drops', query: 'rate(http_5xx[5m])', expectedOutcome: '<1%' }],
    };

    (streamDiagnosticAnalysis as jest.Mock).mockImplementation((_req, cb) => {
      cb.onChunk('<diagnostic_json>{"executiveSummary":"OpenSearch indicates payment-api');
      cb.onComplete(
        {
          executiveSummary: 'OpenSearch indicates payment-api HikariPool exhaustion.',
          overallSeverity: 'critical',
          affectedResources: ['payment-api'],
          confirmedObservations: [],
          stronglySupportedConclusions: [],
          possibleExplanations: [],
          unknownInformation: [],
          detectedIssues: [],
          rootCauseHypotheses: [{ rank: 1, statement: 'HikariPool exhaustion', confidence: 'high', supportingEvidence: ['98.9% pool usage'], contradictingOrMissingEvidence: [] }],
          confidence: 'high',
          operationalImpact: 'HTTP 503 surge',
          recommendedFixes: [],
          suggestedQueries: [],
          verificationSteps: [],
          generatedBy: 'llm',
          generatedAt: '2026-12-23T00:00:00Z',
        },
        0
      );
      return { cancel: jest.fn(), redactionCount: 0, tokensEstimated: 950 };
    });

    const { result } = renderHook(() => useDiagnosticStream());
    act(() => {
      result.current.startStream(
        {
          title: 'RCA',
          taskType: 'rca',
          evidencePayload: {},
          deterministicFindings: {},
          redactionPolicy: settingsToRedactionPolicy(),
        },
        critFallback,
        true
      );
    });

    expect(result.current.state.structured?.detectedIssues).toHaveLength(1);
    expect(result.current.state.structured?.suggestedQueries).toHaveLength(1);
    expect(result.current.state.structured?.verificationSteps).toHaveLength(1);
    expect(result.current.state.structured?.rootCauseHypotheses[0].statement).toBe('HikariPool exhaustion');
  });
});
