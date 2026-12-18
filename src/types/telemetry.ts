import { SeverityLevel } from './llm';

export interface DatasourceHealthItem {
  uid: string;
  name: string;
  type: string;
  url?: string;
  isDefault: boolean;
  readOnly: boolean;
  healthStatus: 'ok' | 'error' | 'unknown';
  healthMessage?: string;
  checkedAt: string;
}

export interface DiscoveredMetricSummary {
  name: string;
  type?: string;
  help?: string;
  labels: string[];
  category:
    | 'cpu'
    | 'memory'
    | 'disk'
    | 'network'
    | 'http_rate'
    | 'errors'
    | 'latency'
    | 'database'
    | 'kubernetes'
    | 'availability'
    | 'other';
}

export interface MetricsAnalysisResult {
  datasourceUid: string;
  datasourceName: string;
  datasourceType: string;
  discoveredMetricCount: number;
  discoveredMetrics: DiscoveredMetricSummary[];
  executedChecks: Array<{
    label: string;
    query: string;
    status: 'ok' | 'error' | 'empty';
    latestValue?: number | null;
    unit?: string;
    error?: string;
  }>;
  findings: string[];
  generatedQueries: Array<{
    title: string;
    query: string;
    purpose: string;
  }>;
}

export interface LogCluster {
  fingerprint: string;
  pattern: string;
  severity: SeverityLevel;
  count: number;
  firstSeen: string;
  lastSeen: string;
  labels: Record<string, string>;
  redactedExampleLine: string;
  category:
    | 'exception'
    | 'timeout'
    | 'auth_failure'
    | 'database'
    | 'oom'
    | 'k8s_pod'
    | 'crash'
    | 'deployment'
    | 'disk_io'
    | 'other';
}

export interface LogsAnalysisResult {
  datasourceUid: string;
  datasourceName: string;
  queryUsed: string;
  totalLinesAnalyzed: number;
  errorLineCount: number;
  redactedItemsCount: number;
  clusters: LogCluster[];
  timeBuckets?: Array<{
    timestamp: string;
    total: number;
    errors: number;
  }>;
  topLabels?: Array<{
    label: string;
    value: string;
    count: number;
  }>;
  suggestedQueries: Array<{
    title: string;
    query: string;
    purpose: string;
  }>;
}

export interface TraceSpanIssue {
  traceId: string;
  spanId: string;
  serviceName: string;
  operationName: string;
  durationMs: number;
  statusCode: string;
  errorMessage?: string;
  category: 'slow_span' | 'failed_span' | 'db_bottleneck' | 'external_api_delay';
}

export interface TraceAnalysisResult {
  datasourceUid: string;
  datasourceName: string;
  tracesAnalyzed: number;
  failedTracesCount: number;
  p95DurationMs: number | null;
  maxDurationMs: number | null;
  serviceDependencies: Array<{
    parent: string;
    child: string;
    callCount: number;
    errorCount: number;
  }>;
  serviceStats?: Array<{
    serviceName: string;
    spanCount: number;
    errorCount: number;
    p95Ms: number;
    maxMs: number;
  }>;
  spanIssues: TraceSpanIssue[];
  correlatedSignals: string[];
}

export type AnomalyAlgorithm = 'combined' | 'mad' | 'zscore' | 'saturation_only';

export interface AnomalyDetectionConfig {
  sensitivity: 'low' | 'medium' | 'high' | 'strict';
  windowMinutes: number;
  zScoreThreshold: number;
  minPoints: number;
  algorithm?: AnomalyAlgorithm;
  baselineRatio?: number;
}

export interface DetectedAnomaly {
  id: string;
  seriesName: string;
  panelTitle?: string;
  type:
    | 'sudden_spike'
    | 'sudden_drop'
    | 'baseline_deviation'
    | 'error_rate_surge'
    | 'latency_regression'
    | 'resource_saturation'
    | 'missing_telemetry'
    | 'repeated_failure';
  severity: SeverityLevel;
  timestamp: string;
  observedValue: number | null;
  baselineMean: number;
  baselineStdDev: number;
  zScore: number | null;
  deviationPercent: number | null;
  evidence: string;
}
