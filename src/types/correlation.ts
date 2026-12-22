import { RemediationAction, SeverityLevel, VerificationStep } from './llm';

export type TelemetrySignalType = 'metric' | 'log' | 'trace' | 'anomaly' | 'alert' | 'correlation';

export type DataFreshnessStatus = 'fresh' | 'stale' | 'delayed' | 'empty' | 'partial' | 'error';

export type DataQualityState = 'complete' | 'sampled' | 'stale' | 'partial' | 'missing';

export interface TelemetryCollectionMetadata {
  collectedAt: string;
  queryDurationMs: number;
  freshnessStatus: DataFreshnessStatus;
  latestSampleAgeSec: number | null;
  cacheHit: boolean;
  deduplicated: boolean;
  cancelled: boolean;
  sampled: boolean;
  samplingNote?: string;
  missingSignals: string[];
  errors: string[];
}

export interface LabelMappingConfig {
  serviceKeys: string[];
  appKeys: string[];
  envKeys: string[];
  clusterKeys: string[];
  namespaceKeys: string[];
  podKeys: string[];
  containerKeys: string[];
  nodeKeys: string[];
  hostKeys: string[];
  instanceKeys: string[];
  regionKeys: string[];
  zoneKeys: string[];
  traceIdKeys: string[];
  spanIdKeys: string[];
  requestIdKeys: string[];
  correlationIdKeys: string[];
  versionKeys: string[];
}

export interface NormalizedCorrelationDimensions {
  service?: string;
  app?: string;
  environment?: string;
  cluster?: string;
  namespace?: string;
  workload?: string;
  pod?: string;
  container?: string;
  node?: string;
  hostname?: string;
  instance?: string;
  region?: string;
  availabilityZone?: string;
  traceId?: string;
  spanId?: string;
  requestId?: string;
  correlationId?: string;
  deploymentVersion?: string;
  httpStatusCode?: string;
  errorType?: string;
  resourceAttributes: Record<string, string>;
}

export interface EvidenceRecord {
  id: string; // e.g. MET-001, LOG-001, TRC-001, COR-001, ANM-001
  signalType: TelemetrySignalType;
  datasourceUid: string;
  datasourceName?: string;
  service: string;
  resourceIdentity: string;
  timestamp: string;
  timeRange: { from: string; to: string };
  queryRef: string;
  observedValue: string;
  baselineValue?: string;
  sanitizedSummary: string;
  correlationIds: string[];
  dimensions?: Partial<NormalizedCorrelationDimensions>;
  dataQuality: DataQualityState;
  retrievedAt: string;
}

export type CorrelationStrength = 'strong' | 'moderate' | 'weak';

export interface CorrelationLink {
  id: string;
  evidenceId: string; // COR-NNN
  sourceEvidenceId: string;
  targetEvidenceId: string;
  sourceSignal: TelemetrySignalType;
  targetSignal: TelemetrySignalType;
  strength: CorrelationStrength;
  relationshipType: 'direct_trace_id' | 'service_pod_window' | 'service_time_window' | 'timestamp_only';
  isDirect: boolean;
  matchedDimensions: string[];
  reason: string;
  causalDisclaimer: string;
}

export interface UnifiedIncidentTimelineEvent {
  id: string;
  timestamp: string;
  signalType: TelemetrySignalType | 'incident';
  title: string;
  detail: string;
  service: string;
  severity: SeverityLevel;
  evidenceId?: string;
}

export type DependencyNodeKind = 'service' | 'database' | 'queue' | 'external_api' | 'infrastructure';

export interface ServiceDependencyNode {
  id: string;
  label: string;
  kind: DependencyNodeKind;
  requestCount: number;
  errorCount: number;
  errorRatePercent: number;
  p95LatencyMs: number | null;
  maxLatencyMs: number | null;
  suspectedOrigin: boolean;
  affectedUpstream: boolean;
  telemetryCoverage: Array<'metrics' | 'logs' | 'traces'>;
  evidenceIds: string[];
  observed: boolean;
}

export interface ServiceDependencyEdge {
  id: string;
  source: string;
  target: string;
  callCount: number;
  errorCount: number;
  errorRatePercent: number;
  p95LatencyMs: number | null;
  observed: boolean; // Distinguishes direct trace observation from inferred cross-signal linkage
  reason: string;
}

export interface ServiceDependencyGraph {
  nodes: ServiceDependencyNode[];
  edges: ServiceDependencyEdge[];
  suspectedOriginService?: string;
  propagationPath: string[];
  inferredCount: number;
  observedCount: number;
}

export type RootCauseStatus =
  | 'confirmed_observation'
  | 'strongly_supported_hypothesis'
  | 'possible_hypothesis'
  | 'unsupported_hypothesis'
  | 'unknown'
  | 'insufficient_evidence';

export interface ValidatedAiRcaResponse {
  incident_summary: string;
  primary_hypothesis: string;
  root_cause_status: RootCauseStatus;
  supporting_evidence_ids: string[];
  contradicting_evidence_ids: string[];
  rejected_claims: string[];
  alternative_hypotheses: Array<{
    statement: string;
    status: RootCauseStatus;
    supporting_evidence_ids: string[];
    reason: string;
  }>;
  failure_sequence: string[];
  affected_services: string[];
  impact: string;
  confidence_level: 'confirmed' | 'high' | 'medium' | 'low' | 'unknown';
  confidence_explanation: string;
  missing_information: string[];
  immediate_actions: RemediationAction[];
  long_term_actions: RemediationAction[];
  validation_steps: VerificationStep[];
}

export type CorrelationAlgorithmName =
  | 'pearson'
  | 'spearman'
  | 'cross_correlation_lag'
  | 'event_coincidence'
  | 'change_point_alignment'
  | 'rolling_correlation'
  | 'service_identity';

export type SignalPrecedence =
  | 'metrics_preceded_logs'
  | 'logs_preceded_metrics'
  | 'simultaneous'
  | 'insufficient_samples';

export interface StatisticalCorrelationMetric {
  method: CorrelationAlgorithmName;
  sampleCount: number;
  samplingIntervalSec: number;
  timeLagSec: number;
  precedence: SignalPrecedence;
  coefficient: number | null; // Pearson / Spearman / Cross-corr peak
  coincidenceScore?: number | null;
  missingDataPercent: number;
  limitations: string[];
  causalDisclaimer: string;
}

export interface SynchronizedBucketPoint {
  timestampMs: number;
  timestampIso: string;
  metricValue: number | null;
  baselineMetricValue: number | null;
  metricSeriesName?: string;
  logTotal: number;
  logErrorCount: number;
  logBaselineErrorCount: number | null;
  rollingCorrelation: number | null;
  trafficAdjustedErrorRatio: number | null;
  hasMetricAnomaly: boolean;
  hasLogBurst: boolean;
  hasTraceError: boolean;
  annotationLabel?: string;
  matchedLogSignatures: string[];
}

export interface LogsMetricsCorrelationRow {
  correlationId: string;
  metricName: string;
  metricQuery: string;
  logSignature: string;
  logQuery: string;
  logFingerprint: string;
  service: string;
  environment: string;
  metricBaseline: number | null;
  currentMetricValue: number | null;
  metricDeviationPercent: number | null;
  logBaselineFrequency: number | null;
  currentLogFrequency: number;
  firstAbnormalTimestamp: string;
  correlationStrength: CorrelationStrength;
  evidenceQuality: DataQualityState;
  probableRelationship: string;
  investigationStatus: 'open' | 'confirmed_correlated' | 'inconclusive' | 'insufficient_data';
  statistics: StatisticalCorrelationMetric;
  supportingEvidenceIds: string[];
}

export interface DeploymentRegressionFinding {
  detected: boolean;
  versionOrAnnotation?: string;
  deployTimestamp?: string;
  newErrorSignaturesCount: number;
  metricDeltaPercent: number | null;
  traceLatencyDeltaPercent: number | null;
  assessment: 'supported_regression_hypothesis' | 'coincidental_or_unconfirmed' | 'no_deployment_markers';
  explanation: string;
  evidenceIds: string[];
}

export interface CorrelatedAiReport {
  summary: string;
  rootCauseAssessment: string;
  confidenceCategory: 'confirmed' | 'strongly_supported' | 'possible' | 'insufficient_evidence' | 'rejected';
  answers: Array<{ question: string; answer: string; evidenceIds: string[] }>;
  deploymentRegression?: DeploymentRegressionFinding;
  contradictoryEvidence: string[];
  missingInformation: string[];
  generatedBy: 'llm' | 'deterministic_fallback';
}

export interface CorrelatedIncidentGroup {
  incidentId: string;
  title: string;
  service: string;
  environment: string;
  severity: SeverityLevel;
  status: 'active' | 'investigating' | 'resolved';
  firstSeen: string;
  lastSeen: string;
  recurrenceCount: number;
  evidenceIds: string[];
  metricSignals: string[];
  logSignatures: string[];
  traceIds: string[];
  correlationStrength: CorrelationStrength;
  summary: string;
}

export interface PredictiveForecastResult {
  id: string;
  metricName: string;
  service: string;
  category:
    | 'memory_exhaustion'
    | 'disk_exhaustion'
    | 'queue_backlog'
    | 'connection_pool_saturation'
    | 'latency_trend'
    | 'error_rate_trend'
    | 'capacity_risk';
  currentValue: number;
  slopePerHour: number;
  rSquared: number;
  horizonMinutes: number;
  predictedValueAtHorizon: number;
  predictionIntervalLow: number;
  predictionIntervalHigh: number;
  estimatedThresholdBreachHours: number | null;
  thresholdTarget?: number;
  unit?: string;
  dataQuality: 'reliable' | 'low_confidence' | 'suppressed_insufficient_history';
  assumptions: string[];
  explanation: string;
  suppressedReason?: string;
}

export interface GoldenSignalsSummary {
  service: string;
  datasourceUid: string;
  latencyP95Ms: number | null;
  trafficRps: number | null;
  errorRatePercent: number | null;
  saturationPercent: number | null;
  sloTargetPercent: number;
  errorBudgetRemainingPercent: number | null;
  burnRate: number | null;
  burnRateStatus: 'healthy' | 'slow_burn' | 'fast_burn' | 'unavailable';
  status: 'healthy' | 'degraded' | 'critical' | 'insufficient_data';
  discoveredQueries: Array<{ signal: 'latency' | 'traffic' | 'errors' | 'saturation'; query: string }>;
  explanation: string;
}
