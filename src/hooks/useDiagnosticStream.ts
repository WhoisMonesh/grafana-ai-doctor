import { useCallback, useEffect, useRef, useState } from 'react';
import { LlmStreamProgress, StructuredDiagnosticOutput } from '../types';
import { DiagnosticPromptRequest, streamDiagnosticAnalysis } from '../services/llm/llmService';

const INITIAL_STATE: LlmStreamProgress = {
  status: 'idle',
  streamedText: '',
  redactionApplied: true,
  redactionCount: 0,
};

export function useDiagnosticStream() {
  const [state, setState] = useState<LlmStreamProgress>(INITIAL_STATE);
  const cancelRef = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    if (cancelRef.current) {
      cancelRef.current();
      cancelRef.current = null;
      setState((prev) => ({
        ...prev,
        status: prev.status === 'streaming' ? 'cancelled' : prev.status,
      }));
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelRef.current?.();
    };
  }, []);

  const startStream = useCallback(
    (
      req: DiagnosticPromptRequest,
      fallbackOutput: StructuredDiagnosticOutput,
      llmEnabled: boolean
    ) => {
      cancelRef.current?.();

      if (!llmEnabled) {
        setState({
          status: 'completed',
          streamedText: fallbackOutput.executiveSummary,
          structured: fallbackOutput,
          redactionApplied: req.redactionPolicy.enabled,
          redactionCount: 0,
        });
        return;
      }

      setState({
        status: 'streaming',
        streamedText: '',
        redactionApplied: req.redactionPolicy.enabled,
        redactionCount: 0,
      });

      const handle = streamDiagnosticAnalysis(req, {
        onChunk: (accumulatedText) => {
          setState((prev) => ({
            ...prev,
            status: 'streaming',
            streamedText: accumulatedText,
          }));
        },
        onComplete: (structured, redactionCount) => {
          cancelRef.current = null;
          setState({
            status: 'completed',
            streamedText: structured.rawNarrative || structured.executiveSummary,
            structured: mergeWithFallback(structured, fallbackOutput),
            tokensEstimated: handle.tokensEstimated,
            redactionApplied: req.redactionPolicy.enabled,
            redactionCount,
          });
        },
        onError: (err) => {
          cancelRef.current = null;
          setState({
            status: 'error',
            streamedText: fallbackOutput.executiveSummary,
            structured: fallbackOutput,
            error: `${err.message} (Displayed deterministic fallback report instead.)`,
            tokensEstimated: handle.tokensEstimated,
            redactionApplied: req.redactionPolicy.enabled,
            redactionCount: handle.redactionCount,
          });
        },
      });

      cancelRef.current = handle.cancel;
      setState((prev) => ({
        ...prev,
        tokensEstimated: handle.tokensEstimated,
        redactionCount: handle.redactionCount,
      }));
    },
    []
  );

  const reset = useCallback(() => {
    cancelRef.current?.();
    cancelRef.current = null;
    setState(INITIAL_STATE);
  }, []);

  return { state, startStream, cancel, reset };
}

function mergeWithFallback(
  llmOut: StructuredDiagnosticOutput,
  fallback: StructuredDiagnosticOutput
): StructuredDiagnosticOutput {
  return {
    ...llmOut,
    confirmedObservations: Array.from(
      new Set([...fallback.confirmedObservations, ...llmOut.confirmedObservations])
    ),
    detectedIssues: llmOut.detectedIssues.length > 0 ? llmOut.detectedIssues : fallback.detectedIssues,
    recommendedFixes: llmOut.recommendedFixes.length > 0 ? llmOut.recommendedFixes : fallback.recommendedFixes,
    suggestedQueries: llmOut.suggestedQueries.length > 0 ? llmOut.suggestedQueries : fallback.suggestedQueries,
    verificationSteps: llmOut.verificationSteps.length > 0 ? llmOut.verificationSteps : fallback.verificationSteps,
  };
}
