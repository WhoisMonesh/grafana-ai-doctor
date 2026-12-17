export type SeverityLevel = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type ConfidenceLevel = 'confirmed' | 'high' | 'medium' | 'low' | 'unknown';
export type ActionCategory =
  | 'informational'
  | 'recommended'
  | 'requires_admin_approval'
  | 'potentially_destructive';

export interface LlmAvailabilityStatus {
  installed: boolean;
  enabled: boolean;
  providerConfigured: boolean;
  ok: boolean;
  modelAvailable: {
    base: boolean;
    large: boolean;
  };
  error?: string;
  troubleshootingSteps: string[];
}

export interface McpAvailabilityStatus {
  enabled: boolean;
  connected: boolean;
  toolCount: number;
  toolNames: string[];
  fallbackActive: boolean;
  error?: string;
}

export interface DetectedIssue {
  id: string;
  title: string;
  severity: SeverityLevel;
  affectedComponent: string;
  category:
    | 'query_failure'
    | 'missing_data'
    | 'syntax_warning'
    | 'saturation'
    | 'error_spike'
    | 'latency_regression'
    | 'config_issue'
    | 'coverage_gap'
    | 'anomaly';
  evidence: string[];
  likelyCause: string;
  confidence: ConfidenceLevel;
}

export interface RootCauseHypothesis {
  rank: number;
  statement: string;
  confidence: ConfidenceLevel;
  supportingEvidence: string[];
  contradictingOrMissingEvidence: string[];
}

export interface RemediationAction {
  id: string;
  title: string;
  category: ActionCategory;
  affectedComponent: string;
  rationale: string;
  steps: string[];
  exampleQueryOrConfig?: string;
  risk: string;
  verificationProcedure: string;
}

export interface SuggestedQuery {
  label: string;
  datasourceType: string;
  query: string;
  purpose: string;
}

export interface VerificationStep {
  description: string;
  query?: string;
  expectedOutcome: string;
}

export interface StructuredDiagnosticOutput {
  executiveSummary: string;
  overallSeverity: SeverityLevel;
  affectedResources: string[];
  confirmedObservations: string[];
  stronglySupportedConclusions: string[];
  possibleExplanations: string[];
  unknownInformation: string[];
  detectedIssues: DetectedIssue[];
  rootCauseHypotheses: RootCauseHypothesis[];
  confidence: ConfidenceLevel;
  operationalImpact: string;
  recommendedFixes: RemediationAction[];
  suggestedQueries: SuggestedQuery[];
  verificationSteps: VerificationStep[];
  rawNarrative?: string;
  generatedBy: 'llm' | 'deterministic_fallback';
  generatedAt: string;
}

export interface LlmStreamProgress {
  status: 'idle' | 'checking' | 'streaming' | 'completed' | 'error' | 'cancelled';
  streamedText: string;
  structured?: StructuredDiagnosticOutput;
  error?: string;
  tokensEstimated?: number;
  redactionApplied: boolean;
  redactionCount: number;
}
