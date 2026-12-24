import { DataSourceApi } from '@grafana/data';
import { getBackendSrv, getDataSourceSrv } from '@grafana/runtime';
import {
  ALL_TELEMETRY_CAPABILITIES,
  CapabilityDetail,
  CapabilityStatus,
  DataSourceConnectionStatus,
  DiscoveredDataSource,
  ManualCapabilityOverride,
  QueryValidationStatus,
  RuntimeDatasourceFeatures,
  TelemetryCapability,
} from '../../types';
import { defaultProviderAdapterRegistry, ProviderAdapterRegistry } from './adapters/adapterRegistry';
import { RawDatasourceMetaContext } from './adapters/types';

const MANUAL_CAP_STORAGE_PREFIX = 'grafana-ai-doctor:ds-manual-caps:v1';

export function readManualCapabilitiesMap(orgId = 0): Record<string, ManualCapabilityOverride> {
  try {
    const raw = window.localStorage.getItem(`${MANUAL_CAP_STORAGE_PREFIX}:${orgId}`);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, ManualCapabilityOverride>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeManualCapabilityOverride(
  uid: string,
  override: ManualCapabilityOverride,
  orgId = 0
): Record<string, ManualCapabilityOverride> {
  const existing = readManualCapabilitiesMap(orgId);
  const cleanedSupported = Array.from(new Set(override.supported ?? []));
  const cleanedUnsupported = Array.from(new Set((override.unsupported ?? []).filter((c) => !cleanedSupported.includes(c))));
  if (cleanedSupported.length === 0 && cleanedUnsupported.length === 0) {
    delete existing[uid];
  } else {
    existing[uid] = {
      ...(cleanedSupported.length > 0 ? { supported: cleanedSupported } : {}),
      ...(cleanedUnsupported.length > 0 ? { unsupported: cleanedUnsupported } : {}),
    };
  }
  try {
    window.localStorage.setItem(`${MANUAL_CAP_STORAGE_PREFIX}:${orgId}`, JSON.stringify(existing));
  } catch {
    // Ignore storage quota failures
  }
  return existing;
}

function classifyHttpOrRuntimeError(err: unknown): {
  connectionStatus: DataSourceConnectionStatus;
  capabilityErrorStatus: 'permission_denied' | 'connection_error';
  message: string;
} {
  const status = (err as { status?: number; data?: { message?: string } })?.status;
  const msg =
    (err as { data?: { message?: string }; message?: string })?.data?.message ||
    (err instanceof Error ? err.message : String(err || 'Data source check failed'));
  const lower = msg.toLowerCase();
  if (status === 401 || status === 403 || /unauthorized|forbidden|permission denied|access denied/.test(lower)) {
    return {
      connectionStatus: 'permission_denied',
      capabilityErrorStatus: 'permission_denied',
      message: msg,
    };
  }
  return {
    connectionStatus: 'unavailable',
    capabilityErrorStatus: 'connection_error',
    message: msg,
  };
}

/**
 * Layered capability detection engine inspecting Grafana plugin metadata, runtime DataSourceApi
 * interfaces, extensible ProviderAdapters, bounded read-only health/query probes, and manual overrides.
 */
export class CapabilityDetectionService {
  constructor(private readonly registry: ProviderAdapterRegistry = defaultProviderAdapterRegistry) {}

  async detect(
    ctx: RawDatasourceMetaContext,
    options: {
      probeRuntime?: boolean;
      checkHealth?: boolean;
      manualOverride?: ManualCapabilityOverride;
      settingsOverride?: ManualCapabilityOverride;
      orgId?: number;
    } = {}
  ): Promise<{
    adapterId: string;
    runtimeFeatures: RuntimeDatasourceFeatures;
    capabilities: Record<TelemetryCapability, CapabilityDetail>;
    supportedCapabilities: TelemetryCapability[];
    connectionStatus: DataSourceConnectionStatus;
    connectionMessage?: string;
    queryValidationStatus: QueryValidationStatus;
    lastTestedAt?: string;
  }> {
    let runtimeInstance: Partial<DataSourceApi> | undefined = ctx.runtimeInstance;
    let connectionStatus: DataSourceConnectionStatus = 'unknown';
    let connectionMessage: string | undefined;
    let queryValidationStatus: QueryValidationStatus = 'untested';
    let lastTestedAt: string | undefined;

    if (options.probeRuntime && !runtimeInstance) {
      try {
        runtimeInstance = await getDataSourceSrv().get(ctx.uid);
      } catch (err) {
        const classified = classifyHttpOrRuntimeError(err);
        if (classified.connectionStatus === 'permission_denied') {
          connectionStatus = 'permission_denied';
          connectionMessage = classified.message;
        }
      }
    }

    const fullCtx: RawDatasourceMetaContext = { ...ctx, runtimeInstance };
    const adapter = this.registry.resolveAdapter(fullCtx);
    const capabilities = this.registry.getSupportedCapabilities(fullCtx);

    // Layer 2: Refine with plugin metadata flags & live runtime interface signals when available
    if (ctx.meta) {
      if (ctx.meta.metrics && capabilities.metrics.status === 'unknown') {
        capabilities.metrics = {
          capability: 'metrics',
          status: 'supported',
          confidence: 'high',
          source: 'plugin_meta',
          languages: capabilities.metrics.languages.length ? capabilities.metrics.languages : ['native'],
          reason: 'Grafana plugin metadata declares metrics=true.',
        };
      }
      if (ctx.meta.logs && capabilities.logs.status === 'unknown') {
        capabilities.logs = {
          capability: 'logs',
          status: 'supported',
          confidence: 'high',
          source: 'plugin_meta',
          languages: capabilities.logs.languages.length ? capabilities.logs.languages : ['native'],
          reason: 'Grafana plugin metadata declares logs=true.',
        };
      }
      if (ctx.meta.tracing && capabilities.traces.status !== 'supported') {
        capabilities.traces = {
          capability: 'traces',
          status: 'supported',
          confidence: 'high',
          source: 'plugin_meta',
          languages: capabilities.traces.languages.length ? capabilities.traces.languages : ['native'],
          reason: 'Grafana plugin metadata declares tracing=true.',
        };
      }
      if (ctx.meta.annotations && capabilities.annotations.status === 'unknown') {
        capabilities.annotations = {
          capability: 'annotations',
          status: 'supported',
          confidence: 'medium',
          source: 'plugin_meta',
          languages: ['native'],
          reason: 'Grafana plugin metadata declares annotations=true.',
        };
      }
      if (ctx.meta.alerting && capabilities.alerts.status === 'unknown') {
        capabilities.alerts = {
          capability: 'alerts',
          status: 'supported',
          confidence: 'medium',
          source: 'plugin_meta',
          languages: ['native'],
          reason: 'Grafana plugin metadata declares alerting=true.',
        };
      }
    }

    const runtimeFeatures: RuntimeDatasourceFeatures = {
      hasQuery: typeof runtimeInstance?.query === 'function' || Boolean(ctx.meta?.metrics || ctx.meta?.logs || ctx.meta?.tracing),
      hasTestDatasource: typeof runtimeInstance?.testDatasource === 'function' || Boolean(ctx.meta?.backend),
      hasQueryEditor: Boolean(runtimeInstance?.components?.QueryEditor || ctx.meta?.backend),
      hasAnnotations: Boolean(runtimeInstance?.annotations || ctx.meta?.annotations),
      hasMetricFindQuery: typeof runtimeInstance?.metricFindQuery === 'function',
      hasLanguageProvider: Boolean(runtimeInstance?.languageProvider),
    };

    // Layer 5: Bounded health / capability verification when requested
    if (options.checkHealth && connectionStatus !== 'permission_denied') {
      const checkRes = await this.validate(ctx.uid, runtimeInstance);
      connectionStatus = checkRes.connectionStatus;
      connectionMessage = checkRes.message;
      queryValidationStatus = checkRes.queryValidationStatus;
      lastTestedAt = new Date().toISOString();

      // Do NOT downgrade supported capabilities to unsupported on transient connection or permission failure;
      // reflect health status cleanly without confusing unreachable with unsupported.
      if (connectionStatus === 'permission_denied') {
        for (const cap of ALL_TELEMETRY_CAPABILITIES) {
          if (capabilities[cap].status === 'supported') {
            capabilities[cap] = {
              ...capabilities[cap],
              status: 'permission_denied',
              reason: `Permission denied when probing data source: ${connectionMessage || '403 Forbidden'}`,
            };
          }
        }
      }
    }

    // Layer 6: Apply manual capability overrides (persisted user overrides + admin settings)
    const combinedOverride: ManualCapabilityOverride = {
      supported: Array.from(
        new Set([...(options.settingsOverride?.supported ?? []), ...(options.manualOverride?.supported ?? [])])
      ),
      unsupported: Array.from(
        new Set([...(options.settingsOverride?.unsupported ?? []), ...(options.manualOverride?.unsupported ?? [])])
      ),
    };

    for (const cap of combinedOverride.supported ?? []) {
      capabilities[cap] = {
        ...capabilities[cap],
        status: 'configured_manually',
        confidence: 'high',
        source: 'manual',
        languages: capabilities[cap].languages.length ? capabilities[cap].languages : ['native'],
        reason: `Manually enabled for ${cap} analysis by administrator/user override.`,
      };
    }

    for (const cap of combinedOverride.unsupported ?? []) {
      if (!(combinedOverride.supported ?? []).includes(cap)) {
        capabilities[cap] = {
          ...capabilities[cap],
          status: 'unsupported',
          confidence: 'high',
          source: 'manual',
          languages: [],
          reason: `Manually marked unsupported for ${cap}.`,
        };
      }
    }

    const supportedCapabilities = ALL_TELEMETRY_CAPABILITIES.filter((cap) => {
      const st = capabilities[cap]?.status;
      return st === 'supported' || st === 'configured_manually';
    });

    return {
      adapterId: adapter.id,
      runtimeFeatures,
      capabilities,
      supportedCapabilities,
      connectionStatus,
      connectionMessage,
      queryValidationStatus,
      lastTestedAt,
    };
  }

  async validate(
    uid: string,
    runtimeInstance?: Partial<DataSourceApi>
  ): Promise<{
    connectionStatus: DataSourceConnectionStatus;
    queryValidationStatus: QueryValidationStatus;
    message: string;
  }> {
    if (runtimeInstance && typeof runtimeInstance.testDatasource === 'function') {
      try {
        const res = await runtimeInstance.testDatasource();
        const ok = String(res?.status || '').toUpperCase() === 'OK' || String(res?.status || '').toLowerCase() === 'success';
        return {
          connectionStatus: ok ? 'healthy' : 'unavailable',
          queryValidationStatus: ok ? 'validated' : 'failed',
          message: res?.message || (ok ? 'Connection verified.' : 'Health check returned non-OK status.'),
        };
      } catch (err) {
        const classified = classifyHttpOrRuntimeError(err);
        return {
          connectionStatus: classified.connectionStatus,
          queryValidationStatus: 'failed',
          message: classified.message,
        };
      }
    }

    try {
      const res = await getBackendSrv().get<{ status?: string; message?: string }>(
        `/api/datasources/uid/${encodeURIComponent(uid)}/health`
      );
      const ok = String(res?.status || '').toUpperCase() === 'OK';
      return {
        connectionStatus: ok ? 'healthy' : 'unavailable',
        queryValidationStatus: ok ? 'validated' : 'failed',
        message: res?.message || (ok ? 'Data source health check passed.' : 'Health check failed.'),
      };
    } catch (err) {
      const classified = classifyHttpOrRuntimeError(err);
      return {
        connectionStatus: classified.connectionStatus,
        queryValidationStatus: 'failed',
        message: classified.message,
      };
    }
  }

  getCapabilities(ds: DiscoveredDataSource): Record<TelemetryCapability, CapabilityDetail> {
    return ds.capabilities;
  }

  getCapabilityStatus(ds: DiscoveredDataSource, capability: TelemetryCapability): CapabilityStatus {
    return ds.capabilities[capability]?.status ?? 'unsupported';
  }
}

export const defaultCapabilityDetectionService = new CapabilityDetectionService();
