import pluginJson from './plugin.json';

export const PLUGIN_ID = pluginJson.id;
export const PLUGIN_NAME = pluginJson.name;
export const PLUGIN_BASE_URL = `/a/${pluginJson.id}`;

export enum ROUTES {
  Overview = 'overview',
  DataSources = 'data-sources',
  Dashboards = 'dashboards',
  Panels = 'panels',
  RCA = 'rca',
  Metrics = 'metrics',
  Logs = 'logs',
  Traces = 'traces',
  LogsMetricsCorrelation = 'logs-metrics-correlation',
  MultiSignalCorrelation = 'multi-signal-correlation',
  Anomalies = 'anomalies',
  DependencyMap = 'dependency-map',
  LiveMonitor = 'live-monitor',
  Predictive = 'predictive',
  Reports = 'reports',
}

export const DEFAULT_APP_SETTINGS = {
  enableMcp: true,
  preferredModel: 'base' as const,
  llmTimeoutMs: 30000,
  maxContextTokens: 2000,
  redactionEnabled: true,
  redactEmails: true,
  redactIps: false,
  customRedactPatterns: [] as string[],
  anomalySensitivity: 'medium' as const,
  retentionDays: 30,
  requireExternalAiConsent: false,
};
