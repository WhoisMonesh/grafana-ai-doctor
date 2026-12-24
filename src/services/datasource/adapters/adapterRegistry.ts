import {
  ALL_TELEMETRY_CAPABILITIES,
  CapabilityDetail,
  QueryLanguage,
  TelemetryCapability,
} from '../../../types';
import { BUILT_IN_ADAPTERS } from './builtInAdapters';
import { DataSourceAdapter, RawDatasourceMetaContext } from './types';

/**
 * Registry mapping Grafana data source plugins to extensible provider adapters.
 * Future third-party plugins can register custom adapters via registerAdapter() without editing UI views.
 */
export class ProviderAdapterRegistry {
  private adapters: DataSourceAdapter[] = [];

  constructor(initialAdapters: DataSourceAdapter[] = BUILT_IN_ADAPTERS) {
    initialAdapters.forEach((a) => this.registerAdapter(a));
  }

  registerAdapter(adapter: DataSourceAdapter): void {
    this.adapters = [...this.adapters.filter((a) => a.id !== adapter.id), adapter].sort(
      (a, b) => b.priority - a.priority
    );
  }

  unregisterAdapter(adapterId: string): void {
    this.adapters = this.adapters.filter((a) => a.id !== adapterId);
  }

  listAdapters(): DataSourceAdapter[] {
    return [...this.adapters];
  }

  resolveAdapter(ctx: RawDatasourceMetaContext): DataSourceAdapter {
    const matched = this.adapters.find((adapter) => {
      try {
        return adapter.matches(ctx);
      } catch {
        return false;
      }
    });
    return matched ?? BUILT_IN_ADAPTERS[BUILT_IN_ADAPTERS.length - 1];
  }

  getSupportedCapabilities(ctx: RawDatasourceMetaContext): Record<TelemetryCapability, CapabilityDetail> {
    const adapter = this.resolveAdapter(ctx);
    const detected = adapter.detectCapabilities(ctx);
    const out = {} as Record<TelemetryCapability, CapabilityDetail>;

    for (const cap of ALL_TELEMETRY_CAPABILITIES) {
      if (detected[cap]) {
        out[cap] = detected[cap]!;
      } else {
        out[cap] = {
          capability: cap,
          status: 'unsupported',
          confidence: 'medium',
          source: 'adapter',
          languages: [],
          reason: `${adapter.name} does not advertise ${cap} support.`,
        };
      }
    }
    return out;
  }

  getSupportedLanguages(ctx: RawDatasourceMetaContext): QueryLanguage[] {
    const caps = this.getSupportedCapabilities(ctx);
    const langs = new Set<QueryLanguage>();
    for (const cap of Object.values(caps)) {
      if (cap.status === 'supported' || cap.status === 'configured_manually') {
        cap.languages.forEach((l) => langs.add(l));
      }
    }
    if (langs.size === 0) {
      this.resolveAdapter(ctx).supportedLanguages.forEach((l) => langs.add(l));
    }
    return Array.from(langs);
  }
}

export const defaultProviderAdapterRegistry = new ProviderAdapterRegistry();

export function createProviderAdapterRegistry(initialAdapters?: DataSourceAdapter[]): ProviderAdapterRegistry {
  return new ProviderAdapterRegistry(initialAdapters);
}
