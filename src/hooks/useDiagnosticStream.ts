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
  const throttleTimerRef = useRef<number | null>(null);
  const pendingChunkRef = useRef<string | null>(null);
  const lastFlushRef = useRef<number>(0);

  const clearThrottle = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      window.clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    pendingChunkRef.current = null;
  }, []);

  const cancel = useCallback(() => {
    clearThrottle();
    if (cancelRef.current) {
      cancelRef.current();
      cancelRef.current = null;
      setState((prev) => ({
        ...prev,
        status: prev.status === 'streaming' ? 'cancelled' : prev.status,
      }));
    }
  }, [clearThrottle]);

  useEffect(() => {
    return () => {
      clearThrottle();
      cancelRef.current?.();
    };
  }, [clearThrottle]);

  const startStream = useCallback(
    (
      req: DiagnosticPromptRequest,
      fallbackOutput: StructuredDiagnosticOutput,
      llmEnabled: boolean
    ) => {
      clearThrottle();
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

      lastFlushRef.current = 0;
      setState({
        status: 'streaming',
        streamedText: '',
        redactionApplied: req.redactionPolicy.enabled,
        redactionCount: 0,
      });

      let handle: ReturnType<typeof streamDiagnosticAnalysis> | undefined;
      handle = streamDiagnosticAnalysis(req, {
        onChunk: (accumulatedText) => {
          const readablePreview = formatStreamingPreview(accumulatedText);
          const now = Date.now();
          if (lastFlushRef.current === 0 || now - lastFlushRef.current >= 75) {
            lastFlushRef.current = now;
            pendingChunkRef.current = null;
            if (throttleTimerRef.current !== null) {
              window.clearTimeout(throttleTimerRef.current);
              throttleTimerRef.current = null;
            }
            setState((prev) => ({
              ...prev,
              status: 'streaming',
              streamedText: readablePreview,
            }));
            return;
          }
          pendingChunkRef.current = readablePreview;
          if (throttleTimerRef.current === null) {
            throttleTimerRef.current = window.setTimeout(() => {
              throttleTimerRef.current = null;
              const buffered = pendingChunkRef.current;
              pendingChunkRef.current = null;
              if (buffered !== null) {
                lastFlushRef.current = Date.now();
                setState((prev) =>
                  prev.status === 'streaming' ? { ...prev, streamedText: buffered } : prev
                );
              }
            }, 75);
          }
        },
        onComplete: (structured, redactionCount) => {
          clearThrottle();
          cancelRef.current = null;
          setState((prev) => ({
            ...prev,
            status: 'completed',
            streamedText: structured.rawNarrative || structured.executiveSummary,
            structured: mergeWithFallback(structured, fallbackOutput),
            tokensEstimated: handle?.tokensEstimated ?? prev.tokensEstimated,
            redactionApplied: req.redactionPolicy.enabled,
            redactionCount,
          }));
        },
        onError: (err) => {
          clearThrottle();
          cancelRef.current = null;
          setState((prev) => ({
            ...prev,
            status: 'error',
            streamedText: fallbackOutput.executiveSummary,
            structured: fallbackOutput,
            error: `${err.message} (Displayed deterministic fallback report instead.)`,
            tokensEstimated: handle?.tokensEstimated ?? prev.tokensEstimated,
            redactionApplied: req.redactionPolicy.enabled,
            redactionCount: handle?.redactionCount ?? prev.redactionCount,
          }));
        },
      });

      cancelRef.current = handle.cancel;
      setState((prev) => ({
        ...prev,
        tokensEstimated: handle.tokensEstimated,
        redactionCount: handle.redactionCount,
      }));
    },
    [clearThrottle]
  );

  const reset = useCallback(() => {
    clearThrottle();
    cancelRef.current?.();
    cancelRef.current = null;
    setState(INITIAL_STATE);
  }, [clearThrottle]);

  return { state, startStream, cancel, reset };
}

function formatStreamingPreview(raw: string): string {
  const execMatch = raw.match(/"executiveSummary"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);
  if (execMatch?.[1]) {
    try {
      return JSON.parse(`"${execMatch[1].replace(/\n/g, '\\n')}"`) as string;
    } catch {
      return execMatch[1].replace(/\\"/g, '"').replace(/\\n/g, '\n');
    }
  }
  return raw;
}

function mergeWithFallback(
  llmOut: StructuredDiagnosticOutput,
  fallback: StructuredDiagnosticOutput
): StructuredDiagnosticOutput {
  const llmHasStructured =
    llmOut.detectedIssues.length > 0 ||
    llmOut.rootCauseHypotheses.length > 0 ||
    llmOut.recommendedFixes.length > 0 ||
    (llmOut.affectedResources.length > 0 && llmOut.executiveSummary.length > 20);
  const keepSummary =
    llmOut.executiveSummary && !/^#{1,6}\s+/.test(llmOut.executiveSummary) && llmOut.executiveSummary !== 'Analysis completed.'
      ? llmOut.executiveSummary
      : fallback.executiveSummary;

  return {
    ...llmOut,
    executiveSummary: keepSummary,
    overallSeverity: llmHasStructured && llmOut.overallSeverity !== 'info' ? llmOut.overallSeverity : fallback.overallSeverity,
    confidence: llmHasStructured && llmOut.confidence !== 'low' ? llmOut.confidence : fallback.confidence,
    affectedResources: llmOut.affectedResources.length > 0 ? llmOut.affectedResources : fallback.affectedResources,
    operationalImpact:
      llmHasStructured && llmOut.operationalImpact !== 'Review the streamed narrative and deterministic evidence below.'
        ? llmOut.operationalImpact
        : fallback.operationalImpact,
    confirmedObservations: Array.from(
      new Set([...fallback.confirmedObservations, ...llmOut.confirmedObservations])
    ),
    stronglySupportedConclusions:
      llmOut.stronglySupportedConclusions.length > 0
        ? llmOut.stronglySupportedConclusions
        : fallback.stronglySupportedConclusions,
    possibleExplanations:
      llmOut.possibleExplanations.length > 0 ? llmOut.possibleExplanations : fallback.possibleExplanations,
    unknownInformation: Array.from(
      new Set([...fallback.unknownInformation, ...llmOut.unknownInformation])
    ),
    rootCauseHypotheses:
      llmOut.rootCauseHypotheses.length > 0 ? llmOut.rootCauseHypotheses : fallback.rootCauseHypotheses,
    detectedIssues: llmOut.detectedIssues.length > 0 ? llmOut.detectedIssues : fallback.detectedIssues,
    recommendedFixes: llmOut.recommendedFixes.length > 0 ? llmOut.recommendedFixes : fallback.recommendedFixes,
    suggestedQueries: llmOut.suggestedQueries.length > 0 ? llmOut.suggestedQueries : fallback.suggestedQueries,
    verificationSteps: llmOut.verificationSteps.length > 0 ? llmOut.verificationSteps : fallback.verificationSteps,
  };
}
