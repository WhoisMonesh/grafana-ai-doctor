import React, { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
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
import { analyzeDashboardSnapshot, inspectPanel } from '../features/dashboard-analysis/healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../services/analysis/deterministicFallback';
import { EnrichedSnapshotSignals, enrichSnapshotWithCorrelatedSignals } from '../services/correlation/dashboardSignalEnricher';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { getActivePanelExtensionContext } from '../services/dashboard/extensionBridge';
import { summarizeDataFrames } from '../services/datasource/datasourceService';
import { listDashboards, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DashboardSnapshot,
  DashboardSummaryItem,
  InvestigationReport,
  PanelDiagnosticFinding,
  PanelSnapshot,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SeverityBadge } from '../components/SeverityBadge';
import { CapacityBar } from '../components/TelemetryVisuals';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface PanelAnalyzerPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const PanelAnalyzerPage: React.FC<PanelAnalyzerPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [selectedPanelId, setSelectedPanelId] = useState<number | null>(null);
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [activePanel, setActivePanel] = useState<PanelSnapshot | null>(null);
  const [panelFindings, setPanelFindings] = useState<PanelDiagnosticFinding[]>([]);
  const [correlatedSignals, setCorrelatedSignals] = useState<EnrichedSnapshotSignals | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paramUid = params.get('dashboardUid');
    const paramPanelId = params.get('panelId') ? Number(params.get('panelId')) : null;
    const paramFrom = params.get('from');
    const paramTo = params.get('to');

    void listDashboards('', 80)
      .then((list) => {
        setDashboards(list);
        if (paramFrom) {
          setFromRange(paramFrom);
        }
        if (paramTo) {
          setToRange(paramTo);
        }
        if (paramUid) {
          setSelectedUid(paramUid);
          if (paramPanelId !== null && !Number.isNaN(paramPanelId)) {
            setSelectedPanelId(paramPanelId);
          }
        } else if (list.length > 0 && !selectedUid) {
          setSelectedUid(list[0].uid);
        }
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to load dashboards.');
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
        if (!active) {
          return;
        }
        setSnapshot(snap);
        setError(null);
        const params = new URLSearchParams(location.search);
        if (!params.get('from') && snap.timeRange?.from) {
          setFromRange(snap.timeRange.from);
        }
        if (!params.get('to') && snap.timeRange?.to) {
          setToRange(snap.timeRange.to);
        }
        if (snap.panels.length > 0) {
          setSelectedPanelId((prev) =>
            prev !== null && snap.panels.some((p) => p.id === prev) ? prev : snap.panels[0].id
          );
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to inspect dashboard panels.');
        }
      });
    return () => {
      active = false;
    };
  }, [location.search, selectedUid]);

  const runPanelTroubleshooting = useCallback(async () => {
    if (!selectedUid || selectedPanelId === null) {
      return;
    }
    setLoading(true);
    setError(null);
    setSaveMessage(null);
    try {
      const fullSnap = await collectDashboardSnapshot(selectedUid, {
        executeQueries: true,
        fromOverride: fromRange || 'now-1h',
        toOverride: toRange || 'now',
      });

      const extCtx = getActivePanelExtensionContext(selectedUid, selectedPanelId);
      const foundPanel = fullSnap.panels.find((p) => p.id === selectedPanelId);
      if (!foundPanel) {
        throw new Error(`Panel #${selectedPanelId} not found on dashboard.`);
      }

      // If arriving from an active panel that has already rendered live DataFrames cleanly, prefer live frames when background re-query failed or was empty
      if (extCtx?.data?.series && extCtx.data.series.length > 0) {
        const hasLiveErrors = Boolean(extCtx.data.errors && extCtx.data.errors.length > 0);
        if (!hasLiveErrors && (foundPanel.executionStatus === 'error' || foundPanel.frames.length === 0)) {
          foundPanel.frames = extCtx.data.series;
          foundPanel.dataSummary = summarizeDataFrames(extCtx.data.series);
          foundPanel.executionStatus = foundPanel.dataSummary.totalRows > 0 ? 'ok' : 'empty';
          if (foundPanel.queryErrors.length > 0) {
            foundPanel.partialQueryWarnings = [...foundPanel.queryErrors];
            foundPanel.queryErrors = [];
          }
        }
      }

      const findings = inspectPanel(foundPanel);
      const signals = await enrichSnapshotWithCorrelatedSignals(fullSnap, redactionPolicy, {
        panelId: foundPanel.id,
      });
      setSnapshot(fullSnap);
      setActivePanel(foundPanel);
      setPanelFindings(findings);
      setCorrelatedSignals(signals);

      const singlePanelDiag = analyzeDashboardSnapshot({ ...fullSnap, panels: [foundPanel] }, { includeCoverageGaps: false });
      const fallback = buildDeterministicDiagnosticOutput(
        singlePanelDiag,
        `Panel troubleshooting report for "${foundPanel.title}".`,
        {
          logsResult: signals.logsResult,
          tracesResult: signals.tracesResult,
          entityFilter: signals.extractedEntities[0],
        }
      );
      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);

      startStream(
        {
          title: `${fullSnap.title} -> ${foundPanel.title}`,
          taskType: 'panel',
          evidencePayload: {
            dashboard: { uid: fullSnap.uid, title: fullSnap.title, variables: fullSnap.variables },
            extractedEntities: signals.extractedEntities,
            dataSourcesQueried: signals.dataSourcesQueried,
            panel: {
              id: foundPanel.id,
              title: foundPanel.title,
              description: foundPanel.description,
              type: foundPanel.type,
              datasource: foundPanel.datasourceRef,
              targets: foundPanel.targets.map((t) => ({ refId: t.refId, rawExpr: t.rawExpr, hidden: t.hidden })),
              transformationsCount: foundPanel.transformationsCount,
              unit: foundPanel.unit,
              thresholdsSummary: foundPanel.thresholdsSummary,
              timeRange: foundPanel.timeRange,
              executionStatus: foundPanel.executionStatus,
              queryErrors: foundPanel.queryErrors,
              partialQueryWarnings: foundPanel.partialQueryWarnings,
              dataSummary: {
                frameCount: foundPanel.dataSummary.frameCount,
                totalRows: foundPanel.dataSummary.totalRows,
                nullValueCount: foundPanel.dataSummary.nullValueCount,
                nanValueCount: foundPanel.dataSummary.nanValueCount,
                numericStats: foundPanel.dataSummary.numericStats.slice(0, 12).map((ns) => ({
                  fieldName: ns.fieldName,
                  latest: ns.latest,
                  max: ns.max,
                  mean: ns.mean,
                  p95: ns.p95,
                  count: ns.count,
                })),
              },
            },
            correlatedLogs: signals.logsResult
              ? {
                  datasource: signals.logsResult.datasourceName,
                  queryUsed: signals.logsResult.queryUsed,
                  totalLines: signals.logsResult.totalLinesAnalyzed,
                  errorLines: signals.logsResult.errorLineCount,
                  topClusters: signals.logsResult.clusters.slice(0, 6).map((c) => ({
                    severity: c.severity,
                    category: c.category,
                    count: c.count,
                    service: c.service,
                    podOrInstance: c.podOrInstance,
                    pattern: c.pattern,
                    sampleLine: c.redactedExampleLine,
                    traceIds: c.relatedTraceIds,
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
                  topSpanIssues: signals.tracesResult.spanIssues.slice(0, 6),
                }
              : null,
            relatedPanels: fullSnap.panels
              .filter((p) => p.id !== foundPanel.id)
              .slice(0, 6)
              .map((p) => ({
                id: p.id,
                title: p.title,
                status: p.executionStatus,
                topSeries: p.dataSummary.numericStats[0]
                  ? {
                      fieldName: p.dataSummary.numericStats[0].fieldName,
                      latest: p.dataSummary.numericStats[0].latest,
                      max: p.dataSummary.numericStats[0].max,
                    }
                  : undefined,
              })),
          },
          deterministicFindings: findings,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
          redactionPolicy,
        },
        fallback,
        llmReady
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Panel troubleshooting failed.');
    } finally {
      setLoading(false);
    }
  }, [fromRange, redactionPolicy, selectedPanelId, selectedUid, settings, startStream, status.llm, toRange]);

  const handleCopyQuery = async (expr: string) => {
    try {
      await navigator.clipboard.writeText(expr);
      setCopiedQuery(expr);
      setTimeout(() => setCopiedQuery(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveReport = async () => {
    if (!snapshot || !activePanel || !streamState.structured) {
      return;
    }
    const id = `panel-${snapshot.uid}-${activePanel.id}-${Date.now().toString(36)}`;
    const report: InvestigationReport = {
      id,
      title: `Panel Analysis: ${activePanel.title}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'panel',
      dashboardUid: snapshot.uid,
      dashboardTitle: snapshot.title,
      panelId: activePanel.id,
      panelTitle: activePanel.title,
      timeRange: activePanel.timeRange,
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      findings: panelFindings,
      anomalies: [],
      evidenceRegistry: correlatedSignals?.evidenceRecords ?? [],
      correlations: correlatedSignals?.correlationLinks ?? [],
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaveMessage(ok ? `Saved panel report "${id}".` : 'Failed to save panel report.');
  };

  return (
    <PluginPage
      subTitle="Inspect panel configuration, queries, transformations, units, thresholds, labeled data frames, and correlated logs/traces"
    >
      <div className={s.pageContainer} data-testid="panel-analyzer-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Dashboard">
              <Combobox
                width={30}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Panel">
              <Combobox
                width={30}
                options={(snapshot?.panels ?? []).map((p) => ({
                  label: `#${p.id} ${p.title}`,
                  value: String(p.id),
                }))}
                value={selectedPanelId !== null ? String(selectedPanelId) : null}
                onChange={(opt) => setSelectedPanelId(opt?.value ? Number(opt.value) : null)}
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
              icon="bug"
              onClick={() => void runPanelTroubleshooting()}
              disabled={!selectedUid || selectedPanelId === null || loading}
            >
              {loading ? 'Analyzing Panel...' : 'Analyze Panel'}
            </Button>
            {selectedUid && selectedPanelId !== null && (
              <LinkButton
                variant="secondary"
                icon="search"
                href={`${PLUGIN_BASE_URL}/${ROUTES.RCA}?dashboardUid=${encodeURIComponent(selectedUid)}&panelId=${selectedPanelId}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
              >
                Deep-Dive RCA
              </LinkButton>
            )}
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel Stream
              </Button>
            )}
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Panel Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {loading && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Executing panel queries and inspecting returned frames...</span>
          </Stack>
        )}

        {activePanel && (
          <>
            <div className={s.grid2}>
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Panel Configuration & Returned Data</h4>
                <ul className={s.listReset}>
                  <li><strong>Panel:</strong> #{activePanel.id} {activePanel.title} ({activePanel.type})</li>
                  <li><strong>Data Source:</strong> {activePanel.datasourceRef?.name || activePanel.datasourceRef?.uid || 'Default'} ({activePanel.datasourceRef?.type || 'unknown'})</li>
                  <li><strong>Time Range:</strong> {activePanel.timeRange.from} → {activePanel.timeRange.to}</li>
                  <li><strong>Transformations:</strong> {activePanel.transformationsCount}</li>
                  <li><strong>Unit / Thresholds:</strong> {activePanel.unit || 'None'} / {activePanel.thresholdsSummary || 'None'}</li>
                  <li><strong>Execution Status:</strong> {activePanel.executionStatus} ({activePanel.dataSummary.totalRows} rows across {activePanel.dataSummary.frameCount} series, {activePanel.dataSummary.nullValueCount} nulls)</li>
                </ul>
              </div>

              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>Deterministic Panel Findings ({panelFindings.length})</h4>
                {panelFindings.length === 0 ? (
                  <p className={s.muted}>No deterministic panel issues detected.</p>
                ) : (
                  <Stack direction="column" gap={1}>
                    {panelFindings.map((f) => (
                      <div key={f.id}>
                        <SeverityBadge severity={f.severity} /> <strong>{f.title}</strong>
                        <div className={s.muted}>{f.evidence}</div>
                        {f.suggestedQuery && (
                          <div style={{ marginTop: 4 }}>
                            <Button size="sm" variant="secondary" icon="copy" onClick={() => void handleCopyQuery(f.suggestedQuery!)}>
                              {copiedQuery === f.suggestedQuery ? 'Copied' : 'Copy Improved Query'}
                            </Button>
                            <pre className={s.codeBox}>{f.suggestedQuery}</pre>
                          </div>
                        )}
                      </div>
                    ))}
                  </Stack>
                )}
              </div>
            </div>

            {activePanel.dataSummary.numericStats.length > 0 && (
              <div className={s.card}>
                <h4 style={{ marginTop: 0 }}>
                  Observed Series & Labels ({activePanel.dataSummary.numericStats.length})
                </h4>
                <Stack direction="column" gap={0.5}>
                  {activePanel.dataSummary.numericStats.slice(0, 15).map((ns, idx) => {
                    const isPct = activePanel.unit === 'percent' || (activePanel.unit === 'percentunit' && (ns.latest ?? 0) <= 1.05);
                    const pctVal =
                      isPct && ns.latest !== null
                        ? activePanel.unit === 'percentunit'
                          ? Number((ns.latest * 100).toFixed(2))
                          : ns.latest
                        : null;
                    if (isPct && pctVal !== null && pctVal >= 0 && pctVal <= 105) {
                      return (
                        <CapacityBar
                          key={idx}
                          label={ns.fieldName}
                          valuePercent={pctVal}
                          detail={`max=${ns.max ?? 'N/A'}, mean=${ns.mean ?? 'N/A'}`}
                        />
                      );
                    }
                    return (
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
                        <code style={{ overflowWrap: 'anywhere', wordBreak: 'break-word', flex: '1 1 auto', minWidth: 0 }}>{ns.fieldName}</code>
                        <span className={s.muted}>
                          latest={ns.latest ?? 'N/A'} • max={ns.max ?? 'N/A'} • p95={ns.p95 ?? 'N/A'} • mean={ns.mean ?? 'N/A'} • min={ns.min ?? 'N/A'} ({ns.count} pts)
                        </span>
                      </div>
                    );
                  })}
                </Stack>
              </div>
            )}

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSaveReport()}
              reportSavedMessage={saveMessage}
              llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
              redactionPolicy={redactionPolicy}
              modelTier={settings?.preferredModel ?? 'base'}
              reportMeta={{
                title: `Panel Analysis: ${activePanel.title}`,
                dashboardTitle: snapshot?.title,
                dashboardUid: snapshot?.uid,
                panelTitle: activePanel.title,
                panelId: activePanel.id,
                timeRange: activePanel.timeRange,
                mcpUsed: Boolean(status.mcp?.connected),
              }}
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
