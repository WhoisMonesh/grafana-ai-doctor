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
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { executeStructuredRcaWorkflow } from '../features/root-cause-analysis/rcaEngine';
import { runLogsIntelligence } from '../features/logs-analysis/logsIntelligence';
import { runTracesIntelligence } from '../features/traces-analysis/tracesIntelligence';
import { listDashboards, listDatasourcesWithHealth, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  DashboardSummaryItem,
  DatasourceHealthItem,
  InvestigationReport,
  RcaInvestigationResult,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';

interface RootCauseAnalysisPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const RootCauseAnalysisPage: React.FC<RootCauseAnalysisPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [datasources, setDatasources] = useState<DatasourceHealthItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [selectedLokiUid, setSelectedLokiUid] = useState('');
  const [selectedTempoUid, setSelectedTempoUid] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [fromRange, setFromRange] = useState('now-1h');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rcaResult, setRcaResult] = useState<RcaInvestigationResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([listDashboards('', 80), listDatasourcesWithHealth(false)]).then(([dList, dsList]) => {
      setDashboards(dList);
      setDatasources(dsList);
      if (dList.length > 0) {
        setSelectedUid(dList[0].uid);
      }
      const loki = dsList.find((d) => d.type.includes('loki'));
      const tempo = dsList.find((d) => d.type.includes('tempo'));
      if (loki) {
        setSelectedLokiUid(loki.uid);
      }
      if (tempo) {
        setSelectedTempoUid(tempo.uid);
      }
    });
  }, []);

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

      const [logsResult, tracesResult] = await Promise.all([
        lokiDs
          ? runLogsIntelligence(
              lokiDs.uid,
              lokiDs.name,
              serviceName.trim() ? `{service_name="${serviceName.trim()}"} |= "error"` : '{job=~".+"} |= "error"',
              redactionPolicy,
              fromRange,
              'now'
            ).catch(() => undefined)
          : Promise.resolve(undefined),
        tempoDs
          ? runTracesIntelligence(tempoDs.uid, tempoDs.name, serviceName.trim(), 500, fromRange, 'now').catch(() => undefined)
          : Promise.resolve(undefined),
      ]);

      const res = await executeStructuredRcaWorkflow({
        dashboardUid: selectedUid,
        serviceName: serviceName.trim() || undefined,
        from: fromRange,
        to: 'now',
        logsResult,
        tracesResult,
      });

      setRcaResult(res);

      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
      startStream(
        {
          title: `RCA: ${res.target.dashboardTitle || selectedUid}`,
          taskType: 'rca',
          evidencePayload: {
            target: res.target,
            issueWindow: res.issueWindow,
            baselineWindow: res.baselineWindow,
            baselineComparisons: res.baselineComparisons,
            logsSummary: logsResult
              ? { errorLineCount: logsResult.errorLineCount, topClusters: logsResult.clusters.slice(0, 8) }
              : 'Unavailable',
            tracesSummary: tracesResult
              ? {
                  failedTracesCount: tracesResult.failedTracesCount,
                  p95DurationMs: tracesResult.p95DurationMs,
                  spanIssues: tracesResult.spanIssues.slice(0, 8),
                }
              : 'Unavailable',
          },
          deterministicFindings: res.structuredDiagnosis,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 60000,
          maxContextTokens: settings?.maxContextTokens ?? 6000,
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

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="rca-page">
        <div>
          <h2 style={{ margin: 0 }}>Root Cause Analysis Engine</h2>
          <span className={s.muted}>
            10-step structured investigation comparing affected telemetry against baseline windows, logs, and traces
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
                width={32}
                options={dashboards.map((d) => ({ label: d.title, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => setSelectedUid(opt?.value || '')}
              />
            </InlineField>
            <InlineField label="Service Filter (Optional)">
              <Input
                width={20}
                value={serviceName}
                placeholder="e.g. checkout-api"
                onChange={(e) => setServiceName(e.currentTarget.value)}
              />
            </InlineField>
            <InlineField label="Window">
              <Combobox
                width={16}
                options={[
                  { label: 'Last 15m', value: 'now-15m' },
                  { label: 'Last 1h', value: 'now-1h' },
                  { label: 'Last 6h', value: 'now-6h' },
                ]}
                value={fromRange}
                onChange={(opt) => setFromRange(opt?.value || 'now-1h')}
              />
            </InlineField>
            <Button icon="search" onClick={() => void runRca()} disabled={!selectedUid || running}>
              {running ? 'Running 10-Step RCA...' : 'Start RCA Investigation'}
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
            <span>Collecting affected & baseline windows and correlating available signals...</span>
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
                        <strong>{bc.metricOrPanel}:</strong> baseline={bc.baselineMean}, affected={bc.affectedMean}{' '}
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
            />
          </>
        )}
      </div>
    </PluginPage>
  );
};
