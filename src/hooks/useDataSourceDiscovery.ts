import { useCallback, useEffect, useState } from 'react';
import {
  AppPluginSettings,
  DiscoveredDataSource,
  ManualCapabilityOverride,
  TelemetryCapability,
} from '../types';
import {
  defaultCapabilityDetectionService,
  writeManualCapabilityOverride,
} from '../services/datasource/capabilityDetectionService';
import {
  DatasourceInventoryDiff,
  defaultDataSourceDiscoveryService,
} from '../services/datasource/dataSourceDiscoveryService';

export interface UseDataSourceDiscoveryResult {
  datasources: DiscoveredDataSource[];
  loading: boolean;
  refreshing: boolean;
  lastRefreshedAt: string;
  lastDiff: DatasourceInventoryDiff;
  error: string | null;
  refresh: (options?: { checkHealth?: boolean; probeRuntime?: boolean }) => Promise<void>;
  getByCapability: (cap: TelemetryCapability, includeUnknown?: boolean) => DiscoveredDataSource[];
  getByUid: (uid: string) => DiscoveredDataSource | undefined;
  testDatasourceConnection: (uid: string) => Promise<void>;
  setManualCapability: (uid: string, override: ManualCapabilityOverride) => Promise<void>;
}

export function useDataSourceDiscovery(
  settings?: Partial<AppPluginSettings>,
  initialOptions: { checkHealth?: boolean; probeRuntime?: boolean } = { checkHealth: false, probeRuntime: false }
): UseDataSourceDiscoveryResult {
  const [datasources, setDatasources] = useState<DiscoveredDataSource[]>(() =>
    defaultDataSourceDiscoveryService.getAll()
  );
  const [loading, setLoading] = useState<boolean>(datasources.length === 0);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string>(() =>
    defaultDataSourceDiscoveryService.getLastRefreshedAt()
  );
  const [lastDiff, setLastDiff] = useState<DatasourceInventoryDiff>({
    addedUids: [],
    removedUids: [],
    modifiedUids: [],
  });
  const [error, setError] = useState<string | null>(null);

  const manualCapabilities = settings?.manualCapabilities;

  const runDiscover = useCallback(
    async (opts: { checkHealth?: boolean; probeRuntime?: boolean; fullReload?: boolean }) => {
      setError(null);
      try {
        const snap = opts.fullReload
          ? await defaultDataSourceDiscoveryService.refresh({
              checkHealth: opts.checkHealth,
              probeRuntime: opts.probeRuntime,
              manualCapabilitiesSettings: manualCapabilities,
            })
          : await defaultDataSourceDiscoveryService.discover({
              checkHealth: opts.checkHealth,
              probeRuntime: opts.probeRuntime,
              manualCapabilitiesSettings: manualCapabilities,
            });
        setDatasources(snap.datasources);
        setLastRefreshedAt(snap.lastRefreshedAt);
        setLastDiff(snap.diff);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to discover Grafana data sources.');
      }
    },
    [manualCapabilities]
  );

  useEffect(() => {
    const unsub = defaultDataSourceDiscoveryService.subscribe((snap) => {
      setDatasources(snap.datasources);
      setLastRefreshedAt(snap.lastRefreshedAt);
      setLastDiff(snap.diff);
    });
    let active = true;
    void defaultDataSourceDiscoveryService
      .discover({
        checkHealth: initialOptions.checkHealth,
        probeRuntime: initialOptions.probeRuntime,
        manualCapabilitiesSettings: manualCapabilities,
      })
      .then((snap) => {
        if (!active) {
          return;
        }
        setDatasources(snap.datasources);
        setLastRefreshedAt(snap.lastRefreshedAt);
        setLastDiff(snap.diff);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to discover Grafana data sources.');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualCapabilities]);

  const refresh = useCallback(
    async (options: { checkHealth?: boolean; probeRuntime?: boolean } = { checkHealth: true, probeRuntime: true }) => {
      setRefreshing(true);
      try {
        await runDiscover({ ...options, fullReload: true });
      } finally {
        setRefreshing(false);
      }
    },
    [runDiscover]
  );

  const testDatasourceConnection = useCallback(async (uid: string) => {
    const res = await defaultCapabilityDetectionService.validate(uid);
    const now = new Date().toISOString();
    setDatasources((prev) =>
      prev.map((d) =>
        d.uid === uid
          ? {
              ...d,
              connectionStatus: res.connectionStatus,
              connectionMessage: res.message,
              queryValidationStatus: res.queryValidationStatus,
              lastTestedAt: now,
            }
          : d
      )
    );
  }, []);

  const setManualCapability = useCallback(
    async (uid: string, override: ManualCapabilityOverride) => {
      const target = datasources.find((d) => d.uid === uid);
      writeManualCapabilityOverride(uid, override, target?.orgId ?? 0);
      await runDiscover({ checkHealth: false, probeRuntime: false });
    },
    [datasources, runDiscover]
  );

  const getByCapability = useCallback(
    (cap: TelemetryCapability, includeUnknown = false) =>
      datasources.filter((ds) => {
        const st = ds.capabilities[cap]?.status;
        if (st === 'supported' || st === 'configured_manually') {
          return true;
        }
        return includeUnknown && st === 'unknown';
      }),
    [datasources]
  );

  const getByUid = useCallback(
    (uid: string) => datasources.find((d) => d.uid === uid),
    [datasources]
  );

  return {
    datasources,
    loading,
    refreshing,
    lastRefreshedAt,
    lastDiff,
    error,
    refresh,
    getByCapability,
    getByUid,
    testDatasourceConnection,
    setManualCapability,
  };
}
