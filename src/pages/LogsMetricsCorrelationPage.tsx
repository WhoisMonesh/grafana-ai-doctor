import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { discoverMetricsForDatasource } from '../features/metrics-analysis/metricsIntelligence';
import { discoverLogLabelsForDatasource, discoverLogLabelValuesForDatasource } from '../features/logs-analysis/logsIntelligence';
import {
  discoverServicesAcrossSources,
  LogsMetricsCorrelationResult,
  runLogsMetricsCorrelation,
} from '../services/correlation/logsMetricsEngine';
import { collectDashboardSnapshot } from '../services/dashboard/dashboardCollector';
import { listDashboards, saveInvestigationReport } from '../services/grafana/grafanaApi';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  CorrelationAlgorithmName,
  DashboardSummaryItem,
  DiscoveredMetricSummary,
  InvestigationReport,
  LogsMetricsCorrelationRow,
  PanelSnapshot,
  StructuredDiagnosticOutput,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { EvidenceDrawerView } from '../components/EvidenceDrawerView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { SynchronizedTimelineView } from '../components/SynchronizedTimelineView';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface LogsMetricsCorrelationPageProps {
  settings?: Partial<AppPluginSettings>;
}

export const LogsMetricsCorrelationPage: React.FC<LogsMetricsCorrelationPageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();
  const { datasources, getByCapability } = useDataSourceDiscovery(settings);
  const [dashboards, setDashboards] = useState<DashboardSummaryItem[]>([]);
  const [metricServiceField, setMetricServiceField] = useState('service');
  const [logServiceField, setLogServiceField] = useState('');
  const [panels, setPanels] = useState<PanelSnapshot[]>([]);

  const [mode, setMode] = useState<'automatic' | 'advanced'>(() => {
    const qp = new URLSearchParams(location.search);
    return qp.get('customLogql') || qp.get('customPromql') ? 'advanced' : 'automatic';
  });
  const [manualMetricsUid, setMetricsUid] = useState<string | null>(null);
  const [manualLogsUid, setLogsUid] = useState<string | null>(null);
  const [manualTracesUid, setTracesUid] = useState<string | null>(null);
  const [dashboardUid, setDashboardUid] = useState(() => new URLSearchParams(location.search).get('dashboardUid') || '');
  const [panelId, setPanelId] = useState(() => new URLSearchParams(location.search).get('panelId') || 'all');

  const [service, setService] = useState(() => new URLSearchParams(location.search).get('service') || '');
  const [environment, setEnvironment] = useState('');
  const [namespace, setNamespace] = useState('');
  const [pod, setPod] = useState('');
  const [discoveredMetrics, setDiscoveredMetrics] = useState<DiscoveredMetricSummary[]>([]);
  const [selectedMetricName, setSelectedMetricName] = useState('');
  const [logLabels, setLogLabels] = useState<string[]>([]);
  const [selectedLogLabel, setSelectedLogLabel] = useState('');
  const [logLabelValues, setLogLabelValues] = useState<string[]>([]);
  const [selectedLogLabelValue, setSelectedLogLabelValue] = useState('');
  const [discoveredServices, setDiscoveredServices] = useState<string[]>([]);

  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');
  const [customPromql, setCustomPromql] = useState(() => new URLSearchParams(location.search).get('customPromql') || '');
  const [customLogql, setCustomLogql] = useState(() => new URLSearchParams(location.search).get('customLogql') || '');
  const [statMethod, setStatMethod] = useState<CorrelationAlgorithmName>('cross_correlation_lag');
  const [toleranceSec, setToleranceSec] = useState('120');
  const [refreshSec, setRefreshSec] = useState(0);

  const [strengthFilter, setStrengthFilter] = useState<'all' | 'strong' | 'moderate' | 'weak'>('all');
  const [tableSearch, setTableSearch] = useState(() => new URLSearchParams(location.search).get('pattern') || '');
  const [selectedRow, setSelectedRow] = useState<LogsMetricsCorrelationRow | null>(null);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LogsMetricsCorrelationResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const metricSources = getByCapability('metrics');
  const logSources = getByCapability('logs');
  const traceSources = getByCapability('traces');

  const { metricsUid, logsUid, tracesUid } = useMemo(() => {
    const qp = new URLSearchParams(location.search);
    const pProm = qp.get('dsProm') || qp.get('dsMetrics') || '';
    const pLoki = qp.get('dsLoki') || qp.get('dsLogs') || '';
    const preferredMetric = metricSources.find((d) => /prom|mimir/i.test(d.type)) ?? metricSources[0];
    return {
      metricsUid:
        manualMetricsUid !== null
          ? manualMetricsUid
          : pProm && metricSources.some((d) => d.uid === pProm)
            ? pProm
            : preferredMetric?.uid ?? '',
      logsUid:
        manualLogsUid !== null
          ? manualLogsUid
          : pLoki && logSources.some((d) => d.uid === pLoki)
            ? pLoki
            : logSources[0]?.uid ?? '',
      tracesUid: manualTracesUid !== null ? manualTracesUid : traceSources[0]?.uid ?? '',
    };
  }, [location.search, logSources, manualLogsUid, manualMetricsUid, manualTracesUid, metricSources, traceSources]);

  useEffect(() => {
    void listDashboards('', 60).then(setDashboards).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!dashboardUid) {
      return;
    }
    let active = true;
    void collectDashboardSnapshot(dashboardUid, { executeQueries: false })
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
  }, [dashboardUid]);

  useEffect(() => {
    if (!metricsUid && !logsUid) {
      return;
    }
    let active = true;
    const mDs = datasources.find((d) => d.uid === metricsUid);
    const lDs = datasources.find((d) => d.uid === logsUid);

    if (mDs) {
      void discoverMetricsForDatasource(mDs.uid, mDs.type, fromRange, toRange).then((metrics) => {
        if (!active) {
          return;
        }
        setDiscoveredMetrics(metrics);
        if (metrics.length > 0) {
          setSelectedMetricName((prev) => (prev && metrics.some((m) => m.name === prev) ? prev : metrics[0].name));
        }
      });
    }

    if (lDs) {
      void discoverLogLabelsForDatasource(lDs.uid, lDs.type, fromRange, toRange).then((labels) => {
        if (!active) {
          return;
        }
        setLogLabels(labels);
        const preferred =
          [
            'resource.service.name',
            'Attributes.service.name',
            'service.name',
            'service_name',
            'service',
            'app',
            'Attributes.host.name',
            'host.name',
            'host',
            'namespace',
            'k8s.namespace.name',
            'job',
            'container',
          ].find((l) => labels.includes(l)) ||
          labels[0] ||
          '';
        setSelectedLogLabel((prev) => (prev && labels.includes(prev) ? prev : preferred));
      });
    }

    if (mDs || lDs) {
      void discoverServicesAcrossSources(metricsUid, logsUid, fromRange, toRange, lDs?.type || '', mDs?.type || '')
        .then((ctx) => {
          if (active) {
            setDiscoveredServices(ctx.services);
            if (ctx.discoveredMetrics.length > 0) {
              setDiscoveredMetrics(ctx.discoveredMetrics);
            }
          }
        })
        .catch(() => {
          // Discovery optional
        });
    }
    return () => {
      active = false;
    };
  }, [datasources, fromRange, logsUid, metricsUid, toRange]);

  useEffect(() => {
    const lDs = datasources.find((d) => d.uid === logsUid);
    if (!logsUid || !selectedLogLabel || !lDs) {
      return;
    }
    let active = true;
    void discoverLogLabelValuesForDatasource(logsUid, lDs.type, selectedLogLabel, fromRange, toRange).then((vals) => {
      if (active) {
        setLogLabelValues(vals);
        setSelectedLogLabelValue((prev) => (prev && vals.includes(prev) ? prev : ''));
      }
    });
    return () => {
      active = false;
    };
  }, [datasources, fromRange, logsUid, selectedLogLabel, toRange]);

  const runAnalysis = useCallback(async () => {
    const mDs = datasources.find((d) => d.uid === metricsUid);
    const lDs = datasources.find((d) => d.uid === logsUid);
    const tDs = datasources.find((d) => d.uid === tracesUid);

    if (!mDs && !lDs && !dashboardUid) {
      setError('Select at least a Metrics or Logs data source (or a Dashboard) to correlate telemetry.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await runLogsMetricsCorrelation({
        metricsDatasourceUid: mDs?.uid || '',
        metricsDatasourceName: mDs?.name || 'Metrics',
        metricsDatasourceType: mDs?.type || '',
        logsDatasourceUid: lDs?.uid || '',
        logsDatasourceName: lDs?.name || 'Logs',
        logsDatasourceType: lDs?.type || '',
        tracesDatasourceUid: tDs?.uid,
        tracesDatasourceName: tDs?.name,
        tracesDatasourceType: tDs?.type,
        dashboardUid: dashboardUid || undefined,
        panelId: panelId !== 'all' && !Number.isNaN(Number(panelId)) ? Number(panelId) : undefined,
        selectedMetricName: selectedMetricName || undefined,
        logLabelName: mode === 'advanced' || selectedLogLabelValue ? selectedLogLabel || undefined : undefined,
        logLabelValue: selectedLogLabelValue || undefined,
        metricServiceField: metricServiceField || undefined,
        logServiceField: logServiceField || undefined,
        service,
        environment,
        namespace,
        pod,
        from: fromRange,
        to: toRange,
        mode,
        customPromql: mode === 'advanced' ? customPromql : undefined,
        customLogql: mode === 'advanced' ? customLogql : undefined,
        statisticalMethod: statMethod,
        toleranceSec: Number(toleranceSec) || 120,
        sensitivity: settings?.anomalySensitivity ?? 'medium',
        redactionPolicy,
        signal: controller.signal,
      });

      setResult(res);
      setSelectedRow(res.rows[0] ?? null);

      const fallbackDiag: StructuredDiagnosticOutput = {
        executiveSummary: res.aiReport.summary,
        overallSeverity: res.rows.some((r) => r.correlationStrength === 'strong') ? 'high' : 'medium',
        affectedResources: [res.serviceResolved],
        confirmedObservations: res.aiReport.answers.map((a) => `${a.question} ${a.answer}`),
        stronglySupportedConclusions: res.aiReport.confidenceCategory === 'strongly_supported' ? [res.aiReport.rootCauseAssessment] : [],
        possibleExplanations: res.aiReport.confidenceCategory === 'possible' ? [res.aiReport.rootCauseAssessment] : [],
        unknownInformation: res.aiReport.missingInformation,
        detectedIssues: res.rows.slice(0, 10).map((r) => ({
          id: r.correlationId,
          title: `${r.service}: ${r.logSignature.slice(0, 80)}`,
          severity: r.correlationStrength === 'strong' ? 'high' : 'medium',
          affectedComponent: r.service,
          category: 'anomaly',
          evidence: r.supportingEvidenceIds,
          likelyCause: r.probableRelationship,
          confidence: r.correlationStrength === 'strong' ? 'high' : 'medium',
        })),
        rootCauseHypotheses: [
          {
            rank: 1,
            statement: res.aiReport.rootCauseAssessment,
            confidence: res.aiReport.confidenceCategory === 'strongly_supported' ? 'high' : 'low',
            supportingEvidence: res.evidenceRecords.slice(0, 6).map((e) => e.id),
            contradictingOrMissingEvidence: res.aiReport.contradictoryEvidence,
          },
        ],
        confidence: res.aiReport.confidenceCategory === 'strongly_supported' ? 'high' : 'medium',
        operationalImpact: res.aiReport.summary,
        recommendedFixes: [],
        suggestedQueries: [
          { label: 'Correlated Metrics Query', datasourceType: mDs?.type || 'prometheus', query: res.metricQueryUsed, purpose: 'Inspect metric anomalies' },
          { label: 'Correlated LogQL Query', datasourceType: lDs?.type || 'loki', query: res.logQueryUsed, purpose: 'Inspect matching log patterns' },
        ],
        verificationSteps: [],
        generatedBy: 'deterministic_fallback',
        generatedAt: new Date().toISOString(),
      };

      const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
      startStream(
        {
          title: `Logs + Metrics Correlation: ${res.serviceResolved}`,
          taskType: 'rca',
          evidencePayload: {
            service: res.serviceResolved,
            metricQuery: res.metricQueryUsed,
            logQuery: res.logQueryUsed,
            deploymentRegression: res.deploymentRegression,
            correlatedRows: res.rows.slice(0, 15),
            evidenceRegistry: res.evidenceRecords.slice(0, 30),
          },
          deterministicFindings: fallbackDiag,
          modelTier: settings?.preferredModel ?? 'base',
          timeoutMs: settings?.llmTimeoutMs ?? 30000,
          maxContextTokens: settings?.maxContextTokens ?? 2000,
          redactionPolicy,
        },
        fallbackDiag,
        llmReady
      );
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Correlation execution failed.');
      }
    } finally {
      setRunning(false);
    }
  }, [
    customLogql,
    customPromql,
    dashboardUid,
    datasources,
    environment,
    fromRange,
    logsUid,
    metricsUid,
    mode,
    namespace,
    panelId,
    pod,
    redactionPolicy,
    selectedLogLabel,
    selectedLogLabelValue,
    logServiceField,
    metricServiceField,
    selectedMetricName,
    service,
    settings,
    startStream,
    statMethod,
    status.llm,
    toRange,
    toleranceSec,
    tracesUid,
  ]);

  useEffect(() => {
    if (!refreshSec || !result) {
      return;
    }
    const id = window.setInterval(() => {
      void runAnalysis();
    }, refreshSec * 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [refreshSec, result, runAnalysis]);

  const handleSave = async () => {
    if (!result || !streamState.structured) {
      return;
    }
    const report: InvestigationReport = {
      id: `lmcorr-${Date.now().toString(36)}`,
      title: `Logs + Metrics Correlation: ${result.serviceResolved}`,
      createdAt: result.executedAt,
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'rca',
      dashboardUid: dashboardUid || undefined,
      timeRange: { from: fromRange, to: toRange },
      overallSeverity: streamState.structured.overallSeverity,
      confidence: streamState.structured.confidence,
      findings: [],
      anomalies: [],
      evidenceRegistry: result.evidenceRecords,
      diagnosis: streamState.structured,
      remediations: streamState.structured.recommendedFixes,
      verificationSteps: streamState.structured.verificationSteps,
      llmUsed: streamState.structured.generatedBy === 'llm',
      mcpUsed: Boolean(status.mcp?.connected),
    };
    const ok = await saveInvestigationReport(report);
    setSaveMessage(ok ? `Saved correlation report "${report.id}".` : 'Failed to save report.');
  };

  const filteredRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return (result?.rows ?? []).filter((r) => {
      if (strengthFilter !== 'all' && r.correlationStrength !== strengthFilter) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        r.service.toLowerCase().includes(q) ||
        r.logSignature.toLowerCase().includes(q) ||
        r.metricName.toLowerCase().includes(q) ||
        r.correlationId.toLowerCase().includes(q)
      );
    });
  }, [result, strengthFilter, tableSearch]);

  return (
    <PluginPage
      subTitle="Synchronized time-series correlation across multi-capability & cross-provider sources (including same-provider OpenSearch / CloudWatch / Loki), lag analysis, and AI synthesis"
      actions={
        <Stack direction="row" gap={1}>
          <Button size="sm" variant={mode === 'automatic' ? 'primary' : 'secondary'} onClick={() => setMode('automatic')}>
            Automatic Mode
          </Button>
          <Button size="sm" variant={mode === 'advanced' ? 'primary' : 'secondary'} onClick={() => setMode('advanced')}>
            Advanced Query Mode
          </Button>
        </Stack>
      }
    >
      <div className={s.pageContainer} data-testid="logs-metrics-correlation-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <InlineField label="Metrics Data Source">
              <Combobox
                width={26}
                options={metricSources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={metricsUid || null}
                onChange={(opt) => {
                  setMetricsUid(opt?.value || '');
                  setDiscoveredMetrics([]);
                  setSelectedMetricName('');
                }}
                placeholder="No metric data source found"
              />
            </InlineField>
            <InlineField label="Logs Data Source">
              <Combobox
                width={26}
                options={logSources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={logsUid || null}
                onChange={(opt) => {
                  setLogsUid(opt?.value || '');
                  setLogLabels([]);
                  setLogLabelValues([]);
                  setSelectedLogLabel('');
                  setSelectedLogLabelValue('');
                }}
                placeholder="No logs data source found"
              />
            </InlineField>
            {traceSources.length > 0 && (
              <InlineField label="Traces (Optional)">
                <Combobox
                  width={22}
                  options={[{ label: 'None', value: '' }, ...traceSources.map((d) => ({ label: d.name, value: d.uid }))]}
                  value={tracesUid}
                  onChange={(opt) => setTracesUid(opt?.value || '')}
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
          </InlineFieldRow>

          <InlineFieldRow>
            <InlineField label={`Metric Series (${discoveredMetrics.length})`}>
              <Combobox
                width={32}
                options={[
                  { label: 'Auto-discover best metric for service', value: '' },
                  ...discoveredMetrics.slice(0, 150).map((m) => ({ label: `${m.name} (${m.category})`, value: m.name })),
                ]}
                value={selectedMetricName}
                onChange={(opt) => setSelectedMetricName(opt?.value || '')}
                placeholder="Select discovered metric"
              />
            </InlineField>
            <InlineField label={`Log Stream Label (${logLabels.length})`}>
              <Combobox
                width={18}
                options={[
                  { label: 'Auto', value: '' },
                  ...logLabels.map((l) => ({ label: l, value: l })),
                ]}
                value={selectedLogLabel}
                onChange={(opt) => setSelectedLogLabel(opt?.value || '')}
                placeholder="Label"
              />
            </InlineField>
            {logLabelValues.length > 0 && (
              <InlineField label="Log Label Value">
                <Combobox
                  width={22}
                  options={[
                    { label: 'All values', value: '' },
                    ...logLabelValues.map((v) => ({ label: v, value: v })),
                  ]}
                  value={selectedLogLabelValue}
                  onChange={(opt) => {
                    const val = opt?.value || '';
                    setSelectedLogLabelValue(val);
                    if (val && !service) {
                      setService(val);
                    }
                  }}
                />
              </InlineField>
            )}
          </InlineFieldRow>

          <InlineFieldRow>
            <InlineField label="Service">
              <Input
                width={24}
                value={service}
                onChange={(e) => setService(e.currentTarget.value)}
                placeholder={discoveredServices[0] || 'e.g. checkout-api (or blank to discover)'}
              />
            </InlineField>
            <InlineField label="Dashboard (Optional)">
              <Combobox
                width={26}
                options={[{ label: 'None', value: '' }, ...dashboards.map((d) => ({ label: d.title, value: d.uid }))]}
                value={dashboardUid}
                onChange={(opt) => {
                  const val = opt?.value || '';
                  setDashboardUid(val);
                  setPanelId('all');
                  if (!val) {
                    setPanels([]);
                  }
                }}
              />
            </InlineField>
            {dashboardUid && panels.length > 0 && (
              <InlineField label="Panel">
                <Combobox
                  width={22}
                  options={[{ label: 'First Panel', value: 'all' }, ...panels.map((p) => ({ label: `#${p.id} ${p.title}`, value: String(p.id) }))]}
                  value={panelId}
                  onChange={(opt) => setPanelId(opt?.value || 'all')}
                />
              </InlineField>
            )}
            <InlineField label="Env / NS / Pod">
              <Stack direction="row" gap={0.5}>
                <Input width={12} value={environment} onChange={(e) => setEnvironment(e.currentTarget.value)} placeholder="env" />
                <Input width={12} value={namespace} onChange={(e) => setNamespace(e.currentTarget.value)} placeholder="namespace" />
                <Input width={14} value={pod} onChange={(e) => setPod(e.currentTarget.value)} placeholder="pod" />
              </Stack>
            </InlineField>
            <InlineField label="Service Field Mapping (Metric ↔ Log)">
              <Stack direction="row" gap={0.5}>
                <Input
                  width={14}
                  value={metricServiceField}
                  onChange={(e) => setMetricServiceField(e.currentTarget.value)}
                  placeholder="metric: service"
                />
                <Input
                  width={16}
                  value={logServiceField}
                  onChange={(e) => setLogServiceField(e.currentTarget.value)}
                  placeholder="log: service.name / app"
                />
              </Stack>
            </InlineField>
          </InlineFieldRow>

          {mode === 'advanced' && (
            <InlineFieldRow>
              <InlineField label="Custom PromQL" grow>
                <Input width={42} value={customPromql} onChange={(e) => setCustomPromql(e.currentTarget.value)} placeholder="rate(http_requests_total[5m])" />
              </InlineField>
              <InlineField label="Custom LogQL" grow>
                <Input width={42} value={customLogql} onChange={(e) => setCustomLogql(e.currentTarget.value)} placeholder='{job=~".+"} |~ "(?i)error|exception"' />
              </InlineField>
            </InlineFieldRow>
          )}

          <InlineFieldRow>
            <InlineField label="Statistical Method">
              <Combobox
                width={26}
                options={[
                  { label: 'Cross-Correlation + Time Lag', value: 'cross_correlation_lag' },
                  { label: 'Pearson Linear Coefficient (r)', value: 'pearson' },
                  { label: 'Spearman Rank Correlation (ρ)', value: 'spearman' },
                  { label: 'Event Coincidence Analysis', value: 'event_coincidence' },
                ]}
                value={statMethod}
                onChange={(opt) => setStatMethod((opt?.value as CorrelationAlgorithmName) || 'cross_correlation_lag')}
              />
            </InlineField>
            <InlineField label="Lag Tolerance (s)">
              <Input width={10} type="number" value={toleranceSec} onChange={(e) => setToleranceSec(e.currentTarget.value)} />
            </InlineField>
            <InlineField label="Auto Refresh">
              <Combobox
                width={12}
                options={[
                  { label: 'Off', value: '0' },
                  { label: '30s', value: '30' },
                  { label: '60s', value: '60' },
                ]}
                value={String(refreshSec)}
                onChange={(opt) => setRefreshSec(Number(opt?.value || 0))}
              />
            </InlineField>
            <Button icon="link" onClick={() => void runAnalysis()} disabled={running}>
              {running ? 'Correlating Signals...' : 'Analyze Logs + Metrics'}
            </Button>
            {running && (
              <Button
                variant="destructive"
                icon="times"
                onClick={() => {
                  abortRef.current?.abort();
                  cancel();
                  setRunning(false);
                }}
              >
                Cancel
              </Button>
            )}
          </InlineFieldRow>

          {discoveredServices.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <span className={s.muted}>Discovered Services (click to target): </span>
              <Stack direction="row" gap={0.5} wrap>
                {discoveredServices.slice(0, 10).map((sv) => (
                  <Button key={sv} size="sm" variant={service === sv ? 'primary' : 'secondary'} onClick={() => setService(sv)}>
                    {sv}
                  </Button>
                ))}
              </Stack>
            </div>
          )}
        </div>

        {error && (
          <Alert title="Correlation Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Collecting metrics, logs, baselines, statistical lag coefficients, and evidence...</span>
          </Stack>
        )}

        {result && (
          <>
            {result.ambiguousCandidates.length > 1 && !service && (
              <Alert title="Multiple Services Discovered — Narrow Service Selection for Higher Precision" severity="warning">
                Detected multiple active services ({result.ambiguousCandidates.join(', ')}). Click one of the discovered service buttons above and re-run &quot;Analyze Logs + Metrics&quot;.
              </Alert>
            )}

            <div className={s.card} style={{ padding: '10px 14px' }}>
              <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                <Stack direction="row" gap={1} wrap>
                  <Badge text={`Service: ${result.serviceResolved}`} color="blue" />
                  <Badge text={`Freshness: ${result.collectionMetadata.freshnessStatus}`} color={result.collectionMetadata.freshnessStatus === 'fresh' ? 'green' : 'orange'} />
                  <Badge text={`Duration: ${result.queryDurationMs}ms`} color="blue" />
                  <Badge text={`Correlated Pairs: ${result.rows.length}`} color="purple" />
                </Stack>
                {result.collectionMetadata.missingSignals.length > 0 && (
                  <span className={s.muted}>Missing/Partial: {result.collectionMetadata.missingSignals.join('; ')}</span>
                )}
              </Stack>
            </div>

            <SynchronizedTimelineView
              timeline={result.timeline}
              metricLabel={result.metricQueryUsed}
              onSelectBucket={(b) => {
                if (b.matchedLogSignatures.length > 0) {
                  setTableSearch(b.matchedLogSignatures[0].slice(0, 24));
                }
              }}
            />

            <div className={s.card}>
              <div className={s.cardHeader}>
                <h4 style={{ margin: 0 }}>Deployment Regression & Structured Statistical Relationship</h4>
                <Badge
                  text={result.deploymentRegression.assessment.replace(/_/g, ' ')}
                  color={result.deploymentRegression.assessment === 'supported_regression_hypothesis' ? 'red' : 'blue'}
                />
              </div>
              <p style={{ marginTop: 0 }}>{result.deploymentRegression.explanation}</p>
            </div>

            <div className={s.card}>
              <div className={s.cardHeader}>
                <h4 style={{ margin: 0 }}>Correlation Results Table ({filteredRows.length})</h4>
                <InlineFieldRow>
                  <InlineField label="Strength">
                    <Combobox
                      width={16}
                      options={[
                        { label: 'All Strengths', value: 'all' },
                        { label: 'Strong', value: 'strong' },
                        { label: 'Moderate', value: 'moderate' },
                        { label: 'Weak', value: 'weak' },
                      ]}
                      value={strengthFilter}
                      onChange={(opt) => setStrengthFilter((opt?.value as 'all' | 'strong' | 'moderate' | 'weak') || 'all')}
                    />
                  </InlineField>
                  <InlineField label="Filter">
                    <Input width={24} value={tableSearch} onChange={(e) => setTableSearch(e.currentTarget.value)} placeholder="Service, error signature..." />
                  </InlineField>
                </InlineFieldRow>
              </div>

              {filteredRows.length === 0 ? (
                <p className={s.muted}>No correlated log + metric rows matched the current telemetry window or filters.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', borderBottom: '1px solid rgba(128,128,128,0.35)' }}>
                        <th style={{ padding: 6 }}>ID</th>
                        <th style={{ padding: 6 }}>Service</th>
                        <th style={{ padding: 6 }}>Log Signature</th>
                        <th style={{ padding: 6 }}>Metric (Cur / Base)</th>
                        <th style={{ padding: 6 }}>Log Freq (Cur / Base)</th>
                        <th style={{ padding: 6 }}>Strength & Lag</th>
                        <th style={{ padding: 6 }}>Quality</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => (
                        <tr
                          key={row.correlationId}
                          onClick={() => setSelectedRow(row)}
                          style={{
                            cursor: 'pointer',
                            borderBottom: '1px solid rgba(128,128,128,0.2)',
                            background: selectedRow?.correlationId === row.correlationId ? 'rgba(87,148,242,0.12)' : 'transparent',
                          }}
                        >
                          <td style={{ padding: 6 }}><code>{row.correlationId}</code></td>
                          <td style={{ padding: 6 }}><strong>{row.service}</strong></td>
                          <td style={{ padding: 6 }}><code>{row.logSignature.slice(0, 75)}</code></td>
                          <td style={{ padding: 6 }}>
                            {row.currentMetricValue ?? 'N/A'} / {row.metricBaseline ?? 'N/A'}
                            {row.metricDeviationPercent !== null ? ` (${row.metricDeviationPercent > 0 ? '+' : ''}${row.metricDeviationPercent}%)` : ''}
                          </td>
                          <td style={{ padding: 6 }}>{row.currentLogFrequency} / {row.logBaselineFrequency ?? 'N/A'}</td>
                          <td style={{ padding: 6 }}>
                            <Badge text={row.correlationStrength.toUpperCase()} color={row.correlationStrength === 'strong' ? 'red' : row.correlationStrength === 'moderate' ? 'orange' : 'purple'} />{' '}
                            <span className={s.muted}>{row.probableRelationship}</span>
                          </td>
                          <td style={{ padding: 6 }}><Badge text={row.evidenceQuality} color={row.evidenceQuality === 'complete' ? 'green' : 'orange'} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {selectedRow && (
                <div className={s.codeBox} style={{ marginTop: 12 }}>
                  <strong>Selected Correlation Detail ({selectedRow.correlationId}):</strong> Method={selectedRow.statistics.method} ·
                  Samples={selectedRow.statistics.sampleCount} · Interval={selectedRow.statistics.samplingIntervalSec}s ·
                  Lag={selectedRow.statistics.timeLagSec}s · r={selectedRow.statistics.coefficient ?? 'N/A'} ·
                  Missing={selectedRow.statistics.missingDataPercent}%
                  <br />
                  <span>{selectedRow.statistics.causalDisclaimer}</span>
                  {selectedRow.statistics.limitations.length > 0 && (
                    <div>Limitations: {selectedRow.statistics.limitations.join(' ')}</div>
                  )}
                </div>
              )}
            </div>

            <DiagnosticResultView
              streamProgress={streamState}
              onSaveReport={() => void handleSave()}
              reportSavedMessage={saveMessage}
              llmAvailable={Boolean(status.llm?.enabled && status.llm?.ok)}
              redactionPolicy={redactionPolicy}
              modelTier={settings?.preferredModel ?? 'base'}
            />

            <EvidenceDrawerView records={result.evidenceRecords} />
          </>
        )}
      </div>
    </PluginPage>
  );
};
