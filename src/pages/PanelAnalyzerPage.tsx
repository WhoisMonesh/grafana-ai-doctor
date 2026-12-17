import React, { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { analyzeDashboardSnapshot, inspectPanel } from '../features/dashboard-analysis/healthScoreEngine';
import { buildDeterministicDiagnosticOutput } from '../services/analysis/deterministicFallback';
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
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [activePanel, setActivePanel] = useState<PanelSnapshot | null>(null);
  const [panelFindings, setPanelFindings] = useState<PanelDiagnosticFinding[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paramUid = params.get('dashboardUid');
    const paramPanelId = params.get('panelId') ? Number(params.get('panelId')) : null;

    void listDashboards('', 80)
      .then((list) => {
        setDashboards(list);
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
  }, [selectedUid]);

  const runPanelTroubleshooting = useCallback(async () => {
    if (!selectedUid || selectedPanelId === null) {
      return;
    }
    setLoading(true);
    setError(null);
    setSaveMessage(null);
    try {
      const params = new URLSearchParams(location.search);
      const fromOverride = params.get('from') || undefined;
      const toOverride = params.get('to') || undefined;

      const fullSnap = await collectDashboardSnapshot(selectedUid, {
        executeQueries: true,
        fromOverride,
        toOverride,
      });

      const extCtx = getActivePanelExtensionContext(selectedUid, selectedPanelId);
      const foundPanel = fullSnap.panels.find((p) => p.id === selectedPanelId);
      if (!foundPanel) {
        throw new Error(`Panel #${selectedPanelId} not found on dashboard.`);
      }

      // If arriving directly from DashboardPanelMenu with live PanelData frames, enrich if query execution was empty
      if (extCtx?.data?.series && extCtx.data.series.length > 0 && foundPanel.frames.length === 0) {
        foundPanel.frames = extCtx.data.series;
        foundPanel.dataSummary = summarizeDataFrames(extCtx.data.series);
        foundPanel.executionStatus = extCtx.data.errors?.length ? 'error' : 'ok';
      }

      const findings = inspectPanel(foundPanel);
      setSnapshot(fullSnap);
      setActivePanel(foundPanel);
      setPanelFindings(findings);

      const singlePanelDiag = analyzeDashboardSnapshot({ ...fullSnap, panels: [foundPanel] });
      const fallback = buildDeterministicDiagnosticOutput(
        singlePanelDiag,
        `Panel troubleshooting report for "${foundPanel.title}".`
      );
      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);

      startStream(
        {
          title: `${fullSnap.title} -> ${foundPanel.title}`,
          taskType: 'panel',
          evidencePayload: {
            dashboard: { uid: fullSnap.uid, title: fullSnap.title, variables: fullSnap.variables },
            panel: {
              id: foundPanel.id,
              title: foundPanel.title,
              description: foundPanel.description,
              type: foundPanel.type,
              datasource: foundPanel.datasourceRef,
              targets: foundPanel.targets,
              transformationsCount: foundPanel.transformationsCount,
              unit: foundPanel.unit,
              thresholdsSummary: foundPanel.thresholdsSummary,
              timeRange: foundPanel.timeRange,
              executionStatus: foundPanel.executionStatus,
              queryErrors: foundPanel.queryErrors,
              dataSummary: foundPanel.dataSummary,
            },
            relatedPanels: fullSnap.panels
              .filter((p) => p.id !== foundPanel.id)
              .slice(0, 6)
              .map((p) => ({ id: p.id, title: p.title, status: p.executionStatus })),
          },
          deterministicFindings: findings,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 60000,
          maxContextTokens: settings?.maxContextTokens ?? 6000,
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
  }, [location.search, redactionPolicy, selectedPanelId, selectedUid, settings, startStream, status.llm]);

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
    <PluginPage>
      <div className={s.pageContainer} data-testid="panel-analyzer-page">
        <div>
          <h2 style={{ margin: 0 }}>Panel Analyzer</h2>
          <span className={s.muted}>
            Inspect panel configuration, queries, transformations, units, thresholds, data frames, and receive non-destructive fix recommendations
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
            <InlineField label="Dashboard">
              <Combobox
                width={34}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Panel">
              <Combobox
                width={34}
                options={(snapshot?.panels ?? []).map((p) => ({
                  label: `#${p.id} ${p.title}`,
                  value: String(p.id),
                }))}
                value={selectedPanelId !== null ? String(selectedPanelId) : null}
                onChange={(opt) => setSelectedPanelId(opt?.value ? Number(opt.value) : null)}
              />
            </InlineField>
            <Button
              icon="bug"
              onClick={() => void runPanelTroubleshooting()}
              disabled={!selectedUid || selectedPanelId === null || loading}
            >
              {loading ? 'Analyzing Panel...' : 'Analyze Panel'}
            </Button>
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
                  <li><strong>Execution Status:</strong> {activePanel.executionStatus} ({activePanel.dataSummary.totalRows} rows, {activePanel.dataSummary.nullValueCount} nulls)</li>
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

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSaveReport()}
              reportSavedMessage={saveMessage}
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
