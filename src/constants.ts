import pluginJson from './plugin.json';

export const PLUGIN_ID = pluginJson.id;
export const PLUGIN_NAME = pluginJson.name;
export const PLUGIN_BASE_URL = `/a/${pluginJson.id}`;

export enum ROUTES {
  Overview = 'overview',
  Dashboards = 'dashboards',
  Panels = 'panels',
  RCA = 'rca',
  Metrics = 'metrics',
  Logs = 'logs',
  Traces = 'traces',
  Anomalies = 'anomalies',
  Reports = 'reports',
}

export const DEFAULT_APP_SETTINGS = {
  enableMcp: true,
  preferredModel: 'base' as const,
  llmTimeoutMs: 60000,
  maxContextTokens: 6000,
  redactionEnabled: true,
  redactEmails: true,
  redactIps: false,
  customRedactPatterns: [] as string[],
  anomalySensitivity: 'medium' as const,
  retentionDays: 30,
};
