import React, { useEffect, useState } from 'react';
import { PluginPage } from '@grafana/runtime';
import {
  Alert,
  Badge,
  Button,
  Combobox,
  InlineField,
  InlineFieldRow,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { detectAnomaliesInFrames, getAnomalyConfig } from '../features/anomaly-detection/anomalyEngine';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { listDashboards } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AnomalySensitivity,
  AppPluginSettings,
  DashboardSummaryItem,
  DetectedAnomaly,
  StructuredDiagnosticOutput,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SeverityBadge } from '../components/SeverityBadge';

interface AnomalyDetectionPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const AnomalyDetectionPage: React.FC<AnomalyDetectionPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [sensitivity, setSensitivity] = useState<AnomalySensitivity>(settings?.anomalySensitivity ?? 'medium');
  const [windowMinutes, setWindowMinutes] = useState<number>(60);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [anomalies, setAnomalies] = useState<DetectedAnomaly[]>([]);
  const [scannedPanels, setScannedPanels] = useState(0);

  useEffect(() => {
    void listDashboards('', 80).then((list) => {
      setDashboards(list);
      if (list.length > 0) {
        setSelectedUid(list[0].uid);
      }
    });
  }, []);

  const runScan = async () => {
    if (!selectedUid) {
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const snap = await collectDashboardSnapshot(selectedUid, {
        executeQueries: true,
        fromOverride: `now-${windowMinutes}m`,
        toOverride: 'now',
      });
      const cfg = getAnomalyConfig(sensitivity, windowMinutes);
      const found = snap.panels.flatMap((p) => detectAnomaliesInFrames(p.frames, cfg, p.title));
      setScannedPanels(snap.panels.length);
      setAnomalies(found);

      const fallback: StructuredDiagnosticOutput = {
        executiveSummary: `Statistical anomaly scan (sensitivity=${sensitivity}, window=${windowMinutes}m) inspected ${snap.panels.length} panel(s) and detected ${found.length} numerical anomaly event(s).`,
        overallSeverity: found.some((a) => a.severity === 'critical') ? 'critical' : found.length > 0 ? 'high' : 'info',
        affectedResources: Array.from(new Set(found.map((a) => a.panelTitle || a.seriesName))),
        confirmedObservations: found.slice(0, 10).map((a) => `[${a.type}] ${a.panelTitle}: ${a.evidence}`),
        stronglySupportedConclusions: [],
        possibleExplanations: [],
        unknownInformation: ['Numerical detectors describe historical deviations; they do not predict future values.'],
        detectedIssues: found.map((a) => ({
          id: a.id,
          title: `${a.type.replace(/_/g, ' ')} in ${a.seriesName}`,
          severity: a.severity,
          affectedComponent: a.panelTitle || a.seriesName,
          category: 'anomaly',
          evidence: [a.evidence],
          likelyCause: 'Statistical deviation detected against baseline window.',
          confidence: 'confirmed',
        })),
        rootCauseHypotheses: [],
        confidence: 'confirmed',
        operationalImpact: found.length > 0 ? 'One or more time series deviated significantly from baseline.' : 'No statistical anomalies detected.',
        recommendedFixes: [],
        suggestedQueries: [],
        verificationSteps: [],
        generatedBy: 'deterministic_fallback',
        generatedAt: new Date().toISOString(),
      };

      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok && found.length > 0);
      startStream(
        {
          title: `Anomaly Scan: ${snap.title}`,
          taskType: 'anomaly',
          evidencePayload: { dashboard: snap.title, config: cfg, anomalies: found },
          deterministicFindings: fallback,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 60000,
          maxContextTokens: settings?.maxContextTokens ?? 6000,
          redactionPolicy,
        },
        fallback,
        llmReady
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Anomaly scan failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <PluginPage>
      <div className={s.pageContainer} data-testid="anomaly-detection-page">
        <div>
          <h2 style={{ margin: 0 }}>Statistical Anomaly Detection</h2>
          <span className={s.muted}>
            Robust MAD & Z-score spike/drop detection, baseline shifts, missing telemetry, and sustained breach detectors over live panel data frames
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
            <InlineField label="Sensitivity">
              <Combobox
                width={16}
                options={[
                  { label: 'Low (4.0σ)', value: 'low' },
                  { label: 'Medium (3.0σ)', value: 'medium' },
                  { label: 'High (2.2σ)', value: 'high' },
                ]}
                value={sensitivity}
                onChange={(opt) => setSensitivity((opt?.value as AnomalySensitivity) || 'medium')}
              />
            </InlineField>
            <InlineField label="Window">
              <Combobox
                width={16}
                options={[
                  { label: '30 minutes', value: '30' },
                  { label: '1 hour', value: '60' },
                  { label: '6 hours', value: '360' },
                ]}
                value={String(windowMinutes)}
                onChange={(opt) => setWindowMinutes(Number(opt?.value || 60))}
              />
            </InlineField>
            <Button icon="exclamation-triangle" onClick={() => void runScan()} disabled={!selectedUid || running}>
              {running ? 'Scanning Time Series...' : 'Detect Anomalies'}
            </Button>
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel Stream
              </Button>
            )}
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Anomaly Scan Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Evaluating panel time series statistics...</span>
          </Stack>
        )}

        {scannedPanels > 0 && (
          <div className={s.card}>
            <h4 style={{ marginTop: 0 }}>
              Detected Anomalies ({anomalies.length} across {scannedPanels} panel(s))
            </h4>
            {anomalies.length === 0 ? (
              <p className={s.muted}>No statistical anomalies exceeded the {sensitivity} sensitivity threshold.</p>
            ) : (
              <Stack direction="column" gap={1}>
                {anomalies.map((a) => (
                  <div key={a.id} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 8 }}>
                    <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                      <SeverityBadge severity={a.severity} />
                      <Badge text={a.type.replace(/_/g, ' ')} color="blue" />
                      <strong>{a.panelTitle || a.seriesName}</strong>
                      <span className={s.muted}>{a.timestamp}</span>
                    </Stack>
                    <div className={s.muted} style={{ marginTop: 4 }}>
                      {a.evidence}
                    </div>
                  </div>
                ))}
              </Stack>
            )}
          </div>
        )}

        <DiagnosticResultView streamProgress={streamState} />
      </div>
    </PluginPage>
  );
};
