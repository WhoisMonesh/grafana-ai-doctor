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
import {
  discoverTraceServices,
  runTracesIntelligence,
  TraceStatusFilter,
} from '../features/traces-analysis/tracesIntelligence';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { listDatasourcesWithHealth, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DatasourceHealthItem,
  InvestigationReport,
  StructuredDiagnosticOutput,
  TraceAnalysisResult,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface TracesIntelligencePageProps {
  settings?: Partial<AppPluginSettings>;
}

export const TracesIntelligencePage: React.FC<TracesIntelligencePageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [discoveredServices, setDiscoveredServices] = useState<string[]>([]);
  const [serviceFilter, setServiceFilter] = useState(() => new URLSearchParams(location.search).get('service') || '');
  const [operationFilter, setOperationFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<TraceStatusFilter>('all');
  const [minSlowMs, setMinSlowMs] = useState('500');
  const [maxSlowMs, setMaxSlowMs] = useState('');
  const [limit, setLimit] = useState('25');
  const [traceId, setTraceId] = useState('');
  const [customQuery, setCustomQuery] = useState('');
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TraceAnalysisResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    void listDatasourcesWithHealth(false).then((list) => {
      const traceDs = list.filter((d) => /tempo|jaeger|zipkin/i.test(d.type));
      setDatasources(traceDs);
      if (traceDs.length > 0) {
        setSelectedUid(traceDs[0].uid);
      }
    });
  }, []);

  useEffect(() => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    let active = true;
    void discoverTraceServices(ds.uid, ds.type).then((svcs) => {
      if (active) {
        setDiscoveredServices(svcs);
      }
    });
    return () => {
      active = false;
    };
  }, [datasources, selectedUid]);

  const analyzeTraces = async (withAiDiagnosis = false) => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await runTracesIntelligence(
        ds.uid,
        ds.name,
        serviceFilter,
        Math.max(10, Number(minSlowMs) || 500),
        fromRange,
        toRange,
        {
          operationFilter,
          statusFilter,
          maxDurationMs: maxSlowMs ? Number(maxSlowMs) : undefined,
          limit: Number(limit) || 25,
          traceId,
          customQuery,
          datasourceType: ds.type,
        }
      );
      setResult(res);

      if (withAiDiagnosis) {
        const fallback: StructuredDiagnosticOutput = {
          executiveSummary: `Analyzed ${res.tracesAnalyzed} trace(s) in ${ds.name} (${fromRange}..${toRange}): ${res.failedTracesCount} failed traces, P95=${res.p95DurationMs ?? 'N/A'}ms, max=${res.maxDurationMs ?? 'N/A'}ms.`,
          overallSeverity: res.failedTracesCount > 0 ? 'critical' : res.spanIssues.length > 0 ? 'high' : 'info',
          affectedResources: res.serviceStats?.map((ss) => ss.serviceName) || [ds.name],
          confirmedObservations: [
            ...res.correlatedSignals,
            ...res.spanIssues.slice(0, 8).map((sp) => `${sp.serviceName}/${sp.operationName}: ${sp.durationMs}ms (${sp.statusCode})${sp.errorMessage ? ` - ${sp.errorMessage}` : ''}`),
          ],
          stronglySupportedConclusions: res.correlatedSignals,
          possibleExplanations: [],
          unknownInformation: [],
          detectedIssues: res.spanIssues.slice(0, 8).map((sp) => ({
            id: `${sp.traceId}-${sp.spanId}`,
            title: `${sp.category.replace(/_/g, ' ')}: ${sp.serviceName} / ${sp.operationName}`,
            severity: sp.category === 'failed_span' ? 'critical' : 'high',
            affectedComponent: sp.serviceName,
            category: sp.category === 'failed_span' ? 'error_spike' : 'latency_regression',
            evidence: [`Trace ${sp.traceId}: ${sp.durationMs}ms status=${sp.statusCode}`],
            likelyCause: sp.errorMessage || `High duration (${sp.durationMs}ms) in ${sp.category}.`,
            confidence: 'confirmed',
          })),
          rootCauseHypotheses: [],
          confidence: 'high',
          operationalImpact: res.failedTracesCount > 0 ? 'Distributed request failures or downstream slowdowns observed.' : 'Latency profile captured.',
          recommendedFixes: [],
          suggestedQueries: [],
          verificationSteps: [],
          generatedBy: 'deterministic_fallback',
          generatedAt: new Date().toISOString(),
        };
        const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
        startStream(
          {
            title: `Trace Analysis: ${ds.name}${serviceFilter ? ` (${serviceFilter})` : ''}`,
            taskType: 'traces',
            evidencePayload: {
              datasource: ds.name,
              window: `${fromRange}..${toRange}`,
              filters: { serviceFilter, operationFilter, statusFilter, minSlowMs, traceId },
              serviceStats: res.serviceStats,
              serviceDependencies: res.serviceDependencies,
              spanIssues: res.spanIssues.slice(0, 25),
            },
            deterministicFindings: fallback,
            modelTier: settings?.preferredModel ?? 'base',
            timeoutMs: settings?.llmTimeoutMs ?? 60000,
            maxContextTokens: settings?.maxContextTokens ?? 10000,
            redactionPolicy,
          },
          fallback,
          llmReady
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Trace analysis failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSaveReport = async () => {
    if (!result || !streamState.structured) {
      return;
    }
    const id = `traces-${result.datasourceUid}-${Date.now().toString(36)}`;
    const report: InvestigationReport = {
      id,
      title: `Trace Intelligence: ${result.datasourceName}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'traces',
      timeRange: { from: fromRange, to: toRange },
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      findings: [],
      anomalies: [],
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaveMessage(ok ? `Saved trace report "${id}".` : 'Failed to save trace report.');
  };

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="traces-intelligence-page">
        <div>
          <h2 style={{ margin: 0 }}>Trace Intelligence</h2>
          <span className={s.muted}>
            Inspect Tempo & Jaeger slow spans, failed spans, per-service P95 breakdown, DB/external bottlenecks, and TraceQL filters
          </span>
        </div>

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Tracing Data Source">
              <Combobox
                width={26}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => {
                  const val = opt?.value || '';
                  setSelectedUid(val);
                  if (!val) {
                    setDiscoveredServices([]);
                  }
                }}
                placeholder="No Tempo/Jaeger data source found"
              />
            </InlineField>
            {discoveredServices.length > 0 && (
              <InlineField label="Discovered Service">
                <Combobox
                  width={22}
                  options={[
                    { label: 'All Services', value: '' },
                    ...discoveredServices.map((sv) => ({ label: sv, value: sv })),
                  ]}
                  value={discoveredServices.includes(serviceFilter) ? serviceFilter : ''}
                  onChange={(opt) => setServiceFilter(opt?.value || '')}
                />
              </InlineField>
            )}
            <InlineField label="Service Filter">
              <Input
                width={20}
                value={serviceFilter}
                onChange={(e) => setServiceFilter(e.currentTarget.value)}
                placeholder="e.g. payment-service"
              />
            </InlineField>
            <TimeRangeSelector
              from={fromRange}
              to={toRange}
              onChange={(f, t) => {
                setFromRange(f);
                setToRange(t);
              }}
            />
          </InlineFieldRow>

          <InlineFieldRow>
            <InlineField label="Span / Operation">
              <Input
                width={20}
                value={operationFilter}
                onChange={(e) => setOperationFilter(e.currentTarget.value)}
                placeholder="e.g. POST /charge"
              />
            </InlineField>
            <InlineField label="Status / Focus">
              <Combobox
                width={18}
                options={[
                  { label: 'All Spans', value: 'all' },
                  { label: 'Errors Only', value: 'errors_only' },
                  { label: 'Slow Spans Only', value: 'slow_only' },
                  { label: 'DB Bottlenecks', value: 'db_only' },
                  { label: 'External HTTP/RPC', value: 'external_only' },
                ]}
                value={statusFilter}
                onChange={(opt) => setStatusFilter((opt?.value as TraceStatusFilter) || 'all')}
              />
            </InlineField>
            <InlineField label="Min ms">
              <Input width={10} type="number" value={minSlowMs} onChange={(e) => setMinSlowMs(e.currentTarget.value)} />
            </InlineField>
            <InlineField label="Max ms">
              <Input width={10} type="number" value={maxSlowMs} placeholder="Any" onChange={(e) => setMaxSlowMs(e.currentTarget.value)} />
            </InlineField>
            <InlineField label="Limit">
              <Combobox
                width={10}
                options={[
                  { label: '10', value: '10' },
                  { label: '25', value: '25' },
                  { label: '50', value: '50' },
                  { label: '100', value: '100' },
                ]}
                value={limit}
                onChange={(opt) => setLimit(opt?.value || '25')}
              />
            </InlineField>
          </InlineFieldRow>

          <InlineFieldRow>
            <InlineField label="Trace ID (Optional)">
              <Input width={24} value={traceId} onChange={(e) => setTraceId(e.currentTarget.value)} placeholder="Direct trace lookup..." />
            </InlineField>
            <InlineField label="Custom TraceQL (Optional)" grow>
              <Input
                width={36}
                value={customQuery}
                onChange={(e) => setCustomQuery(e.currentTarget.value)}
                placeholder='{status=error && duration>500ms}'
              />
            </InlineField>
            <Button icon="sitemap" onClick={() => void analyzeTraces(false)} disabled={!selectedUid || running}>
              {running ? 'Searching...' : 'Analyze Traces'}
            </Button>
            <Button variant="primary" icon="comments-alt" onClick={() => void analyzeTraces(true)} disabled={!selectedUid || running}>
              Analyze + AI Bottlenecks
            </Button>
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel AI
              </Button>
            )}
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
            <span>Searching traces and inspecting span latencies...</span>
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
              <div className={s.statCard}>
                <span className={s.muted}>Critical Path P95</span>
                <span className={s.statValue}>
                  {result.criticalPathDurationMs !== undefined && result.criticalPathDurationMs !== null
                    ? `${result.criticalPathDurationMs} ms`
                    : 'Unavailable'}
                </span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Origin Candidate</span>
                <span className={s.statValue}>{result.originService || result.rootServiceName || 'N/A'}</span>
              </div>
            </div>

            {result.diagnosticAnswers && result.diagnosticAnswers.length > 0 && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Trace Investigation Diagnostic Summary</h4>
                <div className={s.grid2}>
                  {result.diagnosticAnswers.map((qa) => (
                    <div key={qa.question}>
                      <strong>{qa.question}</strong>
                      <div className={s.muted}>{qa.answer}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {result.correlatedSignals.length > 0 && (
              <Alert title="Cross-Signal Correlation Hints" severity="info">
                <ul className={s.listReset}>
                  {result.correlatedSignals.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </Alert>
            )}

            {result.serviceStats && result.serviceStats.length > 0 && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Per-Service Latency & Error Breakdown ({result.serviceStats.length})</h4>
                <Stack direction="column" gap={0.5}>
                  {result.serviceStats.map((sv) => (
                    <div
                      key={sv.serviceName}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        borderBottom: '1px solid rgba(128,128,128,0.15)',
                        paddingBottom: 4,
                        flexWrap: 'wrap',
                      }}
                    >
                      <strong>{sv.serviceName}</strong>
                      <span className={s.muted}>
                        spans={sv.spanCount} • errors={sv.errorCount} • P95={sv.p95Ms}ms • max={sv.maxMs}ms{' '}
                        <LinkButton
                          size="sm"
                          variant="secondary"
                          href={`${PLUGIN_BASE_URL}/${ROUTES.Logs}?service=${encodeURIComponent(sv.serviceName)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                        >
                          Inspect Logs
                        </LinkButton>
                      </span>
                    </div>
                  ))}
                </Stack>
              </div>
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
                  <p className={s.muted}>No slow or failed spans matched the active filters.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {result.spanIssues.map((sp) => (
                      <div key={`${sp.traceId}-${sp.spanId}`}>
                        <Badge
                          text={sp.category.replace(/_/g, ' ')}
                          color={sp.category === 'failed_span' ? 'red' : 'orange'}
                        />{' '}
                        <strong>{sp.serviceName}</strong> / {sp.operationName} ({sp.durationMs} ms){' '}
                        <LinkButton
                          size="sm"
                          variant="secondary"
                          icon="link"
                          href={`${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?service=${encodeURIComponent(sp.serviceName)}&traceId=${encodeURIComponent(sp.traceId)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                        >
                          Correlate with Logs and Metrics
                        </LinkButton>
                        <div className={s.muted}>
                          Trace <code>{sp.traceId}</code> {sp.errorMessage ? `• ${sp.errorMessage}` : ''}
                        </div>
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            </div>

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSaveReport()}
              reportSavedMessage={saveMessage}
              llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
              redactionPolicy={redactionPolicy}
              modelTier={settings?.preferredModel ?? 'base'}
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
