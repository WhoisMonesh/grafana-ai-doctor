import { DataFrame, DataSourcePluginMeta } from '@grafana/data';

/** Telemetry signal categories a Grafana data source can provide. */
export type TelemetryCapability =
  | 'metrics'
  | 'logs'
  | 'traces'
  | 'profiles'
  | 'sql'
  | 'events'
  | 'annotations'
  | 'alerts';

export const ALL_TELEMETRY_CAPABILITIES: readonly TelemetryCapability[] = [
  'metrics',
  'logs',
  'traces',
  'profiles',
  'sql',
  'events',
  'annotations',
  'alerts',
] as const;

/** Classification states for a specific data source capability. */
export type CapabilityStatus =
  | 'supported'
  | 'unsupported'
  | 'unknown'
  | 'configured_manually'
  | 'permission_denied'
  | 'connection_error';

/** Supported query dialects across built-in and third-party Grafana data sources. */
export type QueryLanguage =
  | 'promql'
  | 'logql'
  | 'lucene'
  | 'opensearch_dsl'
  | 'ppl'
  | 'sql'
  | 'cloudwatch_insights'
  | 'traceql'
  | 'influxql'
  | 'flux'
  | 'graphite'
  | 'datadog'
  | 'native'
  | 'unknown';

export type CapabilityConfidence = 'high' | 'medium' | 'low';

export type CapabilityDetectionSource =
  | 'plugin_meta'
  | 'runtime_api'
  | 'adapter'
  | 'probed'
  | 'manual';

export interface CapabilityDetail {
  capability: TelemetryCapability;
  status: CapabilityStatus;
  confidence: CapabilityConfidence;
  source: CapabilityDetectionSource;
  languages: QueryLanguage[];
  reason: string;
}

export type DataSourceConnectionStatus = 'healthy' | 'unavailable' | 'permission_denied' | 'unknown';

export type QueryValidationStatus = 'validated' | 'failed' | 'untested';

export interface RuntimeDatasourceFeatures {
  hasQuery: boolean;
  hasTestDatasource: boolean;
  hasQueryEditor: boolean;
  hasAnnotations: boolean;
  hasMetricFindQuery: boolean;
  hasLanguageProvider: boolean;
}

/** Normalized data source inventory item respecting RBAC & organization boundaries. */
export interface DiscoveredDataSource {
  uid: string;
  name: string;
  type: string;
  pluginName?: string;
  orgId?: number;
  isDefault: boolean;
  readOnly: boolean;
  url?: string;
  access?: string;
  adapterId: string;
  meta?: DataSourcePluginMeta;
  runtimeFeatures: RuntimeDatasourceFeatures;
  capabilities: Record<TelemetryCapability, CapabilityDetail>;
  supportedCapabilities: TelemetryCapability[];
  supportedLanguages: QueryLanguage[];
  connectionStatus: DataSourceConnectionStatus;
  connectionMessage?: string;
  queryValidationStatus: QueryValidationStatus;
  lastDiscoveredAt: string;
  lastTestedAt?: string;
  /** Non-secret structural config hints (never includes secureJsonData or secrets). */
  safeConfigHints?: {
    database?: string;
    index?: string;
    timeField?: string;
    defaultRegion?: string;
    version?: string;
  };
}

export interface ManualCapabilityOverride {
  supported?: TelemetryCapability[];
  unsupported?: TelemetryCapability[];
}

export interface NativeQueryEditorOptions {
  capability?: TelemetryCapability;
  language?: QueryLanguage;
  expression?: string;
  indexPattern?: string;
  timeField?: string;
  messageField?: string;
  severityField?: string;
  serviceField?: string;
  aggregation?: 'count' | 'avg' | 'max' | 'min' | 'percentiles' | 'date_histogram' | 'terms';
  metricField?: string;
  namespace?: string;
  metricName?: string;
  dimensions?: string;
  region?: string;
  logGroup?: string;
  rawTarget?: Record<string, unknown>;
}

export interface UniversalQueryRequest {
  datasourceUid: string;
  datasourceType?: string;
  capability?: TelemetryCapability;
  language?: QueryLanguage;
  expression: string;
  from: string;
  to: string;
  refId?: string;
  maxDataPoints?: number;
  maxLines?: number;
  scopedVars?: Record<string, unknown>;
  editorOptions?: NativeQueryEditorOptions;
  rawTarget?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface NormalizedQueryResponse {
  status: 'ok' | 'empty' | 'error';
  datasourceUid: string;
  datasourceType: string;
  capability: TelemetryCapability;
  language: QueryLanguage;
  frames: DataFrame[];
  errors: string[];
  partialWarnings: string[];
  durationMs: number;
  totalRows: number;
  logLines: Array<{ timestamp: string; line: string; labels: Record<string, string>; level?: string }>;
  numericSeriesCount: number;
  latestSampleTimestamp?: number | null;
}

export interface DiscoveredSchemaHints {
  metrics: string[];
  labelsOrFields: string[];
  indicesOrNamespaces: string[];
  services: string[];
}

export interface SavedQueryRecord {
  id: string;
  name: string;
  datasourceUid: string;
  datasourceType: string;
  capability: TelemetryCapability;
  language: QueryLanguage;
  expression: string;
  editorOptions?: NativeQueryEditorOptions;
  createdAt: string;
}
