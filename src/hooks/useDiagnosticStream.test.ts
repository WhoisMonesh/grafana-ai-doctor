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
});
