import {
  CorrelationLink,
  EvidenceRecord,
  RootCauseStatus,
  ServiceDependencyGraph,
  TelemetryCollectionMetadata,
  UnifiedIncidentTimelineEvent,
  ValidatedAiRcaResponse,
} from './correlation';
import { DashboardHealthScore, PanelDiagnosticFinding } from './diagnostics';
import {
  ConfidenceLevel,
  RemediationAction,
  SeverityLevel,
  StructuredDiagnosticOutput,
  VerificationStep,
} from './llm';
import { DetectedAnomaly } from './telemetry';

export interface RcaStepRecord {
  stepNumber: number;
  title: string;
  status: 'completed' | 'skipped' | 'unavailable';
  summary: string;
  evidenceRefs: string[];
}

export interface RcaInvestigationResult {
  investigationId: string;
  startedAt: string;
  completedAt: string;
  target: {
    type: 'dashboard' | 'panel' | 'service';
    dashboardUid?: string;
    dashboardTitle?: string;
    panelId?: number;
    panelTitle?: string;
    serviceName?: string;
  };
  issueWindow: {
    from: string;
    to: string;
  };
  baselineWindow: {
    from: string;
    to: string;
  };
  steps: RcaStepRecord[];
  baselineSelectionNote?: string;
  dataSourceCoverage?: string[];
  affectedServices?: string[];
  affectedInfrastructure?: string[];
  failureOrigin?: string;
  failurePropagationPath?: string[];
  detectionTime?: string;
  firstAbnormalityTime?: string;
  rootCauseStatus?: RootCauseStatus;
  rollbackConsiderations?: string[];
  baselineComparisons: Array<{
    metricOrPanel: string;
    baselineMean: number | null;
    affectedMean: number | null;
    changePercent: number | null;
    note: string;
  }>;
  evidenceRegistry?: EvidenceRecord[];
  correlations?: CorrelationLink[];
  timeline?: UnifiedIncidentTimelineEvent[];
  dependencyGraph?: ServiceDependencyGraph;
  collectionMetadata?: TelemetryCollectionMetadata;
  validatedAiRca?: ValidatedAiRcaResponse;
  structuredDiagnosis: StructuredDiagnosticOutput;
}

export interface InvestigationReport {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  orgId: number;
  kind: 'dashboard' | 'panel' | 'rca' | 'metrics' | 'logs' | 'traces' | 'anomaly';
  dashboardUid?: string;
  dashboardTitle?: string;
  panelId?: number;
  panelTitle?: string;
  timeRange: {
    from: string;
    to: string;
  };
  overallSeverity: SeverityLevel;
  confidence: ConfidenceLevel;
  healthScore?: DashboardHealthScore;
  findings: PanelDiagnosticFinding[];
  anomalies: DetectedAnomaly[];
  evidenceRegistry?: EvidenceRecord[];
  correlations?: CorrelationLink[];
  diagnosis: StructuredDiagnosticOutput;
  remediations: RemediationAction[];
  verificationSteps: VerificationStep[];
  llmUsed: boolean;
  mcpUsed: boolean;
}
