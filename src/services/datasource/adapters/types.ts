import { DataSourceApi, DataSourceInstanceSettings } from '@grafana/data';
import {
  CapabilityDetail,
  DiscoveredSchemaHints,
  NativeQueryEditorOptions,
  QueryLanguage,
  TelemetryCapability,
} from '../../../types';

export interface RawDatasourceMetaContext {
  uid: string;
  name: string;
  type: string;
  pluginName?: string;
  meta?: DataSourceInstanceSettings['meta'];
  jsonData?: Record<string, unknown>;
  runtimeInstance?: Partial<DataSourceApi>;
}

/**
 * Extensible contract implemented by every Grafana data source provider adapter.
 * Register custom adapters via ProviderAdapterRegistry.registerAdapter() without changing UI pages.
 */
export interface DataSourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly priority: number;
  readonly supportedLanguages: QueryLanguage[];

  /** Returns true when this adapter handles the given plugin type or metadata. */
  matches(ctx: RawDatasourceMetaContext): boolean;

  /** Computes multi-capability details from plugin metadata, runtime API, and provider semantics. */
  detectCapabilities(ctx: RawDatasourceMetaContext): Partial<Record<TelemetryCapability, CapabilityDetail>>;

  /** Builds a provider-compatible Grafana query payload from normalized options. */
  buildQueryPayload(params: {
    refId: string;
    datasourceUid: string;
    datasourceType: string;
    capability: TelemetryCapability;
    expression: string;
    language?: QueryLanguage;
    maxLines?: number;
    maxDataPoints?: number;
    editorOptions?: NativeQueryEditorOptions;
    rawTarget?: Record<string, unknown>;
  }): Record<string, unknown>;

  /** Returns a safe read-only health/capability validation query for bounded testing. */
  buildValidationQuery?(capability: TelemetryCapability, ctx: RawDatasourceMetaContext): string | null;

  /** Optional schema discovery helper (metrics, labels/fields, indices/namespaces, services). */
  discoverSchema?(
    datasourceUid: string,
    datasourceType: string,
    from: string,
    to: string,
    ctx?: RawDatasourceMetaContext
  ): Promise<DiscoveredSchemaHints>;
}
