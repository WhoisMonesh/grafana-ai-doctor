import { DataFrame } from '@grafana/data';
import { DataFreshnessStatus } from './correlation';
import { RemediationAction, SeverityLevel, SuggestedQuery } from './llm';

export interface DashboardSummaryItem {
  uid: string;
  title: string;
  folderTitle?: string;
  tags: string[];
  url: string;
}

export interface DashboardVariableSnapshot {
  name: string;
  label?: string;
  type: string;
  currentText: string;
  currentValue: string;
  optionCount: number;
  isBroken: boolean;
  issueReason?: string;
}

export interface PanelQueryDefinition {
  refId: string;
  datasourceUid?: string;
  datasourceType?: string;
  rawExpr: string;
  format?: string;
  hidden?: boolean;
  rawTarget?: Record<string, unknown>;
}

export interface PanelNumericSeriesStat {
  fieldName: string;
  displayLabel?: string;
  labels?: Record<string, string>;
  min: number | null;
  max: number | null;
  mean: number | null;
  latest: number | null;
  p95?: number | null;
  stdDev: number | null;
  count: number;
}

export interface PanelDataSummary {
  frameCount: number;
  totalRows: number;
  nullValueCount: number;
  nanValueCount: number;
  fieldNames: string[];
  numericStats: PanelNumericSeriesStat[];
  sampleRows: Array<Record<string, string | number | null>>;
}

export interface PanelSnapshot {
  id: number;
  title: string;
  description?: string;
  type: string;
  datasourceRef?: {
    uid?: string;
    type?: string;
    name?: string;
  };
  targets: PanelQueryDefinition[];
  transformationsCount: number;
  unit?: string;
  thresholdsSummary?: string;
  timeRange: {
    from: string;
    to: string;
  };
  executionStatus: 'ok' | 'error' | 'empty' | 'not_executed';
  queryErrors: string[];
  partialQueryWarnings?: string[];
  queryDurationMs?: number;
  latestSampleTimestamp?: string;
  frames: DataFrame[];
  dataSummary: PanelDataSummary;
}

export interface PanelDiagnosticFinding {
  id: string;
  panelId: number;
  panelTitle: string;
  severity: SeverityLevel;
  category:
    | 'query_failure'
    | 'empty_data'
    | 'promql_issue'
    | 'logql_issue'
    | 'null_values'
    | 'threshold_config'
    | 'visualization_config'
    | 'saturation'
    | 'error_rate'
    | 'latency'
    | 'redundant_panel'
    | 'datasource_config'
    | 'coverage_gap';
  title: string;
  evidence: string;
  recommendation: string;
  suggestedQuery?: string;
}

export interface HealthFactor {
  name: string;
  weight: number;
  score: number;
  deduction: number;
  explanation: string;
}

export interface DashboardHealthScore {
  score: number;
  grade: 'healthy' | 'degraded' | 'critical' | 'insufficient_data';
  disclaimer: string;
  methodology?: string;
  dataCoveragePercent?: number;
  insufficientData?: boolean;
  freshnessStatus?: DataFreshnessStatus;
  unknownComponents?: string[];
  factors: HealthFactor[];
}

export interface DashboardSnapshot {
  uid: string;
  title: string;
  tags: string[];
  folderTitle?: string;
  timeRange: {
    from: string;
    to: string;
  };
  variables: DashboardVariableSnapshot[];
  annotations: Array<{
    time: number;
    text: string;
    tags: string[];
  }>;
  panels: PanelSnapshot[];
  collectedAt: string;
}

export interface GrafanaAlertSnapshot {
  fingerprint: string;
  name: string;
  state: 'active' | 'suppressed' | 'unprocessed' | string;
  severity: string;
  summary: string;
  labels: Record<string, string>;
  startsAt: string;
}

export interface DashboardDiagnosticResult {
  snapshot: DashboardSnapshot;
  healthScore: DashboardHealthScore;
  findings: PanelDiagnosticFinding[];
  coverageGaps: string[];
  redundantPanelGroups: string[];
  remediations: RemediationAction[];
  suggestedQueries: SuggestedQuery[];
}
