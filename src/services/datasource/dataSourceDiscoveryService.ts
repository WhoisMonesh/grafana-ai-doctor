import { DataSourceInstanceSettings } from '@grafana/data';
import { getBackendSrv, getDataSourceSrv } from '@grafana/runtime';
import {
  DiscoveredDataSource,
  ManualCapabilityOverride,
  QueryLanguage,
  TelemetryCapability,
} from '../../types';
import {
  CapabilityDetectionService,
  defaultCapabilityDetectionService,
  readManualCapabilitiesMap,
} from './capabilityDetectionService';

export interface DiscoverOptions {
  checkHealth?: boolean;
  probeRuntime?: boolean;
  manualCapabilitiesSettings?: Record<string, ManualCapabilityOverride>;
  orgId?: number;
}

export interface DatasourceInventoryDiff {
  addedUids: string[];
  removedUids: string[];
  modifiedUids: string[];
}

export interface DiscoverySnapshot {
  datasources: DiscoveredDataSource[];
  lastRefreshedAt: string;
  diff: DatasourceInventoryDiff;
}

const EXCLUDED_BUILTIN_METATYPES = new Set(['datasource', 'mixed', '-- Grafana --', 'grafana']);

function extractSafeConfigHints(jsonData?: Record<string, unknown>): DiscoveredDataSource['safeConfigHints'] {
  if (!jsonData || typeof jsonData !== 'object') {
    return undefined;
  }
  const hints: NonNullable<DiscoveredDataSource['safeConfigHints']> = {};
  if (typeof jsonData.database === 'string' && jsonData.database) {
    hints.database = jsonData.database;
  }
  if (typeof jsonData.index === 'string' && jsonData.index) {
    hints.index = jsonData.index;
  }
  if (typeof jsonData.timeField === 'string' && jsonData.timeField) {
    hints.timeField = jsonData.timeField;
  }
  if (typeof jsonData.defaultRegion === 'string' && jsonData.defaultRegion) {
    hints.defaultRegion = jsonData.defaultRegion;
  }
  if (typeof jsonData.version === 'string' && jsonData.version) {
    hints.version = jsonData.version;
  }
  return Object.keys(hints).length > 0 ? hints : undefined;
}

/**
 * Dynamic organization- and RBAC-scoped Data Source Discovery Service.
 * Uses getDataSourceSrv().getList() and getInstanceSettings() (plus safe REST metadata when permitted)
 * so newly added, modified, or deleted Grafana data sources are detected automatically without rebuilds.
 */
export class DataSourceDiscoveryService {
  private inventory: Map<string, DiscoveredDataSource> = new Map();
  private signatures: Map<string, string> = new Map();
  private lastRefreshedAt = '';
  private listeners = new Set<(snapshot: DiscoverySnapshot) => void>();

  constructor(private readonly detector: CapabilityDetectionService = defaultCapabilityDetectionService) {}

  subscribe(listener: (snapshot: DiscoverySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(snapshot: DiscoverySnapshot): void {
    this.listeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  private async fetchRawCatalog(): Promise<
    Array<{
      uid: string;
      name: string;
      type: string;
      orgId?: number;
      isDefault: boolean;
      readOnly: boolean;
      access?: string;
      url?: string;
      meta?: DataSourceInstanceSettings['meta'];
      jsonData?: Record<string, unknown>;
    }>
  > {
    const byUid = new Map<
      string,
      {
        uid: string;
        name: string;
        type: string;
        orgId?: number;
        isDefault: boolean;
        readOnly: boolean;
        access?: string;
        url?: string;
        meta?: DataSourceInstanceSettings['meta'];
        jsonData?: Record<string, unknown>;
      }
    >();

    // Primary RBAC-aware Grafana runtime catalog
    try {
      const dsSrv = getDataSourceSrv();
      let runtimeList: DataSourceInstanceSettings[] = [];
      try {
        runtimeList = dsSrv.getList({ all: true });
      } catch {
        runtimeList = dsSrv.getList();
      }
      for (const ds of runtimeList ?? []) {
        if (!ds?.uid || ds.uid.startsWith('--') || EXCLUDED_BUILTIN_METATYPES.has(ds.type)) {
          continue;
        }
        const detailed = dsSrv.getInstanceSettings(ds.uid) ?? ds;
        byUid.set(ds.uid, {
          uid: detailed.uid,
          name: detailed.name,
          type: detailed.type,
          isDefault: Boolean(detailed.isDefault),
          readOnly: Boolean(detailed.readOnly),
          access: detailed.access,
          url: detailed.url,
          meta: detailed.meta,
          jsonData: (detailed.jsonData as Record<string, unknown> | undefined) ?? undefined,
        });
      }
    } catch {
      // Fallback to REST catalog below when unit-tested without full DataSourceSrv
    }

    // Merge organization / metadata attributes from /api/datasources if permitted (never reads secureJsonData)
    try {
      const restList = await getBackendSrv().get<Array<Record<string, unknown>>>('/api/datasources');
      for (const item of restList ?? []) {
        const uid = String(item.uid ?? '');
        const type = String(item.type ?? '');
        if (!uid || uid.startsWith('--') || EXCLUDED_BUILTIN_METATYPES.has(type)) {
          continue;
        }
        const existing = byUid.get(uid);
        // Never retain secureJsonData/secureJsonFields/password/basicAuthPassword
        const safeJson = item.jsonData && typeof item.jsonData === 'object' ? (item.jsonData as Record<string, unknown>) : existing?.jsonData;
        byUid.set(uid, {
          uid,
          name: String(item.name ?? existing?.name ?? uid),
          type: type || existing?.type || 'unknown',
          orgId: typeof item.orgId === 'number' ? item.orgId : existing?.orgId,
          isDefault: Boolean(item.isDefault ?? existing?.isDefault),
          readOnly: Boolean(item.readOnly ?? existing?.readOnly),
          access: item.access ? String(item.access) : existing?.access,
          url: item.url ? String(item.url) : existing?.url,
          meta: existing?.meta,
          jsonData: safeJson,
        });
      }
    } catch {
      // Non-admin users may not have /api/datasources list permission; runtime getDataSourceSrv() already satisfies RBAC
    }

    return Array.from(byUid.values());
  }

  async discover(options: DiscoverOptions = {}): Promise<DiscoverySnapshot> {
    const rawCatalog = await this.fetchRawCatalog();
    const effectiveOrgId = options.orgId ?? rawCatalog.find((r) => typeof r.orgId === 'number')?.orgId ?? 0;
    const localOverrides = readManualCapabilitiesMap(effectiveOrgId);
    const now = new Date().toISOString();

    const discoveredList = await Promise.all(
      rawCatalog.map(async (entry) => {
        const detection = await this.detector.detect(
          {
            uid: entry.uid,
            name: entry.name,
            type: entry.type,
            pluginName: entry.meta?.name,
            meta: entry.meta,
            jsonData: entry.jsonData,
          },
          {
            probeRuntime: options.probeRuntime,
            checkHealth: options.checkHealth,
            manualOverride: localOverrides[entry.uid],
            settingsOverride: options.manualCapabilitiesSettings?.[entry.uid],
            orgId: effectiveOrgId,
          }
        );

        const langs = new Set<QueryLanguage>();
        for (const cap of detection.supportedCapabilities) {
          detection.capabilities[cap].languages.forEach((l) => langs.add(l));
        }

        const ds: DiscoveredDataSource = {
          uid: entry.uid,
          name: entry.name,
          type: entry.type,
          pluginName: entry.meta?.name,
          orgId: entry.orgId ?? effectiveOrgId,
          isDefault: entry.isDefault,
          readOnly: entry.readOnly,
          access: entry.access,
          url: entry.url,
          adapterId: detection.adapterId,
          meta: entry.meta,
          runtimeFeatures: detection.runtimeFeatures,
          capabilities: detection.capabilities,
          supportedCapabilities: detection.supportedCapabilities,
          supportedLanguages: Array.from(langs),
          connectionStatus: detection.connectionStatus,
          connectionMessage: detection.connectionMessage,
          queryValidationStatus: detection.queryValidationStatus,
          lastDiscoveredAt: now,
          lastTestedAt: detection.lastTestedAt,
          safeConfigHints: extractSafeConfigHints(entry.jsonData),
        };
        return ds;
      })
    );

    const prevSignatures = new Map(this.signatures);
    const nextSignatures = new Map<string, string>();
    const nextInventory = new Map<string, DiscoveredDataSource>();
    const addedUids: string[] = [];
    const modifiedUids: string[] = [];

    for (const ds of discoveredList) {
      nextInventory.set(ds.uid, ds);
      const sig = JSON.stringify([ds.name, ds.type, ds.supportedCapabilities, ds.adapterId, ds.safeConfigHints]);
      nextSignatures.set(ds.uid, sig);
      if (!prevSignatures.has(ds.uid)) {
        addedUids.push(ds.uid);
      } else if (prevSignatures.get(ds.uid) !== sig) {
        modifiedUids.push(ds.uid);
      }
    }

    const removedUids = Array.from(prevSignatures.keys()).filter((uid) => !nextInventory.has(uid));

    this.inventory = nextInventory;
    this.signatures = nextSignatures;
    this.lastRefreshedAt = now;

    const snapshot: DiscoverySnapshot = {
      datasources: discoveredList.sort((a, b) => a.name.localeCompare(b.name)),
      lastRefreshedAt: now,
      diff: { addedUids, removedUids, modifiedUids },
    };
    this.emit(snapshot);
    return snapshot;
  }

  async refresh(options: DiscoverOptions = { checkHealth: true, probeRuntime: true }): Promise<DiscoverySnapshot> {
    try {
      const dsSrv = getDataSourceSrv();
      if (typeof dsSrv.reload === 'function') {
        await dsSrv.reload().catch(() => undefined);
      }
    } catch {
      // Ignore reload failure outside full Grafana runtime
    }
    return this.discover(options);
  }

  getAll(): DiscoveredDataSource[] {
    return Array.from(this.inventory.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  getLastRefreshedAt(): string {
    return this.lastRefreshedAt;
  }

  getByUid(uid: string): DiscoveredDataSource | undefined {
    return this.inventory.get(uid);
  }

  getByCapability(
    capability: TelemetryCapability,
    options: { includeUnknown?: boolean } = {}
  ): DiscoveredDataSource[] {
    return this.getAll().filter((ds) => {
      const status = ds.capabilities[capability]?.status;
      if (status === 'supported' || status === 'configured_manually') {
        return true;
      }
      return Boolean(options.includeUnknown && status === 'unknown');
    });
  }
}

export const defaultDataSourceDiscoveryService = new DataSourceDiscoveryService();
