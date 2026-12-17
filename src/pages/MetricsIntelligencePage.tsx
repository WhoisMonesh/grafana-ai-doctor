import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Badge,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { runMetricsIntelligence } from '../features/metrics-analysis/metricsIntelligence';
import { listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { DatasourceHealthItem, MetricsAnalysisResult } from '../types';

const METRIC_DS_TYPES = ['prometheus', 'mimir', 'influx', 'graphite', 'cloudwatch', 'azure', 'stackdriver', 'cloud-monitoring'];

export const MetricsIntelligencePage: React.FC = () => {
  const s = useStyles2(getDoctorSharedStyles);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetricsAnalysisResult | null>(null);
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);

  useEffect(() => {
    void listDatasourcesWithHealth(false).then((list) => {
      const filtered = list.filter((d) => METRIC_DS_TYPES.some((t) => d.type.toLowerCase().includes(t)));
      setDatasources(filtered);
      if (filtered.length > 0) {
        setSelectedUid(filtered[0].uid);
      }
    });
  }, []);

  const analyzeMetrics = async () => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await runMetricsIntelligence(ds.uid, ds.name, ds.type);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Metrics intelligence scan failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="metrics-intelligence-page">
        <div>
          <h2 style={{ margin: 0 }}>Metrics Intelligence</h2>
          <span className={s.muted}>
            Discover available metrics across Prometheus, Mimir, InfluxDB, Graphite, CloudWatch, Azure Monitor, and Google Cloud Monitoring
          </span>
        </div>

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Metric Data Source">
              <Combobox
                width={38}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
                placeholder="No compatible metric data sources found"
              />
            </InlineField>
            <Button icon="chart-line" onClick={() => void analyzeMetrics()} disabled={!selectedUid || running}>
              {running ? 'Discovering & Checking...' : 'Discover & Analyze Metrics'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Metrics Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Discovering metric names and running safe diagnostic queries...</span>
          </Stack>
        )}

        {result && (
          <>
            <div className={s.grid2}>
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Executed Diagnostic Checks</h4>
                <Stack direction="column" gap={1}>
                  {result.executedChecks.map((c) => (
                    <div key={c.label} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 8 }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="center">
                        <strong>{c.label}</strong>
                        <Badge
                          text={c.status === 'ok' ? `Latest: ${c.latestValue}` : c.status.toUpperCase()}
                          color={c.status === 'ok' ? 'green' : c.status === 'empty' ? 'orange' : 'red'}
                        />
                      </Stack>
                      {c.error && <div className={s.muted}>{c.error}</div>}
                      <pre className={s.codeBox}>{c.query}</pre>
                    </div>
                  ))}
                </Stack>
              </div>

              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Discovered Metrics ({result.discoveredMetricCount})</h4>
                {result.discoveredMetrics.length === 0 ? (
                  <p className={s.muted}>Metric discovery returned no metric list for this data source type.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {result.discoveredMetrics.slice(0, 20).map((m) => (
                      <div key={m.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <code>{m.name}</code>
                        <Badge text={m.category} color="blue" />
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            </div>

            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Recommended Queries for {result.datasourceName}</h4>
              <Stack direction="column" gap={1}>
                {result.generatedQueries.map((q) => (
                  <div key={q.title}>
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <span>
                        <strong>{q.title}</strong> — <span className={s.muted}>{q.purpose}</span>
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="copy"
                        onClick={() => {
                          void navigator.clipboard.writeText(q.query);
                          setCopiedQuery(q.title);
                          setTimeout(() => setCopiedQuery(null), 1500);
                        }}
                      >
                        {copiedQuery === q.title ? 'Copied' : 'Copy'}
                      </Button>
                    </Stack>
                    <pre className={s.codeBox}>{q.query}</pre>
                  </div>
                ))}
              </Stack>
            </div>
          </>
        )}
      </div>
    </PluginPage>
  );
};
