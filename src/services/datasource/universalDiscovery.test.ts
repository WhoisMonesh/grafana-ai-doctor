import { getBackendSrv, getDataSourceSrv } from '@grafana/runtime';
import {
  createProviderAdapterRegistry,
  defaultProviderAdapterRegistry,
} from './adapters/adapterRegistry';
import { CapabilityDetectionService, writeManualCapabilityOverride } from './capabilityDetectionService';
import { DataSourceDiscoveryService } from './dataSourceDiscoveryService';
import { DataSourceQueryService } from './dataSourceQueryService';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
  getDataSourceSrv: jest.fn(),
  getTemplateSrv: () => ({ replace: (s: string) => s }),
}));

function makeDsList(entries: Array<{ uid: string; name: string; type: string; metrics?: boolean; logs?: boolean; tracing?: boolean; isDefault?: boolean; jsonData?: Record<string, unknown> }>) {
  return entries.map((e) => ({
    uid: e.uid,
    name: e.name,
    type: e.type,
    isDefault: Boolean(e.isDefault),
    readOnly: true,
    meta: {
      id: e.type,
      name: e.type,
      metrics: e.metrics,
      logs: e.logs,
      tracing: e.tracing,
    },
    jsonData: e.jsonData ?? {},
  }));
}

describe('services/datasource/universalDiscovery & adapters', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
  });

  it('classifies OpenSearch, Elasticsearch, Prometheus, Loki, CloudWatch, and custom display names accurately', async () => {
    const rawList = makeDsList([
      { uid: 'os-prod', name: 'Production-Logs', type: 'grafana-opensearch-datasource', logs: true },
      { uid: 'es-prod', name: 'Elastic-Cluster', type: 'elasticsearch', logs: true, metrics: true },
      { uid: 'prom-1', name: 'Prom-Main', type: 'prometheus', metrics: true, isDefault: true },
      { uid: 'loki-1', name: 'App-Logs-Loki', type: 'loki', logs: true },
      { uid: 'cw-1', name: 'AWS CloudWatch Prod', type: 'cloudwatch', metrics: true, logs: true },
      { uid: 'tempo-1', name: 'Tempo Tracing', type: 'tempo', tracing: true },
    ]);

    (getDataSourceSrv as jest.Mock).mockReturnValue({
      getList: () => rawList,
      getInstanceSettings: (uid: string) => rawList.find((d) => d.uid === uid),
      get: async (uid: string) => ({ uid, query: jest.fn(), testDatasource: async () => ({ status: 'OK' }) }),
    });
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockRejectedValue(new Error('non-admin')),
      fetch: jest.fn(),
    });

    const svc = new DataSourceDiscoveryService(new CapabilityDetectionService(createProviderAdapterRegistry()));
    const snap = await svc.discover();
    expect(snap.datasources).toHaveLength(6);

    // Custom display name "Production-Logs" (OpenSearch) must support BOTH metrics & logs!
    const os = svc.getByUid('os-prod')!;
    expect(os.supportedCapabilities).toEqual(expect.arrayContaining(['metrics', 'logs']));

    const metricUids = svc.getByCapability('metrics').map((d) => d.uid);
    const logUids = svc.getByCapability('logs').map((d) => d.uid);
    const traceUids = svc.getByCapability('traces').map((d) => d.uid);

    expect(metricUids).toEqual(expect.arrayContaining(['os-prod', 'es-prod', 'prom-1', 'loki-1', 'cw-1', 'tempo-1']));
    expect(logUids).toEqual(expect.arrayContaining(['os-prod', 'es-prod', 'loki-1', 'cw-1']));
    expect(logUids).not.toContain('prom-1');
    expect(traceUids).toContain('tempo-1');
  });

  it('supports multiple instances, added/modified/deleted live deltas, and unknown third-party adapters', async () => {
    let entries = makeDsList([
      { uid: 'os-a', name: 'OpenSearch Team A', type: 'grafana-opensearch-datasource' },
      { uid: 'os-b', name: 'OpenSearch Team B', type: 'grafana-opensearch-datasource' },
      { uid: 'custom-3p', name: 'Vendor Telemetry', type: 'acme-telemetry-ds', metrics: true, logs: true },
    ]);
    (getDataSourceSrv as jest.Mock).mockReturnValue({
      getList: () => entries,
      getInstanceSettings: (uid: string) => entries.find((d) => d.uid === uid),
    });
    (getBackendSrv as jest.Mock).mockReturnValue({ get: jest.fn().mockRejectedValue(new Error('skip')) });

    const registry = createProviderAdapterRegistry();
    // Test custom adapter registration extensibility
    registry.registerAdapter({
      id: 'acme-adapter',
      name: 'Acme Custom Adapter',
      priority: 90,
      supportedLanguages: ['sql'],
      matches: (ctx) => ctx.type === 'acme-telemetry-ds',
      detectCapabilities: () => ({
        metrics: { capability: 'metrics', status: 'supported', confidence: 'high', source: 'adapter', languages: ['sql'], reason: 'Acme SQL metrics' },
        logs: { capability: 'logs', status: 'supported', confidence: 'high', source: 'adapter', languages: ['sql'], reason: 'Acme SQL logs' },
      }),
      buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression }) => ({
        refId,
        datasource: { uid: datasourceUid, type: datasourceType },
        rawSql: expression,
      }),
    });

    const svc = new DataSourceDiscoveryService(new CapabilityDetectionService(registry));
    const snap1 = await svc.discover();
    expect(snap1.diff.addedUids).toEqual(['os-a', 'os-b', 'custom-3p']);
    expect(svc.getByUid('custom-3p')?.adapterId).toBe('acme-adapter');

    // Add os-c, delete os-b, modify os-a name
    entries = makeDsList([
      { uid: 'os-a', name: 'OpenSearch Team A Renamed', type: 'grafana-opensearch-datasource' },
      { uid: 'custom-3p', name: 'Vendor Telemetry', type: 'acme-telemetry-ds', metrics: true, logs: true },
      { uid: 'os-c', name: 'OpenSearch Team C', type: 'grafana-opensearch-datasource' },
    ]);
    const snap2 = await svc.discover();
    expect(snap2.diff.addedUids).toEqual(['os-c']);
    expect(snap2.diff.removedUids).toEqual(['os-b']);
    expect(snap2.diff.modifiedUids).toEqual(['os-a']);
  });

  it('distinguishes permission denied and failed connection from unsupported and isolates manual overrides per org', async () => {
    const entries = makeDsList([
      { uid: 'prom-403', name: 'Restricted Prom', type: 'prometheus', metrics: true },
      { uid: 'os-down', name: 'Unreachable OS', type: 'grafana-opensearch-datasource', logs: true },
    ]);
    (getDataSourceSrv as jest.Mock).mockReturnValue({
      getList: () => entries,
      getInstanceSettings: (uid: string) => entries.find((d) => d.uid === uid),
    });
    (getBackendSrv as jest.Mock).mockImplementation(() => ({
      get: jest.fn((url: string) => {
        if (url.includes('/api/datasources/uid/prom-403/health')) {
          return Promise.reject({ status: 403, data: { message: 'Access denied' } });
        }
        if (url.includes('/api/datasources/uid/os-down/health')) {
          return Promise.reject({ status: 503, data: { message: 'Connection refused' } });
        }
        return Promise.reject(new Error('not allowed'));
      }),
    }));

    const svc = new DataSourceDiscoveryService(new CapabilityDetectionService(createProviderAdapterRegistry()));
    await svc.discover({ checkHealth: true, orgId: 1 });

    expect(svc.getByUid('prom-403')?.connectionStatus).toBe('permission_denied');
    expect(svc.getByUid('prom-403')?.capabilities.metrics.status).toBe('permission_denied');
    expect(svc.getByUid('os-down')?.connectionStatus).toBe('unavailable');
    expect(svc.getByUid('os-down')?.capabilities.logs.status).toBe('supported');

    // Org isolation for manual capability overrides
    writeManualCapabilityOverride('os-down', { supported: ['traces'] }, 2);
    await svc.discover({ orgId: 1 });
    expect(svc.getByUid('os-down')?.capabilities.traces.status).toBe('unknown');

    await svc.discover({ orgId: 2 });
    expect(svc.getByUid('os-down')?.capabilities.traces.status).toBe('configured_manually');
  });

  it('prevents dialect mismatch, blocks mutating queries, and supports same-source OpenSearch metric + log execution', async () => {
    const osList = makeDsList([{ uid: 'os-1', name: 'Prod OpenSearch', type: 'grafana-opensearch-datasource' }]);
    (getDataSourceSrv as jest.Mock).mockReturnValue({
      getList: () => osList,
      getInstanceSettings: () => osList[0],
    });
    const postMock = jest.fn().mockResolvedValue({ results: { A: { frames: [] } } });
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockRejectedValue(new Error('no rest')),
      post: postMock,
    });

    const disc = new DataSourceDiscoveryService(new CapabilityDetectionService(defaultProviderAdapterRegistry));
    await disc.discover();
    const qSvc = new DataSourceQueryService(disc, defaultProviderAdapterRegistry);

    const mismatch = await qSvc.executeQuery({
      datasourceUid: 'os-1',
      datasourceType: 'grafana-opensearch-datasource',
      capability: 'logs',
      language: 'promql',
      expression: 'rate(up[5m])',
      from: 'now-1h',
      to: 'now',
    });
    expect(mismatch.status).toBe('error');
    expect(mismatch.errors[0]).toContain('Dialect mismatch');

    const mutating = await qSvc.executeQuery({
      datasourceUid: 'os-1',
      datasourceType: 'grafana-opensearch-datasource',
      capability: 'logs',
      language: 'opensearch_dsl',
      expression: 'POST /logs/_delete_by_query',
      from: 'now-1h',
      to: 'now',
    });
    expect(mutating.status).toBe('error');
    expect(mutating.errors[0]).toContain('Read-only policy violation');

    // Empty telemetry execution succeeds cleanly without fabricated data
    const osMetrics = await qSvc.executeQuery({
      datasourceUid: 'os-1',
      datasourceType: 'grafana-opensearch-datasource',
      capability: 'metrics',
      language: 'lucene',
      expression: '*',
      from: 'now-1h',
      to: 'now',
    });
    expect(osMetrics.status).toBe('empty');
    expect(osMetrics.numericSeriesCount).toBe(0);
  });
});
