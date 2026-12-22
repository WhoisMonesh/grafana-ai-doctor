import { LabelMappingConfig } from './correlation';

export type PreferredModelTier = 'base' | 'large';
export type AnomalySensitivity = 'low' | 'medium' | 'high' | 'strict';

export interface RedactionPolicy {
  enabled: boolean;
  redactEmails: boolean;
  redactIps: boolean;
  redactTokensAndSecrets: boolean;
  customPatterns: string[];
}

export interface AppPluginSettings {
  enableMcp: boolean;
  preferredModel: PreferredModelTier;
  llmTimeoutMs: number;
  maxContextTokens: number;
  redactionEnabled: boolean;
  redactEmails: boolean;
  redactIps: boolean;
  customRedactPatterns: string[];
  anomalySensitivity: AnomalySensitivity;
  retentionDays: number;
  refreshIntervalSec?: number;
  labelMappings?: Partial<LabelMappingConfig>;
}

export interface BackendHealthCapabilities {
  status: 'ok' | 'degraded';
  pluginVersion: string;
  userLogin: string;
  userRole: string;
  orgId: number;
  permissions: {
    canReadDashboards: boolean;
    canQueryDatasources: boolean;
    canManageReports: boolean;
    isAdmin: boolean;
  };
  retentionDays: number;
  redactionActive: boolean;
}
