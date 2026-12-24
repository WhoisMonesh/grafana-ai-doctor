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
import { detectAnomaliesInFrames, getAnomalyConfig } from '../features/anomaly-detection/anomalyEngine';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { executePanelQueries, resolveTimeRangeMs } from '../services/datasource/datasourceService';
import { listDashboards, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AnomalyAlgorithm,
  AnomalySensitivity,
  AppPluginSettings,
  DashboardSummaryItem,
  DetectedAnomaly,
  InvestigationReport,
  PanelSnapshot,
  StructuredDiagnosticOutput,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SeverityBadge } from '../components/SeverityBadge';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface AnomalyDetectionPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const AnomalyDetectionPage: React.FC<AnomalyDetectionPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const { getByCapability } = useDataSourceDiscovery(settings);
  const datasources = getByCapability('metrics');
  const [scanMode, setScanMode] = useState<'dashboard' | 'adhoc'>('dashboard');
  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [panels, setPanels] = useState<PanelSnapshot[]>([]);
  const [selectedUid, setSelectedUid] = useState('');
  const [selectedPanelId, setSelectedPanelId] = useState('all');
  const [manualDsUid, setSelectedDsUid] = useState('');
  const preferredDs = datasources.find((d) => /prom|mimir/i.test(d.type)) ?? datasources[0];
  const selectedDsUid =
    manualDsUid && datasources.some((d) => d.uid === manualDsUid) ? manualDsUid : preferredDs?.uid ?? '';
  const [adhocQuery, setAdhocQuery] = useState('rate(http_requests_total[5m])');
  const [sensitivity, setSensitivity] = useState<AnomalySensitivity>(settings?.anomalySensitivity ?? 'medium');
  const [algorithm, setAlgorithm] = useState<AnomalyAlgorithm>('combined');
  const [baselineRatio, setBaselineRatio] = useState('0.7');
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');

  const [severityFilter, setSeverityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [seriesSearch, setSeriesSearch] = useState('');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [anomalies, setAnomalies] = useState<DetectedAnomaly[]>([]);
  const [scannedPanels, setScannedPanels] = useState(0);
  const [scanLabel, setScanLabel] = useState('');
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const paramUid = params.get('dashboardUid');
    const paramFrom = params.get('from');
    const paramTo = params.get('to');

    void listDashboards('', 80).then((list) => {
      setDashboards(list);
      if (paramFrom) {
        setFromRange(paramFrom);
      }
      if (paramTo) {
        setToRange(paramTo);
      }
      if (paramUid) {
        setSelectedUid(paramUid);
      } else if (list.length > 0 && !selectedUid) {
        setSelectedUid(list[0].uid);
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

  const runScan = async () => {
    setRunning(true);
    setError(null);
    setSaveMessage(null);
    try {
      const { fromMs, toMs } = resolveTimeRangeMs(fromRange, toRange);
      const windowMinutes = Math.max(5, Math.round((toMs - fromMs) / 60_000));
      const cfg = getAnomalyConfig(sensitivity, windowMinutes, algorithm, Number(baselineRatio) || 0.7);

      let found: DetectedAnomaly[] = [];
      let labelTitle = '';
      let panelCount = 0;

      if (scanMode === 'adhoc') {
        const ds = datasources.find((d) => d.uid === selectedDsUid);
        if (!ds) {
          throw new Error('Select a data source for ad-hoc anomaly detection.');
        }
        const outcome = await executePanelQueries(
          [{ refId: 'A', datasourceUid: ds.uid, datasourceType: ds.type, rawExpr: adhocQuery }],
          ds.uid,
          fromRange,
          toRange
        );
        if (outcome.status === 'error' && outcome.frames.length === 0) {
          throw new Error(outcome.errors.join('; ') || 'Ad-hoc anomaly query failed.');
        }
        found = detectAnomaliesInFrames(outcome.frames, cfg, adhocQuery);
        panelCount = 1;
        labelTitle = `${ds.name}: ${adhocQuery}`;
      } else {
        if (!selectedUid) {
          return;
        }
        const snap = await collectDashboardSnapshot(selectedUid, {
          executeQueries: true,
          fromOverride: fromRange || 'now-1h',
          toOverride: toRange || 'now',
        });
        const targetPanels =
          selectedPanelId !== 'all' ? snap.panels.filter((p) => String(p.id) === selectedPanelId) : snap.panels;
        found = targetPanels.flatMap((p) => detectAnomaliesInFrames(p.frames, cfg, p.title, p.unit));
        panelCount = targetPanels.length;
        labelTitle = snap.title;
      }

      setScannedPanels(panelCount);
      setScanLabel(labelTitle);
      setAnomalies(found);

      const fallback: StructuredDiagnosticOutput = {
        executiveSummary: `Anomaly scan (mode=${scanMode}, algorithm=${algorithm}, sensitivity=${sensitivity}, window=${fromRange}..${toRange}) inspected ${panelCount} target(s) and detected ${found.length} event(s).`,
        overallSeverity: found.some((a) => a.severity === 'critical') ? 'critical' : found.length > 0 ? 'high' : 'info',
        affectedResources: Array.from(new Set(found.map((a) => `${a.panelTitle || ''} :: ${a.seriesName}`))).slice(0, 15),
        confirmedObservations: found.slice(0, 12).map((a) => `[${a.severity.toUpperCase()} • ${a.type}] ${a.panelTitle}: ${a.evidence}`),
        stronglySupportedConclusions: [],
        possibleExplanations: [],
        unknownInformation: ['Numerical detectors describe historical deviations and capacity saturation; they do not forecast future values.'],
        detectedIssues: found.slice(0, 15).map((a) => ({
          id: a.id,
          title: `${a.type.replace(/_/g, ' ')} on ${a.seriesName}`,
          severity: a.severity,
          affectedComponent: a.panelTitle || a.seriesName,
          category: a.type === 'resource_saturation' ? 'saturation' : 'anomaly',
          evidence: [a.evidence],
          likelyCause:
            a.type === 'resource_saturation'
              ? `Capacity utilization exceeded threshold on ${a.seriesName}.`
              : 'Statistical deviation detected against baseline window.',
          confidence: 'confirmed',
        })),
        rootCauseHypotheses: [],
        confidence: 'confirmed',
        operationalImpact: found.length > 0 ? 'One or more labeled time series show saturation or significant statistical deviation.' : 'No statistical or saturation anomalies detected.',
        recommendedFixes: [],
        suggestedQueries: [],
        verificationSteps: [],
        generatedBy: 'deterministic_fallback',
        generatedAt: new Date().toISOString(),
      };

      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok && found.length > 0);
      startStream(
        {
          title: `Anomaly Scan: ${labelTitle}`,
          taskType: 'anomaly',
          evidencePayload: { target: labelTitle, config: cfg, window: `${fromRange}..${toRange}`, anomalies: found.slice(0, 30) },
          deterministicFindings: fallback,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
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

  const handleSaveReport = async () => {
    if (!streamState.structured) {
      return;
    }
    const id = `anom-${Date.now().toString(36)}`;
    const report: InvestigationReport = {
      id,
      title: `Anomaly Scan: ${scanLabel || 'Custom Query'}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'anomaly',
      dashboardUid: scanMode === 'dashboard' ? selectedUid : undefined,
      timeRange: { from: fromRange, to: toRange },
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      findings: [],
      anomalies,
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaveMessage(ok ? `Saved anomaly report "${id}".` : 'Failed to save anomaly report.');
  };

  const visibleAnomalies = anomalies.filter((a) => {
    if (severityFilter !== 'all' && a.severity !== severityFilter) {
      return false;
    }
    if (typeFilter !== 'all' && a.type !== typeFilter) {
      return false;
    }
    if (seriesSearch.trim()) {
      const q = seriesSearch.trim().toLowerCase();
      return (
        a.seriesName.toLowerCase().includes(q) ||
        (a.panelTitle ?? '').toLowerCase().includes(q) ||
        a.evidence.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <PluginPage
      subTitle="Detect MAD & Z-score spikes/drops, baseline shifts, flatline saturation (e.g. 100% disk), and missing telemetry on dashboards or custom queries"
    >
      <div className={s.pageContainer} data-testid="anomaly-detection-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Scan Source">
              <Combobox
                width={20}
                options={[
                  { label: 'Dashboard Panels', value: 'dashboard' },
                  { label: 'Ad-hoc Metric Query', value: 'adhoc' },
                ]}
                value={scanMode}
                onChange={(opt) => setScanMode((opt?.value as 'dashboard' | 'adhoc') || 'dashboard')}
              />
            </InlineField>
            {scanMode === 'dashboard' ? (
              <>
                <InlineField label="Dashboard">
                  <Combobox
                    width={28}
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
                <InlineField label="Panel">
                  <Combobox
                    width={24}
                    options={[
                      { label: 'All Panels', value: 'all' },
                      ...panels.map((p) => ({ label: `#${p.id} ${p.title}`, value: String(p.id) })),
                    ]}
                    value={selectedPanelId}
                    onChange={(opt) => setSelectedPanelId(opt?.value || 'all')}
                  />
                </InlineField>
              </>
            ) : (
              <>
                <InlineField label="Data Source">
                  <Combobox
                    width={24}
                    options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                    value={selectedDsUid || null}
                    onChange={(opt) => setSelectedDsUid(opt?.value || '')}
                  />
                </InlineField>
                <InlineField label="Metric Query" grow>
                  <Input width={36} value={adhocQuery} onChange={(e) => setAdhocQuery(e.currentTarget.value)} />
                </InlineField>
              </>
            )}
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
            <InlineField label="Algorithm">
              <Combobox
                width={26}
                options={[
                  { label: 'Combined (MAD + EWMA + IQR + ChangePoint + Saturation)', value: 'combined' },
                  { label: 'MAD Robust Z-Score', value: 'mad' },
                  { label: 'Classical Z-Score', value: 'zscore' },
                  { label: 'EWMA Smoothed Trend', value: 'ewma' },
                  { label: 'Quantile / IQR Fence', value: 'quantile_iqr' },
                  { label: 'Change-Point Mean Shift', value: 'change_point' },
                  { label: 'Saturation & Missing Only', value: 'saturation_only' },
                ]}
                value={algorithm}
                onChange={(opt) => setAlgorithm((opt?.value as AnomalyAlgorithm) || 'combined')}
              />
            </InlineField>
            <InlineField label="Sensitivity">
              <Combobox
                width={16}
                options={[
                  { label: 'Low (4.0σ)', value: 'low' },
                  { label: 'Medium (3.0σ)', value: 'medium' },
                  { label: 'High (2.2σ)', value: 'high' },
                  { label: 'Strict (1.8σ)', value: 'strict' },
                ]}
                value={sensitivity}
                onChange={(opt) => setSensitivity((opt?.value as AnomalySensitivity) || 'medium')}
              />
            </InlineField>
            <InlineField label="Baseline Split">
              <Combobox
                width={18}
                options={[
                  { label: 'First 50% vs 50%', value: '0.5' },
                  { label: 'First 70% vs 30%', value: '0.7' },
                  { label: 'First 80% vs 20%', value: '0.8' },
                ]}
                value={baselineRatio}
                onChange={(opt) => setBaselineRatio(opt?.value || '0.7')}
              />
            </InlineField>
            <Button
              icon="exclamation-triangle"
              onClick={() => void runScan()}
              disabled={(scanMode === 'dashboard' ? !selectedUid : !selectedDsUid) || running}
            >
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
            <span>Evaluating panel time series statistics and saturation thresholds...</span>
          </Stack>
        )}

        {scannedPanels > 0 && (
          <div className={s.card}>
            <div className={s.cardHeader}>
              <h4 style={{ margin: 0 }}>
                Detected Anomalies ({visibleAnomalies.length} shown of {anomalies.length} total across {scannedPanels} target(s))
              </h4>
              <InlineFieldRow>
                <InlineField label="Severity">
                  <Combobox
                    width={14}
                    options={[
                      { label: 'All', value: 'all' },
                      { label: 'Critical', value: 'critical' },
                      { label: 'High', value: 'high' },
                      { label: 'Medium', value: 'medium' },
                      { label: 'Low', value: 'low' },
                    ]}
                    value={severityFilter}
                    onChange={(opt) => setSeverityFilter(opt?.value || 'all')}
                  />
                </InlineField>
                <InlineField label="Type">
                  <Combobox
                    width={20}
                    options={[
                      { label: 'All Types', value: 'all' },
                      { label: 'Resource Saturation', value: 'resource_saturation' },
                      { label: 'Sudden Spike', value: 'sudden_spike' },
                      { label: 'Sudden Drop', value: 'sudden_drop' },
                      { label: 'Baseline Deviation', value: 'baseline_deviation' },
                      { label: 'Missing Telemetry', value: 'missing_telemetry' },
                      { label: 'Repeated Failure', value: 'repeated_failure' },
                    ]}
                    value={typeFilter}
                    onChange={(opt) => setTypeFilter(opt?.value || 'all')}
                  />
                </InlineField>
                <InlineField label="Search Labels">
                  <Input
                    width={20}
                    value={seriesSearch}
                    onChange={(e) => setSeriesSearch(e.currentTarget.value)}
                    placeholder="e.g. Z:, credit-cards"
                  />
                </InlineField>
              </InlineFieldRow>
            </div>

            {visibleAnomalies.length === 0 ? (
              <p className={s.muted}>No anomalies matched the current sensitivity or result filters.</p>
            ) : (
              <Stack direction="column" gap={1}>
                {visibleAnomalies.map((a) => (
                  <div key={a.id} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 8 }}>
                    <Stack direction="row" gap={1} alignItems="center" wrap="wrap" justifyContent="space-between">
                      <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                        <SeverityBadge severity={a.severity} />
                        <Badge text={a.type.replace(/_/g, ' ')} color="blue" />
                        <strong>{a.panelTitle || a.seriesName}</strong>
                        <span className={s.muted}>{a.timestamp}</span>
                      </Stack>
                      {scanMode === 'dashboard' && selectedUid && (
                        <LinkButton
                          size="sm"
                          variant="secondary"
                          icon="search"
                          href={`${PLUGIN_BASE_URL}/${ROUTES.RCA}?dashboardUid=${encodeURIComponent(selectedUid)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                        >
                          Investigate in RCA
                        </LinkButton>
                      )}
                    </Stack>
                    <div style={{ marginTop: 4, maxWidth: '100%', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      <code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', overflowWrap: 'anywhere', display: 'block' }}>
                        {a.seriesName}
                      </code>
                    </div>
                    <div className={s.muted} style={{ marginTop: 2, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                      {a.evidence}
                    </div>
                  </div>
                ))}
              </Stack>
            )}
          </div>
        )}

        <DiagnosticResultView
          streamProgress={streamState}
          onSaveReport={() => void handleSaveReport()}
          reportSavedMessage={saveMessage}
          llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
          redactionPolicy={redactionPolicy}
          modelTier={settings?.preferredModel ?? 'base'}
        />
      </div>
    </PluginPage>
  );
};
