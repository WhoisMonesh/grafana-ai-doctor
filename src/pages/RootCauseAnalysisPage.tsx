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
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { executeStructuredRcaWorkflow } from '../features/root-cause-analysis/rcaEngine';
import { buildLogqlFromFilters, discoverLokiLabels, runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { fetchFiringGrafanaAlerts, listDashboards, listDatasourcesWithHealth, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DashboardSummaryItem,
  DatasourceHealthItem,
  InvestigationReport,
  PanelSnapshot,
  RcaInvestigationResult,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface RootCauseAnalysisPageProps {
  settings?: Partial<AppPluginSettings>;
}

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
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rcaResult, setRcaResult] = useState<RcaInvestigationResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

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
      const loki = dsList.find((d) => d.type.toLowerCase().includes('loki'));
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

  const runRca = async () => {
    if (!selectedUid) {
      return;
    }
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
          const labels = await discoverLokiLabels(lokiDs.uid, fromRange, toRange);
          const query = buildLogqlFromFilters({
            fallbackLabels: labels,
            focusPreset: 'errors',
            includeText: filterText || undefined,
            caseInsensitive: true,
          });
          return runLogsIntelligence(lokiDs.uid, lokiDs.name, query, redactionPolicy, fromRange, toRange, {
            maxLines: 1000,
            datasourceType: lokiDs.type,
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
      });

      setRcaResult(res);

      // Re-collect lightweight panel/series summary to ensure exact series labels & values reach LLM prompt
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
                  topLabels: logsResult.topLabels,
                  topClusters: logsResult.clusters.slice(0, 10),
                }
              : 'Unavailable',
            tracesSummary: tracesResult
              ? {
                  tracesAnalyzed: tracesResult.tracesAnalyzed,
                  failedTracesCount: tracesResult.failedTracesCount,
                  p95DurationMs: tracesResult.p95DurationMs,
                  serviceStats: tracesResult.serviceStats,
                  spanIssues: tracesResult.spanIssues.slice(0, 10),
                }
              : 'Unavailable',
          },
          deterministicFindings: res.structuredDiagnosis,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 60000,
          maxContextTokens: settings?.maxContextTokens ?? 10000,
          redactionPolicy,
        },
        res.structuredDiagnosis,
        llmReady
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'RCA workflow failed.');
    } finally {
      setRunning(false);
    }
  };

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
    <PluginPage>
      <div className={s.pageContainer} data-testid="rca-page">
        <div>
          <h2 style={{ margin: 0 }}>Root Cause Analysis Engine</h2>
          <span className={s.muted}>
            10-step deep-dive investigation comparing affected series, labels, baseline deltas, logs, and distributed traces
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
            <Button icon="search" onClick={() => void runRca()} disabled={!selectedUid || running}>
              {running ? 'Running 10-Step Deep-Dive RCA...' : 'Start RCA Investigation'}
            </Button>
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel Stream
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
            </div>

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSave()}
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
