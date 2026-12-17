import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Badge,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Input,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { DatasourceHealthItem, TraceAnalysisResult } from '../types';

export const TracesIntelligencePage: React.FC = () => {
  const s = useStyles2(getDoctorSharedStyles);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [serviceFilter, setServiceFilter] = useState('');
  const [minSlowMs, setMinSlowMs] = useState('500');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TraceAnalysisResult | null>(null);

  useEffect(() => {
    void listDatasourcesWithHealth(false).then((list) => {
      const traceDs = list.filter((d) => /tempo|jaeger|zipkin/i.test(d.type));
      setDatasources(traceDs);
      if (traceDs.length > 0) {
        setSelectedUid(traceDs[0].uid);
      }
    });
  }, []);

  const analyzeTraces = async () => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await runTracesIntelligence(
        ds.uid,
        ds.name,
        serviceFilter,
        Math.max(50, Number(minSlowMs) || 500)
      );
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Trace analysis failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="traces-intelligence-page">
        <div>
          <h2 style={{ margin: 0 }}>Trace Intelligence</h2>
          <span className={s.muted}>
            Inspect Tempo slow spans, failed spans, database/external API bottlenecks, and service dependencies
          </span>
        </div>

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Tracing Data Source">
              <Combobox
                width={30}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
                placeholder="No Tempo/tracing data source found"
              />
            </InlineField>
            <InlineField label="Service Name (Optional)">
              <Input
                width={22}
                value={serviceFilter}
                onChange={(e) => setServiceFilter(e.currentTarget.value)}
                placeholder="e.g. payment-service"
              />
            </InlineField>
            <InlineField label="Slow Span Threshold (ms)">
              <Input
                width={12}
                type="number"
                value={minSlowMs}
                onChange={(e) => setMinSlowMs(e.currentTarget.value)}
              />
            </InlineField>
            <Button icon="sitemap" onClick={() => void analyzeTraces()} disabled={!selectedUid || running}>
              {running ? 'Analyzing Traces...' : 'Analyze Traces'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Trace Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Searching Tempo traces and inspecting span latencies...</span>
          </Stack>
        )}

        {result && (
          <>
            <div className={s.grid4}>
              <div className={s.statCard}>
                <span className={s.muted}>Traces Analyzed</span>
                <span className={s.statValue}>{result.tracesAnalyzed}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Failed Traces</span>
                <span className={s.statValue}>{result.failedTracesCount}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>P95 Trace Duration</span>
                <span className={s.statValue}>{result.p95DurationMs !== null ? `${result.p95DurationMs} ms` : 'Unavailable'}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Max Duration</span>
                <span className={s.statValue}>{result.maxDurationMs !== null ? `${result.maxDurationMs} ms` : 'Unavailable'}</span>
              </div>
            </div>

            {result.correlatedSignals.length > 0 && (
              <Alert title="Cross-Signal Correlation Hints" severity="info">
                <ul className={s.listReset}>
                  {result.correlatedSignals.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </Alert>
            )}

            <div className={s.grid2}>
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Service Dependency Edges ({result.serviceDependencies.length})</h4>
                {result.serviceDependencies.length === 0 ? (
                  <p className={s.muted}>No cross-service span dependencies found in inspected traces.</p>
                ) : (
                  <ul className={s.listReset}>
                    {result.serviceDependencies.map((edge) => (
                      <li key={`${edge.parent}->${edge.child}`}>
                        <strong>{edge.parent}</strong> → <strong>{edge.child}</strong> ({edge.callCount} calls, {edge.errorCount} errors)
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Slow & Failed Spans ({result.spanIssues.length})</h4>
                {result.spanIssues.length === 0 ? (
                  <p className={s.muted}>No slow or failed spans exceeding threshold.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {result.spanIssues.map((sp) => (
                      <div key={`${sp.traceId}-${sp.spanId}`}>
                        <Badge
                          text={sp.category.replace(/_/g, ' ')}
                          color={sp.category === 'failed_span' ? 'red' : 'orange'}
                        />{' '}
                        <strong>{sp.serviceName}</strong> / {sp.operationName} ({sp.durationMs} ms)
                        <div className={s.muted}>
                          Trace <code>{sp.traceId}</code> {sp.errorMessage ? `• ${sp.errorMessage}` : ''}
                        </div>
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </PluginPage>
  );
};
