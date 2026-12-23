import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import { Alert, Button, Combobox, InlineField, InlineFieldRow, Input, LinkButton, Spinner, Stack, useStyles2 } from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { buildCorrelatedEvidence } from '../services/correlation/correlationEngine';
import { listDatasourcesWithHealth } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { DatasourceHealthItem, EvidenceRecord, ServiceDependencyGraph } from '../types';
import { ServiceDependencyGraphView } from '../components/ServiceDependencyGraphView';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

export const ServiceDependencyMapPage: React.FC = () => {
  const s = useStyles2(getDoctorSharedStyles);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [traceUid, setTraceUid] = useState('');
  const [serviceFilter, setServiceFilter] = useState('');
  const [fromRange, setFromRange] = useState('now-1h');
  const [toRange, setToRange] = useState('now');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [graph, setGraph] = useState<ServiceDependencyGraph | null>(null);
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);

  useEffect(() => {
    void listDatasourcesWithHealth(false).then((list) => {
      const tr = list.filter((d) => /tempo|jaeger/i.test(d.type));
      setDatasources(tr);
      if (tr.length > 0) {
        setTraceUid(tr[0].uid);
      }
    });
  }, []);

  const loadTopology = async () => {
    const ds = datasources.find((d) => d.uid === traceUid);
    if (!ds) {
      setError('No Tempo or Jaeger trace data source configured.');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const tracesRes = await runTracesIntelligence(ds.uid, ds.name, serviceFilter, 200, fromRange, toRange, {
        limit: 40,
        datasourceType: ds.type,
      });
      const out = buildCorrelatedEvidence({
        timeRange: { from: fromRange, to: toRange },
        tracesResult: tracesRes,
      });
      setGraph(out.dependencyGraph);
      setEvidence(out.evidenceRecords);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to extract service dependencies.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage
      subTitle="Real service topology derived from Tempo/Jaeger parent-child span relationships with error rates, P95 latency, and fault origin propagation"
    >
      <div className={s.pageContainer} data-testid="service-dependency-map-page">

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Trace Data Source">
              <Combobox
                width={26}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={traceUid || null}
                onChange={(opt) => setTraceUid(opt?.value || '')}
                placeholder="No trace source found"
              />
            </InlineField>
            <InlineField label="Service / NS Filter">
              <Input width={24} value={serviceFilter} onChange={(e) => setServiceFilter(e.currentTarget.value)} placeholder="Optional service filter" />
            </InlineField>
            <TimeRangeSelector
              from={fromRange}
              to={toRange}
              onChange={(f, t) => {
                setFromRange(f);
                setToRange(t);
              }}
            />
            <Button icon="sitemap" onClick={() => void loadTopology()} disabled={!traceUid || running}>
              {running ? 'Building Service Map...' : 'Build Real Topology Map'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && <Alert title="Topology Error" severity="error">{error}</Alert>}
        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Querying trace spans to construct observed dependency map...</span>
          </Stack>
        )}

        {graph && (
          <>
            <ServiceDependencyGraphView graph={graph} evidenceRecords={evidence} />
            {graph.suspectedOriginService && (
              <Stack direction="row" gap={1} wrap>
                <LinkButton
                  icon="link"
                  href={`${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?service=${encodeURIComponent(graph.suspectedOriginService)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                >
                  Correlate Origin Service ({graph.suspectedOriginService}) Logs + Metrics
                </LinkButton>
                {(() => {
                  const upstreamEdge = graph.edges.find((e) => e.target === graph.suspectedOriginService && e.errorCount > 0);
                  if (!upstreamEdge) {
                    return null;
                  }
                  return (
                    <LinkButton
                      variant="secondary"
                      icon="link"
                      href={`${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?service=${encodeURIComponent(upstreamEdge.source)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                    >
                      Correlate Upstream Caller ({upstreamEdge.source}) Logs + Metrics
                    </LinkButton>
                  );
                })()}
              </Stack>
            )}
          </>
        )}
      </div>
    </PluginPage>
  );
};
