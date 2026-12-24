import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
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
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import {
  discoverMetricsForDatasource,
  evaluateGoldenSignalsAndSlo,
  runAdhocMetricQuery,
  runMetricsIntelligence,
} from '../features/metrics-analysis/metricsIntelligence';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DiscoveredMetricSummary,
  GoldenSignalsSummary,
  MetricsAnalysisResult,
  PanelNumericSeriesStat,
  StructuredDiagnosticOutput,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { NativeQueryEditor } from '../components/NativeQueryEditor';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface MetricsIntelligencePageProps {
  settings?: Partial<AppPluginSettings>;
}

export const MetricsIntelligencePage: React.FC<MetricsIntelligencePageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();
  const { getByCapability } = useDataSourceDiscovery(settings);
  const datasources = getByCapability('metrics');
  const [manualUid, setSelectedUid] = useState('');
  const [showNativeEditor, setShowNativeEditor] = useState(false);
  const [preloadedMetrics, setPreloadedMetrics] = useState<DiscoveredMetricSummary[]>([]);
  const [selectedMetricName, setSelectedMetricName] = useState('');
  const [fromRange, setFromRange] = useState('now-1h');
  const [toRange, setToRange] = useState('now');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [metricSearch, setMetricSearch] = useState('');
  const [customQuery, setCustomQuery] = useState('');
  const [customSeries, setCustomSeries] = useState<PanelNumericSeriesStat[] | null>(null);
  const [running, setRunning] = useState(false);
  const [runningAdhoc, setRunningAdhoc] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetricsAnalysisResult | null>(null);
  const [goldenSignals, setGoldenSignals] = useState<GoldenSignalsSummary | null>(null);
  const [sloTarget, setSloTarget] = useState('99.9');
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);

  const qpDsUid = new URLSearchParams(location.search).get('dsUid') || '';
  const preferredDs = datasources.find((d) => /prom|mimir/i.test(d.type)) ?? datasources[0];
  const selectedUid =
    manualUid && datasources.some((d) => d.uid === manualUid)
      ? manualUid
      : qpDsUid && datasources.some((d) => d.uid === qpDsUid)
        ? qpDsUid
        : preferredDs?.uid ?? '';

  // Automatically discover metrics & run initial diagnostic population whenever a Metric Data Source is selected
  useEffect(() => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    let active = true;
    void discoverMetricsForDatasource(ds.uid, ds.type, fromRange, toRange).then((metrics) => {
      if (!active) {
        return;
      }
      setPreloadedMetrics(metrics);
      if (metrics.length > 0) {
        setSelectedMetricName((prev) => (prev && metrics.some((m) => m.name === prev) ? prev : metrics[0].name));
      }
    });
    void Promise.all([
      runMetricsIntelligence(ds.uid, ds.name, ds.type, fromRange, toRange),
      evaluateGoldenSignalsAndSlo(ds.uid, ds.type, {
        from: fromRange,
        to: toRange,
        sloTargetPercent: Number(sloTarget) || 99.9,
      }),
    ])
      .then(([res, gs]) => {
        if (!active) {
          return;
        }
        setResult(res);
        setGoldenSignals(gs);
        if (res.discoveredMetrics.length > 0) {
          setPreloadedMetrics(res.discoveredMetrics);
        }
      })
      .catch(() => {
        // Non-fatal on auto-preload; manual Analyze displays explicit error banner
      });
    return () => {
      active = false;
    };
  }, [datasources, fromRange, selectedUid, sloTarget, toRange]);

  const analyzeMetrics = async () => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const [res, gs] = await Promise.all([
        runMetricsIntelligence(ds.uid, ds.name, ds.type, fromRange, toRange),
        evaluateGoldenSignalsAndSlo(ds.uid, ds.type, {
          from: fromRange,
          to: toRange,
          sloTargetPercent: Number(sloTarget) || 99.9,
        }),
      ]);
      setResult(res);
      setGoldenSignals(gs);
      if (res.discoveredMetrics.length > 0) {
        setPreloadedMetrics(res.discoveredMetrics);
      }

      const fallback: StructuredDiagnosticOutput = {
        executiveSummary: `Metrics Intelligence inspected ${res.discoveredMetricCount} metric(s) on "${ds.name}". ${gs.explanation}`,
        overallSeverity: gs.status === 'critical' ? 'critical' : gs.status === 'degraded' ? 'high' : 'info',
        affectedResources: [ds.name, ...res.executedChecks.filter((c) => c.status === 'ok').map((c) => c.label)].slice(0, 8),
        confirmedObservations: [
          ...res.executedChecks
            .filter((c) => c.latestValue !== null)
            .map((c) => `${c.label}: latest=${c.latestValue} (query: ${c.query})`),
          ...res.findings,
        ],
        stronglySupportedConclusions: res.findings,
        possibleExplanations: [],
        unknownInformation: gs.status === 'insufficient_data' ? ['Some Golden Signal HTTP metrics were not discovered on this infrastructure datasource.'] : [],
        detectedIssues: [],
        rootCauseHypotheses: [],
        confidence: res.findings.length > 0 ? 'high' : 'medium',
        operationalImpact: gs.explanation,
        recommendedFixes: [],
        suggestedQueries: res.generatedQueries.slice(0, 6).map((q) => ({
          label: q.title,
          datasourceType: ds.type,
          query: q.query,
          purpose: q.purpose,
        })),
        verificationSteps: [],
        generatedBy: 'deterministic_fallback',
        generatedAt: new Date().toISOString(),
      };
      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
      startStream(
        {
          title: `Metrics Intelligence (${ds.name})`,
          taskType: 'metrics',
          evidencePayload: {
            datasource: { uid: ds.uid, name: ds.name, type: ds.type },
            timeRange: { from: fromRange, to: toRange },
            goldenSignals: gs,
            executedChecks: res.executedChecks,
            discoveredSample: res.discoveredMetrics.slice(0, 40).map((m) => m.name),
          },
          deterministicFindings: res.findings,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
          redactionPolicy,
        },
        fallback,
        llmReady
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Metrics intelligence scan failed.');
    } finally {
      setRunning(false);
    }
  };

  const evaluateAdhoc = async () => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds || !customQuery.trim()) {
      return;
    }
    setRunningAdhoc(true);
    setError(null);
    try {
      const out = await runAdhocMetricQuery(ds.uid, ds.type, customQuery, fromRange, toRange);
      if (out.status === 'error') {
        setError(out.errors.join('; ') || 'Custom metric query failed.');
      }
      setCustomSeries(out.series);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Ad-hoc query failed.');
    } finally {
      setRunningAdhoc(false);
    }
  };

  const availableMetrics = result?.discoveredMetrics?.length ? result.discoveredMetrics : preloadedMetrics;
  const filteredMetrics = availableMetrics.filter((m) => {
    if (categoryFilter !== 'all' && m.category !== categoryFilter) {
      return false;
    }
    if (metricSearch.trim()) {
      return m.name.toLowerCase().includes(metricSearch.trim().toLowerCase());
    }
    return true;
  });

  return (
    <PluginPage
      subTitle="Discover metrics across cloud & on-prem servers (node/windows/OTel), inspect Golden Signals & SLO burn rate, and evaluate queries"
    >
      <div className={s.pageContainer} data-testid="metrics-intelligence-page">
        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Metric Data Source">
              <Combobox
                width={30}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => {
                  setSelectedUid(opt?.value || '');
                  setPreloadedMetrics([]);
                  setSelectedMetricName('');
                }}
                placeholder="No compatible metric data sources found"
              />
            </InlineField>
            {preloadedMetrics.length > 0 && (
              <InlineField label={`Discovered Metric (${preloadedMetrics.length})`}>
                <Combobox
                  width={34}
                  options={preloadedMetrics.slice(0, 150).map((m) => ({
                    label: `${m.name} (${m.category})`,
                    value: m.name,
                  }))}
                  value={selectedMetricName || null}
                  onChange={(opt) => {
                    const name = opt?.value || '';
                    setSelectedMetricName(name);
                    if (name) {
                      setCustomQuery(name.endsWith('_total') || name.endsWith('_count') ? `rate(${name}[5m])` : name);
                    }
                  }}
                />
              </InlineField>
            )}
            <TimeRangeSelector
              from={fromRange}
              to={toRange}
              onChange={(f, t) => {
                setFromRange(f);
                setToRange(t);
              }}
            />
            <InlineField label="SLO Target (%)">
              <Input width={10} value={sloTarget} onChange={(e) => setSloTarget(e.currentTarget.value)} />
            </InlineField>
            <Button icon="chart-line" onClick={() => void analyzeMetrics()} disabled={!selectedUid || running}>
              {running ? 'Discovering & Checking...' : 'Analyze + AI Metrics'}
            </Button>
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel Stream
              </Button>
            )}
            {selectedUid && (
              <>
                <Button size="sm" variant="secondary" icon="edit" onClick={() => setShowNativeEditor((v) => !v)}>
                  {showNativeEditor ? 'Hide Native Query Editor' : 'Open Native Query Editor'}
                </Button>
                <LinkButton
                  icon="link"
                  variant="secondary"
                  href={`${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?dsProm=${encodeURIComponent(selectedUid)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                >
                  Correlate with Logs
                </LinkButton>
              </>
            )}
          </InlineFieldRow>

          {showNativeEditor && (
            <div style={{ marginTop: 12 }}>
              <NativeQueryEditor
                datasource={datasources.find((d) => d.uid === selectedUid)}
                capability="metrics"
                from={fromRange}
                to={toRange}
                initialExpression={customQuery}
                onExpressionChange={(expr) => setCustomQuery(expr)}
              />
            </div>
          )}

          <InlineFieldRow>
            <InlineField label="Ad-hoc PromQL / Metric Query" grow>
              <Input
                width={50}
                value={customQuery}
                onChange={(e) => setCustomQuery(e.currentTarget.value)}
                placeholder="e.g. 100 - (windows_logical_disk_free_bytes / windows_logical_disk_size_bytes * 100)"
              />
            </InlineField>
            <Button
              variant="secondary"
              icon="play"
              onClick={() => void evaluateAdhoc()}
              disabled={!selectedUid || !customQuery.trim() || runningAdhoc}
            >
              {runningAdhoc ? 'Evaluating...' : 'Run Query'}
            </Button>
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Metrics Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {goldenSignals && (
          <div className={s.card} data-testid="golden-signals-view">
            <div className={s.cardHeader}>
              <div>
                <h4 style={{ margin: 0 }}>Four Golden Signals & SLO Error Budget</h4>
                <span className={s.muted}>{goldenSignals.explanation}</span>
              </div>
              <Stack direction="row" gap={1}>
                <Badge
                  text={`Health: ${goldenSignals.status}`}
                  color={goldenSignals.status === 'critical' ? 'red' : goldenSignals.status === 'degraded' ? 'orange' : goldenSignals.status === 'healthy' ? 'green' : 'purple'}
                />
                <Badge
                  text={`Burn Rate: ${goldenSignals.burnRateStatus.replace(/_/g, ' ')}`}
                  color={goldenSignals.burnRateStatus === 'fast_burn' ? 'red' : goldenSignals.burnRateStatus === 'slow_burn' ? 'orange' : 'blue'}
                />
              </Stack>
            </div>
            <div className={s.grid4}>
              <div className={s.statCard}>
                <span className={s.muted}>Latency (P95)</span>
                <span className={s.statValue}>{goldenSignals.latencyP95Ms !== null ? `${goldenSignals.latencyP95Ms.toFixed(1)} ms` : 'Unavailable'}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Traffic (RPS)</span>
                <span className={s.statValue}>{goldenSignals.trafficRps !== null ? goldenSignals.trafficRps.toFixed(2) : 'Unavailable'}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Error Rate (5xx)</span>
                <span className={s.statValue}>{goldenSignals.errorRatePercent !== null ? `${goldenSignals.errorRatePercent.toFixed(2)}%` : 'Unavailable'}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Saturation (Peak)</span>
                <span className={s.statValue}>{goldenSignals.saturationPercent !== null ? `${goldenSignals.saturationPercent.toFixed(2)}%` : 'Unavailable'}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Error Budget Remaining</span>
                <span className={s.statValue}>
                  {goldenSignals.errorBudgetRemainingPercent !== null ? `${goldenSignals.errorBudgetRemainingPercent}%` : 'Unavailable'}
                </span>
              </div>
            </div>
          </div>
        )}

        {customSeries && (
          <div className={s.card}>
            <h4 style={{ marginTop: 0 }}>Ad-Hoc Query Series Results ({customSeries.length})</h4>
            {customSeries.length === 0 ? (
              <p className={s.muted}>Query returned zero numeric series in {fromRange}..{toRange}.</p>
            ) : (
              <Stack direction="column" gap={0.5}>
                {customSeries.slice(0, 25).map((ns, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      borderBottom: '1px solid rgba(128,128,128,0.15)',
                      paddingBottom: 4,
                      flexWrap: 'wrap',
                    }}
                  >
                    <code>{ns.fieldName}</code>
                    <span className={s.muted}>
                      latest={ns.latest ?? 'N/A'} • max={ns.max ?? 'N/A'} • mean={ns.mean ?? 'N/A'} • min={ns.min ?? 'N/A'}
                    </span>
                  </div>
                ))}
              </Stack>
            )}
          </div>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Discovering metric names and running safe diagnostic checks...</span>
          </Stack>
        )}

        {result && (
          <>
            {result.findings.length > 0 && (
              <Alert title="Metrics Health Findings" severity="warning">
                <ul className={s.listReset}>
                  {result.findings.map((f, idx) => (
                    <li key={idx}>{f}</li>
                  ))}
                </ul>
              </Alert>
            )}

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
                <div className={s.cardHeader}>
                  <h4 style={{ margin: 0 }}>Discovered Metrics ({filteredMetrics.length} / {result.discoveredMetricCount})</h4>
                </div>
                <InlineFieldRow>
                  <InlineField label="Category">
                    <Combobox
                      width={16}
                      options={[
                        { label: 'All', value: 'all' },
                        { label: 'Disk / FS', value: 'disk' },
                        { label: 'CPU', value: 'cpu' },
                        { label: 'Memory', value: 'memory' },
                        { label: 'Network', value: 'network' },
                        { label: 'Errors', value: 'errors' },
                        { label: 'Latency', value: 'latency' },
                        { label: 'HTTP Rate', value: 'http_rate' },
                        { label: 'Database', value: 'database' },
                        { label: 'Kubernetes', value: 'kubernetes' },
                        { label: 'Availability', value: 'availability' },
                      ]}
                      value={categoryFilter}
                      onChange={(opt) => setCategoryFilter(opt?.value || 'all')}
                    />
                  </InlineField>
                  <InlineField label="Search">
                    <Input
                      width={20}
                      value={metricSearch}
                      onChange={(e) => setMetricSearch(e.currentTarget.value)}
                      placeholder="Filter metric names..."
                    />
                  </InlineField>
                </InlineFieldRow>
                {filteredMetrics.length === 0 ? (
                  <p className={s.muted}>No discovered metrics matched the selected filters.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {filteredMetrics.slice(0, 30).map((m) => (
                      <div key={m.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <code style={{ cursor: 'pointer' }} onClick={() => setCustomQuery(m.name)}>
                          {m.name}
                        </code>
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
                      <Stack direction="row" gap={0.5}>
                        <Button size="sm" variant="secondary" icon="play" onClick={() => setCustomQuery(q.query)}>
                          Load in Runner
                        </Button>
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
                    </Stack>
                    <pre className={s.codeBox}>{q.query}</pre>
                  </div>
                ))}
              </Stack>
            </div>

            <DiagnosticResultView
              streamProgress={streamState}
              llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
              redactionPolicy={redactionPolicy}
              modelTier={settings?.preferredModel ?? 'base'}
              reportMeta={{
                title: `Metrics Intelligence: ${result.datasourceName}`,
                timeRange: { from: fromRange, to: toRange },
              }}
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
