import React, { useMemo, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Badge,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Input,
  LinkButton,
  Spinner,
  Stack,
  Switch,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { defaultDataSourceQueryService } from '../services/datasource/dataSourceQueryService';
import { defaultProviderAdapterRegistry } from '../services/datasource/adapters/adapterRegistry';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  ALL_TELEMETRY_CAPABILITIES,
  AppPluginSettings,
  DiscoveredDataSource,
  TelemetryCapability,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { NativeQueryEditor } from '../components/NativeQueryEditor';

type InventoryFilter =
  | 'all'
  | 'metrics'
  | 'logs'
  | 'traces'
  | 'profiles'
  | 'sql'
  | 'events'
  | 'healthy'
  | 'unavailable'
  | 'unknown_caps';

interface DataSourcesPageProps {
  settings?: Partial<AppPluginSettings>;
}

const FILTER_OPTIONS: Array<{ id: InventoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'logs', label: 'Logs' },
  { id: 'traces', label: 'Traces' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'sql', label: 'SQL' },
  { id: 'events', label: 'Events' },
  { id: 'healthy', label: 'Healthy' },
  { id: 'unavailable', label: 'Unavailable' },
  { id: 'unknown_caps', label: 'Unknown capabilities' },
];

export const DataSourcesPage: React.FC<DataSourcesPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const {
    datasources,
    loading,
    refreshing,
    lastRefreshedAt,
    lastDiff,
    error,
    refresh,
    testDatasourceConnection,
    setManualCapability,
  } = useDataSourceDiscovery(settings, { checkHealth: false, probeRuntime: false });

  const [filter, setFilter] = useState<InventoryFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [selectedDsUid, setSelectedDsUid] = useState<string | null>(null);
  const [editorCap, setEditorCap] = useState<TelemetryCapability>('metrics');
  const [testingUid, setTestingUid] = useState<string | null>(null);
  const [validatingUid, setValidatingUid] = useState<string | null>(null);
  const [validationBanner, setValidationBanner] = useState<string | null>(null);

  const filteredDatasources = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return datasources.filter((ds) => {
      if (q) {
        const hay = `${ds.name} ${ds.type} ${ds.uid} ${ds.supportedCapabilities.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) {
          return false;
        }
      }
      switch (filter) {
        case 'metrics':
        case 'logs':
        case 'traces':
        case 'profiles':
        case 'sql':
        case 'events': {
          const st = ds.capabilities[filter]?.status;
          return st === 'supported' || st === 'configured_manually';
        }
        case 'healthy':
          return ds.connectionStatus === 'healthy';
        case 'unavailable':
          return ds.connectionStatus === 'unavailable' || ds.connectionStatus === 'permission_denied';
        case 'unknown_caps':
          return Object.values(ds.capabilities).some((c) => c.status === 'unknown');
        default:
          return true;
      }
    });
  }, [datasources, filter, searchText]);

  const inspectedDs: DiscoveredDataSource | undefined = useMemo(
    () => datasources.find((d) => d.uid === selectedDsUid) ?? filteredDatasources[0],
    [datasources, filteredDatasources, selectedDsUid]
  );

  const handleTest = async (uid: string) => {
    setTestingUid(uid);
    try {
      await testDatasourceConnection(uid);
    } finally {
      setTestingUid(null);
    }
  };

  const handleValidateQueries = async (ds: DiscoveredDataSource) => {
    setValidatingUid(ds.uid);
    setValidationBanner(null);
    try {
      const cap = ds.supportedCapabilities[0] ?? 'metrics';
      const adapter = defaultProviderAdapterRegistry.resolveAdapter({
        uid: ds.uid,
        name: ds.name,
        type: ds.type,
        meta: ds.meta,
      });
      const probeExpr = adapter.buildValidationQuery?.(cap, { uid: ds.uid, name: ds.name, type: ds.type }) ?? '*';
      const res = await defaultDataSourceQueryService.executeQuery({
        datasourceUid: ds.uid,
        datasourceType: ds.type,
        capability: cap,
        expression: probeExpr,
        from: 'now-15m',
        to: 'now',
        maxLines: 5,
      });
      setValidationBanner(
        res.status === 'error'
          ? `Validation probe on ${ds.name} (${cap}) returned error: ${res.errors.join('; ')}`
          : `Validated ${ds.name} (${cap}) cleanly in ${res.durationMs}ms (rows: ${res.totalRows}).`
      );
    } finally {
      setValidatingUid(null);
    }
  };

  const handleToggleManualCap = async (ds: DiscoveredDataSource, cap: TelemetryCapability, checked: boolean) => {
    const currentSupported = ALL_TELEMETRY_CAPABILITIES.filter(
      (c) => ds.capabilities[c]?.source === 'manual' && ds.capabilities[c]?.status === 'configured_manually'
    );
    const currentUnsupported = ALL_TELEMETRY_CAPABILITIES.filter(
      (c) => ds.capabilities[c]?.source === 'manual' && ds.capabilities[c]?.status === 'unsupported'
    );
    const nextSupported = checked
      ? Array.from(new Set([...currentSupported, cap]))
      : currentSupported.filter((c) => c !== cap);
    const nextUnsupported = checked
      ? currentUnsupported.filter((c) => c !== cap)
      : Array.from(new Set([...currentUnsupported, cap]));
    await setManualCapability(ds.uid, {
      supported: nextSupported,
      unsupported: nextUnsupported,
    });
  };

  return (
    <PluginPage
      subTitle="Universal capability-driven inventory of all Grafana data sources (live RBAC & org-scoped discovery)"
      actions={
        <Stack direction="row" gap={1}>
          <Button
            icon="sync"
            onClick={() => void refresh({ checkHealth: true, probeRuntime: true })}
            disabled={refreshing}
            data-testid="refresh-datasources-btn"
          >
            {refreshing ? 'Refreshing...' : 'Refresh Data Sources'}
          </Button>
          <LinkButton variant="secondary" icon="plus" href="/connections/datasources/new">
            Add Grafana Data Source
          </LinkButton>
        </Stack>
      }
    >
      <div className={s.pageContainer} data-testid="data-sources-page">
        <LlmStatusBanner loading={status.loading} llm={status.llm} mcp={status.mcp} redactionPolicy={redactionPolicy} />

        {(lastDiff.addedUids.length > 0 || lastDiff.removedUids.length > 0 || lastDiff.modifiedUids.length > 0) && (
          <Alert title="Dynamic Discovery Delta Detected" severity="info">
            Added: {lastDiff.addedUids.length} · Modified: {lastDiff.modifiedUids.length} · Deleted:{' '}
            {lastDiff.removedUids.length} · Last updated: {lastRefreshedAt}
          </Alert>
        )}

        {error && (
          <Alert title="Discovery Error" severity="error">
            {error}
          </Alert>
        )}
        {validationBanner && (
          <Alert title="Read-Only Query Validation" severity="info">
            {validationBanner}
          </Alert>
        )}

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Search Inventory" grow>
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.currentTarget.value)}
                placeholder="Filter by name, UID, plugin type, or capability (e.g. OpenSearch, prom, metrics)..."
              />
            </InlineField>
            <InlineField label="Count">
              <Badge text={`${filteredDatasources.length} / ${datasources.length} visible`} color="blue" />
            </InlineField>
          </InlineFieldRow>

          <div style={{ marginTop: 8 }}>
            <Stack direction="row" gap={1} wrap="wrap">
              {FILTER_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  size="sm"
                  variant={filter === opt.id ? 'primary' : 'secondary'}
                  onClick={() => setFilter(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </Stack>
          </div>
        </div>

        {loading ? (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Discovering configured Grafana data sources and classifying capabilities...</span>
          </Stack>
        ) : filteredDatasources.length === 0 ? (
          <Alert title="No Matching Data Sources Found" severity="warning">
            No configured Grafana data sources matched the selected filter or permissions in this organization. Add a
            data source in Grafana Connections and click Refresh Data Sources.
          </Alert>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {filteredDatasources.map((ds) => {
              const healthColor =
                ds.connectionStatus === 'healthy'
                  ? 'green'
                  : ds.connectionStatus === 'unavailable' || ds.connectionStatus === 'permission_denied'
                    ? 'red'
                    : 'orange';

              return (
                <div key={ds.uid} className={s.card} data-testid={`datasource-card-${ds.uid}`}>
                  <div className={s.cardHeader}>
                    <div>
                      <h4 style={{ margin: 0 }}>
                        {ds.name}{' '}
                        {ds.isDefault && <Badge text="Default" color="blue" />}
                      </h4>
                      <span className={s.muted}>
                        Type: <code>{ds.type}</code> · UID: <code>{ds.uid}</code> · Org: <code>{ds.orgId ?? 1}</code> ·
                        Adapter: <code>{ds.adapterId}</code>
                      </span>
                    </div>
                    <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                      <Badge text={`Connection: ${ds.connectionStatus}`} color={healthColor} />
                      <Badge
                        text={`Query Check: ${ds.queryValidationStatus}`}
                        color={
                          ds.queryValidationStatus === 'validated'
                            ? 'green'
                            : ds.queryValidationStatus === 'failed'
                              ? 'red'
                              : 'purple'
                        }
                      />
                      <span className={s.muted}>Discovered: {new Date(ds.lastDiscoveredAt).toLocaleTimeString()}</span>
                    </Stack>
                  </div>

                  <div style={{ marginBottom: 10 }}>
                    <Stack direction="row" gap={1} wrap="wrap">
                      {ds.supportedCapabilities.length === 0 ? (
                        <Badge text="No confirmed capabilities (configure manually)" color="orange" />
                      ) : (
                        ds.supportedCapabilities.map((cap) => (
                          <Badge
                            key={cap}
                            text={`${cap.toUpperCase()} (${ds.capabilities[cap]?.languages.join(', ') || 'native'})`}
                            color={ds.capabilities[cap]?.status === 'configured_manually' ? 'purple' : 'green'}
                          />
                        ))
                      )}
                      {ds.capabilities.traces?.status === 'unknown' && (
                        <Badge text="TRACES: unknown" color="orange" />
                      )}
                    </Stack>
                  </div>

                  {ds.connectionMessage && (
                    <div className={s.muted} style={{ marginBottom: 8 }}>
                      Health detail: {ds.connectionMessage}
                    </div>
                  )}

                  <Stack direction="row" gap={1} wrap="wrap">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="heart"
                      disabled={testingUid === ds.uid}
                      onClick={() => void handleTest(ds.uid)}
                    >
                      {testingUid === ds.uid ? 'Testing...' : 'Test Connection'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="check-circle"
                      disabled={validatingUid === ds.uid}
                      onClick={() => void handleValidateQueries(ds)}
                    >
                      {validatingUid === ds.uid ? 'Validating...' : 'Validate Query'}
                    </Button>
                    <Button
                      size="sm"
                      variant={inspectedDs?.uid === ds.uid ? 'primary' : 'secondary'}
                      icon="eye"
                      onClick={() => {
                        setSelectedDsUid(ds.uid);
                        setEditorCap(ds.supportedCapabilities[0] ?? 'metrics');
                      }}
                    >
                      View Capabilities & Query Editor
                    </Button>
                    {ds.supportedCapabilities.includes('metrics') && (
                      <LinkButton
                        size="sm"
                        variant="secondary"
                        href={`${PLUGIN_BASE_URL}/${ROUTES.Metrics}?dsUid=${encodeURIComponent(ds.uid)}`}
                      >
                        Metrics Analysis
                      </LinkButton>
                    )}
                    {ds.supportedCapabilities.includes('logs') && (
                      <LinkButton
                        size="sm"
                        variant="secondary"
                        href={`${PLUGIN_BASE_URL}/${ROUTES.Logs}?dsUid=${encodeURIComponent(ds.uid)}`}
                      >
                        Logs Analysis
                      </LinkButton>
                    )}
                    <LinkButton
                      size="sm"
                      variant="secondary"
                      icon="cog"
                      href={`/connections/datasources/edit/${encodeURIComponent(ds.uid)}`}
                    >
                      Configure
                    </LinkButton>
                  </Stack>
                </div>
              );
            })}
          </div>
        )}

        {inspectedDs && (
          <div className={s.card} data-testid="datasource-capabilities-inspector">
            <div className={s.cardHeader}>
              <div>
                <h4 style={{ margin: 0 }}>Capability Matrix & Manual Override — {inspectedDs.name}</h4>
                <span className={s.muted}>
                  Layered detection: Grafana plugin metadata + runtime interface checks + provider adapter + manual override
                </span>
              </div>
              <InlineField label="Query Capability">
                <Combobox
                  width={18}
                  options={ALL_TELEMETRY_CAPABILITIES.map((c) => ({ label: c.toUpperCase(), value: c }))}
                  value={editorCap}
                  onChange={(opt) => opt?.value && setEditorCap(opt.value as TelemetryCapability)}
                />
              </InlineField>
            </div>

            <div style={{ overflowX: 'auto', marginBottom: 12 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, tableLayout: 'auto' }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid rgba(128,128,128,0.25)' }}>
                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap', minWidth: 115 }}>Capability</th>
                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap', minWidth: 155 }}>Status</th>
                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap', minWidth: 100 }}>Source</th>
                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap', minWidth: 150 }}>Languages</th>
                    <th style={{ padding: '8px 10px', minWidth: 240 }}>Details</th>
                    <th style={{ padding: '8px 10px', whiteSpace: 'nowrap', minWidth: 115 }}>Manual Enable</th>
                  </tr>
                </thead>
                <tbody>
                  {ALL_TELEMETRY_CAPABILITIES.map((cap) => {
                    const c = inspectedDs.capabilities[cap];
                    const enabled = c.status === 'supported' || c.status === 'configured_manually';
                    return (
                      <tr key={cap} style={{ borderBottom: '1px solid rgba(128,128,128,0.12)' }}>
                        <td style={{ padding: '8px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>{cap.toUpperCase()}</td>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                          <span style={{ display: 'inline-block', whiteSpace: 'nowrap' }}>
                            <Badge
                              text={c.status}
                              color={
                                enabled
                                  ? 'green'
                                  : c.status === 'unknown'
                                    ? 'orange'
                                    : c.status === 'permission_denied' || c.status === 'connection_error'
                                      ? 'red'
                                      : 'purple'
                              }
                            />
                          </span>
                        </td>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{c.source}</td>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{c.languages.join(', ') || '—'}</td>
                        <td style={{ padding: '8px 10px' }}>{c.reason}</td>
                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                          <Switch
                            value={enabled}
                            onChange={(e) => void handleToggleManualCap(inspectedDs, cap, e.currentTarget.checked)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <NativeQueryEditor datasource={inspectedDs} capability={editorCap} from="now-1h" to="now" />
          </div>
        )}
      </div>
    </PluginPage>
  );
};
