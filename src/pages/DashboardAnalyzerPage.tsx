import React, { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  ComboboxOption,
  InlineField,
  InlineFieldRow,
  LinkButton,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../features/anomaly-detection/anomalyEngine';
import { analyzeDashboardSnapshot } from '../features/dashboard-analysis/healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../services/analysis/deterministicFallback';
import { EnrichedSnapshotSignals, enrichSnapshotWithCorrelatedSignals } from '../services/correlation/dashboardSignalEnricher';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { listDashboards, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import { AppPluginSettings, DashboardDiagnosticResult, DashboardSummaryItem, DetectedAnomaly, InvestigationReport } from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { HealthScoreCard } from '../components/HealthScoreCard';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SeverityBadge } from '../components/SeverityBadge';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface DashboardAnalyzerPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const DashboardAnalyzerPage: React.FC<DashboardAnalyzerPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [selectedUid, setSelectedUid] = useState<string>('');
  const [fromRange, setFromRange] = useState<string>('now-1h');
  const [toRange, setToRange] = useState<string>('now');
  const [collecting, setCollecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [diagnosticResult, setDiagnosticResult] = useState<DashboardDiagnosticResult | null>(null);
  const [detectedAnomalies, setDetectedAnomalies] = useState<DetectedAnomaly[]>([]);
  const [correlatedSignals, setCorrelatedSignals] = useState<EnrichedSnapshotSignals | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    void listDashboards('', 80)
      .then((list) => {
        setDashboards(list);
        const queryParams = new URLSearchParams(location.search);
        const paramUid = queryParams.get('dashboardUid');
        if (paramUid) {
          setSelectedUid(paramUid);
        } else if (list.length > 0 && !selectedUid) {
          setSelectedUid(list[0].uid);
        }
        const paramFrom = queryParams.get('from');
        if (paramFrom) {
          setFromRange(paramFrom);
        }
        const paramTo = queryParams.get('to');
        if (paramTo) {
          setToRange(paramTo);
        }
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to list Grafana dashboards.');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  const runAnalysis = useCallback(async () => {
    if (!selectedUid) {
      return;
    }
    setCollecting(true);
    setError(null);
    setSaveMessage(null);
    try {
      const snapshot = await collectDashboardSnapshot(selectedUid, {
        executeQueries: true,
        fromOverride: fromRange || 'now-1h',
        toOverride: toRange || 'now',
      });
      const result = analyzeDashboardSnapshot(snapshot);
      const anomalyCfg = getAnomalyConfig(settings?.anomalySensitivity ?? 'medium', 60);
      const anomaliesFound = snapshot.panels
        .filter((p) => p.type !== 'logs' && p.type !== 'traces')
        .flatMap((p) => detectAnomaliesInFrames(p.frames, anomalyCfg, p.title, p.unit));

      const signals = await enrichSnapshotWithCorrelatedSignals(snapshot, redactionPolicy, {
        anomalies: anomaliesFound,
      });

      setDiagnosticResult(result);
      setDetectedAnomalies(anomaliesFound);
      setCorrelatedSignals(signals);

      const fallback = buildDeterministicDiagnosticOutput(result, undefined, {
        anomalies: anomaliesFound,
        logsResult: signals.logsResult,
        tracesResult: signals.tracesResult,
        entityFilter: signals.extractedEntities[0],
      });
      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);

      startStream(
        {
          title: snapshot.title,
          taskType: 'dashboard',
          evidencePayload: {
            uid: snapshot.uid,
            title: snapshot.title,
            tags: snapshot.tags,
            timeRange: snapshot.timeRange,
            variables: snapshot.variables,
            annotationsCount: snapshot.annotations.length,
            extractedEntities: signals.extractedEntities,
            dataSourcesQueried: signals.dataSourcesQueried,
            panels: snapshot.panels.map((p) => ({
              id: p.id,
              title: p.title,
              type: p.type,
              datasource: p.datasourceRef,
              targets: p.targets.map((t) => ({ refId: t.refId, expr: t.rawExpr, hidden: t.hidden })),
              executionStatus: p.executionStatus,
              queryErrors: p.queryErrors,
              partialQueryWarnings: p.partialQueryWarnings,
              dataSummary: {
                frameCount: p.dataSummary.frameCount,
                totalRows: p.dataSummary.totalRows,
                nullValueCount: p.dataSummary.nullValueCount,
                nanValueCount: p.dataSummary.nanValueCount,
                numericStats: p.dataSummary.numericStats.slice(0, 8).map((ns) => ({
                  fieldName: ns.fieldName,
                  latest: ns.latest,
                  max: ns.max,
                  mean: ns.mean,
                  p95: ns.p95,
                  count: ns.count,
                })),
              },
              unit: p.unit,
              thresholdsSummary: p.thresholdsSummary,
            })),
            correlatedLogs: signals.logsResult
              ? {
                  datasource: signals.logsResult.datasourceName,
                  queryUsed: signals.logsResult.queryUsed,
                  totalLines: signals.logsResult.totalLinesAnalyzed,
                  errorLines: signals.logsResult.errorLineCount,
                  topClusters: signals.logsResult.clusters.slice(0, 8).map((c) => ({
                    severity: c.severity,
                    category: c.category,
                    count: c.count,
                    service: c.service,
                    podOrInstance: c.podOrInstance,
                    pattern: c.pattern,
                    sampleLine: c.redactedExampleLine,
                    traceIds: c.relatedTraceIds,
                    firstSeen: c.firstSeen,
                    lastSeen: c.lastSeen,
                  })),
                }
              : null,
            correlatedTraces: signals.tracesResult
              ? {
                  datasource: signals.tracesResult.datasourceName,
                  tracesAnalyzed: signals.tracesResult.tracesAnalyzed,
                  failedTraces: signals.tracesResult.failedTracesCount,
                  originService: signals.tracesResult.originService,
                  correlatedSignals: signals.tracesResult.correlatedSignals.slice(0, 6),
                  topSpanIssues: signals.tracesResult.spanIssues.slice(0, 8),
                }
              : null,
            crossSignalCorrelations: signals.correlationLinks.slice(0, 12).map((c) => ({
              id: c.id,
              strength: c.strength,
              relationshipType: c.relationshipType,
              reason: c.reason,
            })),
          },
          deterministicFindings: {
            healthScore: result.healthScore,
            findings: result.findings,
            coverageGaps: result.coverageGaps,
            redundantPanelGroups: result.redundantPanelGroups,
            crossSignalEvidenceCount: signals.evidenceRecords.length,
          },
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
          redactionPolicy,
          mcpSummary: status.mcp?.connected ? `Grafana MCP active (${status.mcp.toolCount} tools)` : undefined,
        },
        fallback,
        llmReady
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dashboard analysis failed.');
    } finally {
      setCollecting(false);
    }
  }, [fromRange, redactionPolicy, selectedUid, settings, startStream, status.llm, status.mcp, toRange]);

  const handleSaveReport = async () => {
    if (!diagnosticResult || !streamState.structured) {
      return;
    }
    setSaving(true);
    const id = `dash-${diagnosticResult.snapshot.uid}-${Date.now().toString(36)}`;
    const report: InvestigationReport = {
      id,
      title: `Dashboard Analysis: ${diagnosticResult.snapshot.title}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'dashboard',
      dashboardUid: diagnosticResult.snapshot.uid,
      dashboardTitle: diagnosticResult.snapshot.title,
      timeRange: diagnosticResult.snapshot.timeRange,
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      healthScore: diagnosticResult.healthScore,
      findings: diagnosticResult.findings,
      anomalies: detectedAnomalies,
      evidenceRegistry: correlatedSignals?.evidenceRecords ?? [],
      correlations: correlatedSignals?.correlationLinks ?? [],
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaving(false);
    setSaveMessage(ok ? `Saved investigation report "${id}".` : 'Failed to save investigation report.');
  };

  const dashboardOptions: Array<ComboboxOption<string>> = dashboards.map((d) => ({
    label: d.folderTitle ? `${d.folderTitle} / ${d.title}` : d.title,
    value: d.uid,
  }));

  return (
    <PluginPage
      subTitle="Inspect dashboard configuration, variables, queries, labeled series frames, correlated logs/traces, and compute an explainable 0–100 health score"
    >
      <div className={s.pageContainer} data-testid="dashboard-analyzer-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Dashboard" grow>
              <Combobox
                width={38}
                options={dashboardOptions}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
                placeholder="Select a Grafana dashboard..."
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
            <Button
              icon="play"
              onClick={() => void runAnalysis()}
              disabled={!selectedUid || collecting}
              data-testid="run-dashboard-analysis-btn"
            >
              {collecting ? 'Collecting Telemetry...' : 'AI Analyze Dashboard'}
            </Button>
            {selectedUid && (
              <>
                <LinkButton
                  variant="secondary"
                  icon="search"
                  href={`${PLUGIN_BASE_URL}/${ROUTES.RCA}?dashboardUid=${encodeURIComponent(selectedUid)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                >
                  Deep-Dive RCA
                </LinkButton>
                <LinkButton
                  variant="secondary"
                  icon="exclamation-triangle"
                  href={`${PLUGIN_BASE_URL}/${ROUTES.Anomalies}?dashboardUid=${encodeURIComponent(selectedUid)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                >
                  Scan Anomalies
                </LinkButton>
              </>
            )}
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel Stream
              </Button>
            )}
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Dashboard Collection Error" severity="error">
            {error}
          </Alert>
        )}

        {collecting && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Collecting dashboard JSON, template variables, annotations, and executing panel queries...</span>
          </Stack>
        )}

        {diagnosticResult && (
          <>
            <div className={s.grid2}>
              <HealthScoreCard health={diagnosticResult.healthScore} />

              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Dashboard Context Summary</h4>
                <ul className={s.listReset}>
                  <li>
                    <strong>Title:</strong> {diagnosticResult.snapshot.title} (<code>{diagnosticResult.snapshot.uid}</code>)
                  </li>
                  <li>
                    <strong>Tags:</strong> {diagnosticResult.snapshot.tags.join(', ') || 'None'}
                  </li>
                  <li>
                    <strong>Time Window:</strong> {diagnosticResult.snapshot.timeRange.from} → {diagnosticResult.snapshot.timeRange.to}
                  </li>
                  <li>
                    <strong>Variables:</strong> {diagnosticResult.snapshot.variables.length} total (
                    {diagnosticResult.snapshot.variables.filter((v) => v.isBroken).length} broken)
                  </li>
                  <li>
                    <strong>Annotations in window:</strong> {diagnosticResult.snapshot.annotations.length}
                  </li>
                  <li>
                    <strong>Panels inspected:</strong> {diagnosticResult.snapshot.panels.length}
                  </li>
                  <li>
                    <strong>Correlated Logs / Traces:</strong>{' '}
                    {correlatedSignals?.logsResult
                      ? `${correlatedSignals.logsResult.totalLinesAnalyzed} log lines (${correlatedSignals.logsResult.errorLineCount} errors)`
                      : 'No logs matched'}
                    {correlatedSignals?.tracesResult
                      ? ` · ${correlatedSignals.tracesResult.tracesAnalyzed} traces (${correlatedSignals.tracesResult.failedTracesCount} failed)`
                      : ''}
                  </li>
                </ul>
              </div>
            </div>

            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Per-Panel Inspection</h4>
              <Stack direction="column" gap={1}>
                {diagnosticResult.snapshot.panels.map((p) => {
                  const pFindings = diagnosticResult.findings.filter((f) => f.panelId === p.id);
                  const worstSeverity = pFindings[0]?.severity || (p.executionStatus === 'error' ? 'critical' : 'info');
                  const topStat = p.dataSummary.numericStats[0];
                  return (
                    <div
                      key={p.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        borderBottom: '1px solid rgba(128,128,128,0.2)',
                        paddingBottom: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <strong>
                          #{p.id} {p.title}
                        </strong>{' '}
                        <span className={s.muted}>
                          ({p.type} • {p.datasourceRef?.type || 'unknown ds'} • {p.dataSummary.totalRows} rows)
                        </span>
                        <div className={s.muted}>
                          {p.queryErrors[0] || pFindings[0]?.title || 'No deterministic errors detected'}
                          {topStat ? ` • Top series: ${topStat.fieldName} (latest=${topStat.latest}, max=${topStat.max})` : ''}
                        </div>
                      </div>
                      <Stack direction="row" gap={1} alignItems="center">
                        <SeverityBadge severity={worstSeverity} />
                        <LinkButton
                          size="sm"
                          variant="secondary"
                          href={`${PLUGIN_BASE_URL}/${ROUTES.Panels}?dashboardUid=${encodeURIComponent(diagnosticResult.snapshot.uid)}&panelId=${p.id}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                        >
                          Troubleshoot Panel
                        </LinkButton>
                      </Stack>
                    </div>
                  );
                })}
              </Stack>
            </div>

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSaveReport()}
              savingReport={saving}
              reportSavedMessage={saveMessage}
              llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
              redactionPolicy={redactionPolicy}
              modelTier={settings?.preferredModel ?? 'base'}
              reportMeta={{
                title: `Dashboard Analysis: ${diagnosticResult.snapshot.title}`,
                dashboardTitle: diagnosticResult.snapshot.title,
                dashboardUid: diagnosticResult.snapshot.uid,
                timeRange: diagnosticResult.snapshot.timeRange,
                healthScore: diagnosticResult.healthScore,
                mcpUsed: Boolean(status.mcp?.connected),
              }}
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
