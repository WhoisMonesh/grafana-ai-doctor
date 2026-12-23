import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { executeStructuredRcaWorkflow } from '../features/root-cause-analysis/rcaEngine';
import { buildLogQueryForDatasource, discoverLogLabelsForDatasource, runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { fetchFiringGrafanaAlerts, listDashboards, listDatasourcesWithHealth, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { computeTelemetryFingerprint } from '../services/realtime/telemetryEngine';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DashboardSummaryItem,
  DatasourceHealthItem,
  InvestigationReport,
  LogsAnalysisResult,
  PanelSnapshot,
  RcaInvestigationResult,
  TraceAnalysisResult,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { EvidenceDrawerView } from '../components/EvidenceDrawerView';
import { IncidentTimelineView } from '../components/IncidentTimelineView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { ServiceDependencyGraphView } from '../components/ServiceDependencyGraphView';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface RootCauseAnalysisPageProps {
  settings?: Partial<AppPluginSettings>;
}

type RcaTabId =
  | 'executive_summary'
  | 'root_cause'
  | 'metrics'
  | 'logs'
  | 'traces'
  | 'correlation'
  | 'timeline'
  | 'dependencies'
  | 'evidence'
  | 'remediation';

const INVESTIGATION_TABS: Array<{ id: RcaTabId; label: string }> = [
  { id: 'executive_summary', label: 'Executive Summary' },
  { id: 'root_cause', label: 'Root Cause' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'logs', label: 'Logs' },
  { id: 'traces', label: 'Traces' },
  { id: 'correlation', label: 'Correlation' },
  { id: 'timeline', label: 'Incident Timeline' },
  { id: 'dependencies', label: 'Service Dependencies' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'remediation', label: 'Remediation' },
];

export const RootCauseAnalysisPage: React.FC<RootCauseAnalysisPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [panels, setPanels] = useState<PanelSnapshot[]>([]);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [selectedPanelId, setSelectedPanelId] = useState<string>('all');
  const [selectedLokiUid, setSelectedLokiUid] = useState('');
  const [selectedTempoUid, setSelectedTempoUid] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');
  const [refreshSec, setRefreshSec] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<RcaTabId>('executive_summary');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rcaResult, setRcaResult] = useState<RcaInvestigationResult | null>(null);
  const [logsResultState, setLogsResultState] = useState<LogsAnalysisResult | null>(null);
  const [tracesResultState, setTracesResultState] = useState<TraceAnalysisResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const lastFingerprintRef = useRef<string>('');

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paramUid = params.get('dashboardUid');
    const paramPanelId = params.get('panelId');
    const paramFrom = params.get('from');
    const paramTo = params.get('to');

    void Promise.all([listDashboards('', 80), listDatasourcesWithHealth(false)]).then(([dList, dsList]) => {
      setDashboards(dList);
      setDatasources(dsList);
      if (paramFrom) {
        setFromRange(paramFrom);
      }
      if (paramTo) {
        setToRange(paramTo);
      }
      if (paramUid) {
        setSelectedUid(paramUid);
        if (paramPanelId) {
          setSelectedPanelId(paramPanelId);
        }
      } else if (dList.length > 0 && !selectedUid) {
        setSelectedUid(dList[0].uid);
      }
      const loki = dsList.find((d) => /loki|elastic|opensearch/i.test(d.type));
      const tempo = dsList.find((d) => /tempo|jaeger/i.test(d.type));
      if (loki) {
        setSelectedLokiUid(loki.uid);
      }
      if (tempo) {
        setSelectedTempoUid(tempo.uid);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  useEffect(() => {
    if (!selectedUid) {
      return;
    }
    let active = true;
    void collectDashboardSnapshot(selectedUid, { executeQueries: false })
      .then((snap) => {
        if (active) {
          setPanels(snap.panels);
        }
      })
      .catch(() => {
        if (active) {
          setPanels([]);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedUid]);

  const runRca = useCallback(async (isAutoRefresh = false) => {
    if (!selectedUid || (isAutoRefresh && runningRef.current)) {
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    setSaveMessage(null);
    try {
      const lokiDs = datasources.find((d) => d.uid === selectedLokiUid);
      const tempoDs = datasources.find((d) => d.uid === selectedTempoUid);
      const filterText = entityFilter.trim();

      let lokiPromise = Promise.resolve(undefined as Awaited<ReturnType<typeof runLogsIntelligence>> | undefined);
      if (lokiDs) {
        lokiPromise = (async () => {
          const labels = await discoverLogLabelsForDatasource(lokiDs.uid, lokiDs.type, fromRange, toRange);
          const query = buildLogQueryForDatasource(lokiDs.type, {
            fallbackLabels: labels,
            focusPreset: 'errors',
            includeText: filterText || undefined,
            caseInsensitive: true,
          });
          return runLogsIntelligence(lokiDs.uid, lokiDs.name, query, redactionPolicy, fromRange, toRange, {
            maxLines: 1000,
            datasourceType: lokiDs.type,
            signal: controller.signal,
          });
        })().catch(() => undefined);
      }

      const tempoPromise = tempoDs
        ? runTracesIntelligence(tempoDs.uid, tempoDs.name, filterText, 500, fromRange, toRange, {
            datasourceType: tempoDs.type,
          }).catch(() => undefined)
        : Promise.resolve(undefined);

      const [logsResult, tracesResult, firingAlerts] = await Promise.all([
        lokiPromise,
        tempoPromise,
        fetchFiringGrafanaAlerts(),
      ]);

      setLogsResultState(logsResult ?? null);
      setTracesResultState(tracesResult ?? null);

      const panelIdNum = selectedPanelId !== 'all' && !Number.isNaN(Number(selectedPanelId)) ? Number(selectedPanelId) : undefined;
      const res = await executeStructuredRcaWorkflow({
        dashboardUid: selectedUid,
        panelId: panelIdNum,
        serviceName: filterText || undefined,
        entityFilter: filterText || undefined,
        from: fromRange || 'now-1h',
        to: toRange || 'now',
        logsResult,
        tracesResult,
        firingAlerts,
        signal: controller.signal,
      });

      setRcaResult(res);

      // Compute material-change telemetry fingerprint to avoid redundant LLM calls during auto-refresh
      const fingerprint = computeTelemetryFingerprint([
        selectedUid,
        panelIdNum,
        fromRange,
        toRange,
        res.evidenceRegistry?.length ?? 0,
        res.correlations?.length ?? 0,
        res.structuredDiagnosis.detectedIssues.map((d) => `${d.id}:${d.severity}`).join(','),
        logsResult?.errorLineCount ?? 0,
        tracesResult?.failedTracesCount ?? 0,
      ]);

      if (isAutoRefresh && fingerprint === lastFingerprintRef.current) {
        return;
      }
      lastFingerprintRef.current = fingerprint;

      const snapPreview = await collectDashboardSnapshot(selectedUid, {
        executeQueries: true,
        fromOverride: fromRange || 'now-1h',
        toOverride: toRange || 'now',
      });
      const scopedPanelsPreview = panelIdNum ? snapPreview.panels.filter((p) => p.id === panelIdNum) : snapPreview.panels;

      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
      startStream(
        {
          title: `RCA: ${res.target.dashboardTitle || selectedUid}${res.target.panelTitle ? ` -> ${res.target.panelTitle}` : ''}`,
          taskType: 'rca',
          evidencePayload: {
            target: res.target,
            entityFilter: filterText || 'None (full scope)',
            issueWindow: res.issueWindow,
            baselineWindow: res.baselineWindow,
            evidenceRegistry: res.evidenceRegistry?.slice(0, 30) ?? [],
            correlations: res.correlations?.slice(0, 15) ?? [],
            dependencyPropagationPath: res.failurePropagationPath ?? [],
            panelTelemetry: scopedPanelsPreview.map((p) => ({
              id: p.id,
              title: p.title,
              unit: p.unit,
              thresholds: p.thresholdsSummary,
              executionStatus: p.executionStatus,
              topSeriesWithLabels: p.dataSummary.numericStats.slice(0, 10),
              sampleRows: p.dataSummary.sampleRows.slice(0, 4),
            })),
            baselineComparisons: res.baselineComparisons,
            logsSummary: logsResult
              ? {
                  totalLinesAnalyzed: logsResult.totalLinesAnalyzed,
                  errorLineCount: logsResult.errorLineCount,
                  baselineErrorCount: logsResult.baselineErrorCount,
                  sampledDisclosure: logsResult.sampledDisclosure,
                  topLabels: logsResult.topLabels,
                  topClusters: logsResult.clusters.slice(0, 10),
                }
              : 'Unavailable',
            tracesSummary: tracesResult
              ? {
                  tracesAnalyzed: tracesResult.tracesAnalyzed,
                  failedTracesCount: tracesResult.failedTracesCount,
                  p95DurationMs: tracesResult.p95DurationMs,
                  criticalPathDurationMs: tracesResult.criticalPathDurationMs,
                  originService: tracesResult.originService,
                  serviceStats: tracesResult.serviceStats,
                  spanIssues: tracesResult.spanIssues.slice(0, 10),
                }
              : 'Unavailable',
          },
          deterministicFindings: res.structuredDiagnosis,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
          redactionPolicy,
        },
        res.structuredDiagnosis,
        llmReady
      );
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'RCA workflow failed.');
      }
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [
    datasources,
    entityFilter,
    fromRange,
    redactionPolicy,
    selectedLokiUid,
    selectedPanelId,
    selectedTempoUid,
    selectedUid,
    settings,
    startStream,
    status.llm,
    toRange,
  ]);

  useEffect(() => {
    if (!refreshSec || !rcaResult) {
      return;
    }
    const timer = window.setInterval(() => {
      void runRca(true);
    }, refreshSec * 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [refreshSec, rcaResult, runRca]);

  const handleSave = async () => {
    if (!rcaResult || !streamState.structured) {
      return;
    }
    const report: InvestigationReport = {
      id: rcaResult.investigationId,
      title: `RCA: ${rcaResult.target.dashboardTitle || rcaResult.target.dashboardUid}`,
      createdAt: rcaResult.startedAt,
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'rca',
      dashboardUid: rcaResult.target.dashboardUid,
      dashboardTitle: rcaResult.target.dashboardTitle,
      panelId: rcaResult.target.panelId,
      panelTitle: rcaResult.target.panelTitle,
      timeRange: rcaResult.issueWindow,
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      findings: [],
      anomalies: [],
      evidenceRegistry: rcaResult.evidenceRegistry,
      correlations: rcaResult.correlations,
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaveMessage(ok ? `Saved RCA investigation "${report.id}".` : 'Failed to save RCA investigation.');
  };

  const lokiSources = datasources.filter((d) => /loki|elastic|opensearch/i.test(d.type));
  const tempoSources = datasources.filter((d) => /tempo|jaeger/i.test(d.type));

  return (
    <PluginPage
      subTitle="10-step deep-dive investigation comparing affected series, labels, baseline deltas, logs, and distributed traces"
    >
      <div className={s.pageContainer} data-testid="rca-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Target Dashboard">
              <Combobox
                width={30}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => {
                  const val = opt?.value || '';
                  setSelectedUid(val);
                  setSelectedPanelId('all');
                  if (!val) {
                    setPanels([]);
                  }
                }}
              />
            </InlineField>
            <InlineField label="Target Panel">
              <Combobox
                width={26}
                options={[
                  { label: 'All Dashboard Panels', value: 'all' },
                  ...panels.map((p) => ({ label: `#${p.id} ${p.title}`, value: String(p.id) })),
                ]}
                value={selectedPanelId}
                onChange={(opt) => setSelectedPanelId(opt?.value || 'all')}
              />
            </InlineField>
            <InlineField label="Service / Drive / Entity Filter">
              <Input
                width={24}
                value={entityFilter}
                placeholder="e.g. Z:, credit-cards, checkout-api"
                onChange={(e) => setEntityFilter(e.currentTarget.value)}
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
            {lokiSources.length > 0 && (
              <InlineField label="Logs Correlator">
                <Combobox
                  width={24}
                  options={[
                    { label: 'None', value: '' },
                    ...lokiSources.map((d) => ({ label: d.name, value: d.uid })),
                  ]}
                  value={selectedLokiUid}
                  onChange={(opt) => setSelectedLokiUid(opt?.value || '')}
                />
              </InlineField>
            )}
            {tempoSources.length > 0 && (
              <InlineField label="Traces Correlator">
                <Combobox
                  width={24}
                  options={[
                    { label: 'None', value: '' },
                    ...tempoSources.map((d) => ({ label: d.name, value: d.uid })),
                  ]}
                  value={selectedTempoUid}
                  onChange={(opt) => setSelectedTempoUid(opt?.value || '')}
                />
              </InlineField>
            )}
            <InlineField label="Live Auto-Refresh">
              <Combobox
                width={14}
                options={[
                  { label: 'Off', value: '0' },
                  { label: '15s', value: '15' },
                  { label: '30s', value: '30' },
                  { label: '60s', value: '60' },
                ]}
                value={String(refreshSec)}
                onChange={(opt) => setRefreshSec(Number(opt?.value || 0))}
              />
            </InlineField>
            <Button icon="search" onClick={() => void runRca(false)} disabled={!selectedUid || running}>
              {running ? 'Running 10-Step Deep-Dive RCA...' : 'Start RCA Investigation'}
            </Button>
            {(running || streamState.status === 'streaming') && (
              <Button
                variant="destructive"
                icon="times"
                onClick={() => {
                  abortRef.current?.abort();
                  cancel();
                  runningRef.current = false;
                  setRunning(false);
                }}
              >
                Cancel
              </Button>
            )}
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="RCA Workflow Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Collecting labeled series, baseline comparison windows, logs, and trace spans...</span>
          </Stack>
        )}

        {rcaResult && (
          <>
            {rcaResult.collectionMetadata && (
              <div className={s.card} style={{ padding: '10px 14px' }}>
                <Stack direction="row" gap={1.5} alignItems="center" justifyContent="space-between" wrap>
                  <Stack direction="row" gap={1} alignItems="center" wrap>
                    <Badge text={`Status: ${rcaResult.rootCauseStatus ?? 'analyzed'}`} color="purple" />
                    <Badge
                      text={`Freshness: ${rcaResult.collectionMetadata.freshnessStatus}`}
                      color={rcaResult.collectionMetadata.freshnessStatus === 'fresh' ? 'green' : 'orange'}
                    />
                    <Badge text={`Duration: ${rcaResult.collectionMetadata.queryDurationMs}ms`} color="blue" />
                    <Badge text={`Evidence: ${rcaResult.evidenceRegistry?.length ?? 0}`} color="blue" />
                    <Badge text={`Correlations: ${rcaResult.correlations?.length ?? 0}`} color="green" />
                  </Stack>
                  <span className={s.muted}>
                    Collected: {new Date(rcaResult.collectionMetadata.collectedAt).toLocaleTimeString()}
                    {rcaResult.collectionMetadata.missingSignals.length > 0
                      ? ` · Missing: ${rcaResult.collectionMetadata.missingSignals.join(', ')}`
                      : ''}
                  </span>
                </Stack>
              </div>
            )}

            <div className={s.card} style={{ padding: '10px 12px' }} role="tablist" aria-label="RCA investigation sections">
              <Stack direction="row" gap={1} wrap>
                {INVESTIGATION_TABS.map((tab) => (
                  <Button
                    key={tab.id}
                    size="sm"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    variant={activeTab === tab.id ? 'primary' : 'secondary'}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    {tab.label}
                  </Button>
                ))}
              </Stack>
            </div>

            {activeTab === 'executive_summary' && (
              <DiagnosticResultView
                streamProgress={streamState}
                onSaveReport={() => void handleSave()}
                reportSavedMessage={saveMessage}
                llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
                redactionPolicy={redactionPolicy}
                modelTier={settings?.preferredModel ?? 'base'}
              />
            )}

            {activeTab === 'root_cause' && (
              <div className={s.grid2}>
                <div className={s.card}>
                  <h4 style={{ marginTop: 0 }}>10-Step RCA Execution Trace</h4>
                  <Stack direction="column" gap={1}>
                    {rcaResult.steps.map((st) => (
                      <div key={st.stepNumber}>
                        <Badge
                          text={`Step ${st.stepNumber}: ${st.status}`}
                          color={st.status === 'completed' ? 'green' : 'orange'}
                        />{' '}
                        <strong>{st.title}</strong>
                        <div className={s.muted}>{st.summary}</div>
                      </div>
                    ))}
                  </Stack>
                </div>

                <div className={s.card}>
                  <h4 style={{ marginTop: 0 }}>Root Cause Classification & Coverage</h4>
                  <p>
                    <strong>Origin Candidate:</strong> {rcaResult.failureOrigin || 'Undetermined'}
                  </p>
                  <p>
                    <strong>Propagation Path:</strong>{' '}
                    {rcaResult.failurePropagationPath?.length ? rcaResult.failurePropagationPath.join(' → ') : 'Single component or insufficient trace depth'}
                  </p>
                  <p>
                    <strong>Baseline Selection:</strong> {rcaResult.baselineSelectionNote}
                  </p>
                  <p>
                    <strong>Data Source Coverage:</strong> {rcaResult.dataSourceCoverage?.join(' · ') || 'Metrics only'}
                  </p>
                </div>
              </div>
            )}

            {activeTab === 'metrics' && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Baseline vs. Affected Period Comparison</h4>
                <div className={s.muted} style={{ marginBottom: 8 }}>
                  Baseline: {rcaResult.baselineWindow.from} → {rcaResult.baselineWindow.to}
                </div>
                {rcaResult.baselineComparisons.length === 0 ? (
                  <p className={s.muted}>No numeric series available for baseline comparison.</p>
                ) : (
                  <ul className={s.listReset}>
                    {rcaResult.baselineComparisons.map((bc, idx) => (
                      <li key={idx}>
                        <strong>{bc.metricOrPanel}:</strong> baseline={bc.baselineMean ?? 'N/A'}, affected={bc.affectedMean}{' '}
                        {bc.changePercent !== null ? `(${bc.changePercent > 0 ? '+' : ''}${bc.changePercent}%)` : ''} — {bc.note}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {activeTab === 'logs' && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Correlated Log Signatures</h4>
                {!logsResultState ? (
                  <p className={s.muted}>No log data source was queried in this investigation.</p>
                ) : (
                  <>
                    <div className={s.muted} style={{ marginBottom: 8 }}>
                      Lines analyzed: {logsResultState.totalLinesAnalyzed} · Errors: {logsResultState.errorLineCount}
                      {logsResultState.baselineErrorCount !== undefined
                        ? ` (baseline errors: ${logsResultState.baselineErrorCount})`
                        : ''}
                      {logsResultState.sampledDisclosure ? ` · ${logsResultState.sampledDisclosure}` : ''}
                    </div>
                    <ul className={s.listReset}>
                      {logsResultState.clusters.slice(0, 15).map((cl) => (
                        <li key={cl.fingerprint}>
                          <Badge text={cl.category} color="orange" /> <strong>{cl.count}x</strong>
                          {cl.isNewSignature ? <Badge text="NEW" color="red" /> : null} {cl.pattern}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {activeTab === 'traces' && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Correlated Trace Spans & Critical Path</h4>
                {!tracesResultState ? (
                  <p className={s.muted}>No trace data source was queried in this investigation.</p>
                ) : (
                  <>
                    <div className={s.muted} style={{ marginBottom: 8 }}>
                      Traces: {tracesResultState.tracesAnalyzed} · Failed: {tracesResultState.failedTracesCount} · Critical Path p95:{' '}
                      {tracesResultState.criticalPathDurationMs ?? tracesResultState.p95DurationMs ?? 'N/A'}ms · Origin:{' '}
                      {tracesResultState.originService ?? 'N/A'}
                    </div>
                    <ul className={s.listReset}>
                      {tracesResultState.spanIssues.slice(0, 15).map((sp, i) => (
                        <li key={`${sp.traceId}-${sp.spanId}-${i}`}>
                          <Badge text={sp.category} color={sp.statusCode === 'ERROR' ? 'red' : 'orange'} />{' '}
                          <strong>
                            {sp.serviceName}::{sp.operationName}
                          </strong>{' '}
                          ({sp.durationMs}ms) — trace <code>{sp.traceId}</code>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {activeTab === 'correlation' && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Multi-Signal Correlations ({rcaResult.correlations?.length ?? 0})</h4>
                {(rcaResult.correlations ?? []).length === 0 ? (
                  <p className={s.muted}>No cross-signal correlations detected.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {(rcaResult.correlations ?? []).map((cor) => (
                      <div key={cor.id} style={{ border: '1px solid rgba(128,128,128,0.25)', padding: 10, borderRadius: 4 }}>
                        <Stack direction="row" gap={1} alignItems="center" wrap>
                          <Badge text={cor.evidenceId} color="green" />
                          <Badge text={cor.strength.toUpperCase()} color={cor.strength === 'strong' ? 'blue' : cor.strength === 'moderate' ? 'orange' : 'purple'} />
                          <strong>
                            {cor.sourceEvidenceId} ↔ {cor.targetEvidenceId}
                          </strong>
                          <span className={s.muted}>({cor.matchedDimensions.join(', ')})</span>
                        </Stack>
                        <div style={{ marginTop: 4 }}>{cor.reason}</div>
                        <div className={s.muted}>{cor.causalDisclaimer}</div>
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            )}

            {activeTab === 'timeline' && <IncidentTimelineView events={rcaResult.timeline ?? []} />}

            {activeTab === 'dependencies' && (
              <ServiceDependencyGraphView
                graph={
                  rcaResult.dependencyGraph ?? {
                    nodes: [],
                    edges: [],
                    propagationPath: [],
                    inferredCount: 0,
                    observedCount: 0,
                  }
                }
                evidenceRecords={rcaResult.evidenceRegistry}
              />
            )}

            {activeTab === 'evidence' && <EvidenceDrawerView records={rcaResult.evidenceRegistry ?? []} />}

            {activeTab === 'remediation' && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Read-Only Remediations & Rollback Considerations</h4>
                <Stack direction="column" gap={1.5}>
                  {rcaResult.structuredDiagnosis.recommendedFixes.map((fix) => (
                    <div key={fix.id} style={{ border: '1px solid rgba(128,128,128,0.25)', padding: 10, borderRadius: 4 }}>
                      <Badge text={fix.category} color={fix.category === 'potentially_destructive' ? 'red' : 'blue'} />{' '}
                      <strong>{fix.title}</strong> ({fix.affectedComponent})
                      <div className={s.muted}>{fix.rationale}</div>
                      <ul className={s.listReset} style={{ marginTop: 4 }}>
                        {fix.steps.map((st, idx) => (
                          <li key={idx}>{st}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  {rcaResult.rollbackConsiderations && (
                    <div className={s.codeBox}>
                      <strong>Rollback Considerations:</strong>
                      <ul className={s.listReset} style={{ marginTop: 4 }}>
                        {rcaResult.rollbackConsiderations.map((rc, idx) => (
                          <li key={idx}>{rc}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Stack>
              </div>
            )}
          </>
        )}
      </div>
    </PluginPage>
  );
};
