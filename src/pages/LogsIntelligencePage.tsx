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
  InlineSwitch,
  Input,
  LinkButton,
  Spinner,
  Stack,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';
import {
  buildLogQueryForDatasource,
  discoverLogLabelsForDatasource,
  discoverLogLabelValuesForDatasource,
  isOpenSearchLike,
  LogFocusPreset,
  runLogsIntelligence,
} from '../features/logs-analysis/logsIntelligence';
import { useDataSourceDiscovery } from '../hooks/useDataSourceDiscovery';
import { useDiagnosticStream } from '../hooks/useDiagnosticStream';
import { useLlmAndMcpStatus } from '../hooks/useLlmAndMcpStatus';
import { saveInvestigationReport } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  AppPluginSettings,
  InvestigationReport,
  LogsAnalysisResult,
  StructuredDiagnosticOutput,
} from '../types';
import { settingsToRedactionPolicy } from '../utils/security';
import { DiagnosticResultView } from '../components/DiagnosticResultView';
import { LlmStatusBanner } from '../components/LlmStatusBanner';
import { NativeQueryEditor } from '../components/NativeQueryEditor';
import { SeverityBadge } from '../components/SeverityBadge';
import { LogTrendTimeline } from '../components/TelemetryVisuals';
import { TimeRangeSelector } from '../components/TimeRangeSelector';

interface LogsIntelligencePageProps {
  settings?: Partial<AppPluginSettings>;
}

const FOCUS_OPTIONS: Array<{ label: string; value: LogFocusPreset }> = [
  { label: 'Errors & Warnings', value: 'errors' },
  { label: 'All Log Lines', value: 'all' },
  { label: 'Disk / Storage / I/O', value: 'disk_io' },
  { label: 'OOM & Crashes', value: 'crashes_oom' },
  { label: 'Timeouts & DB', value: 'timeouts_db' },
  { label: 'Auth / 401 / 403', value: 'auth' },
];

export const LogsIntelligencePage: React.FC<LogsIntelligencePageProps> = ({ settings }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const location = useLocation();
  const redactionPolicy = settingsToRedactionPolicy(settings);
  const status = useLlmAndMcpStatus(settings?.enableMcp ?? true);
  const { state: streamState, startStream, cancel } = useDiagnosticStream();

  const { getByCapability } = useDataSourceDiscovery(settings);
  const datasources = getByCapability('logs');
  const [manualUid, setSelectedUid] = useState('');
  const [showNativeEditor, setShowNativeEditor] = useState(false);
  const [availableLabels, setAvailableLabels] = useState<string[]>([]);
  const [selectedLabel, setSelectedLabel] = useState('');
  const [labelValues, setLabelValues] = useState<string[]>([]);
  const [selectedLabelValue, setSelectedLabelValue] = useState('');
  const [focusPreset, setFocusPreset] = useState<LogFocusPreset>('errors');
  const [includeText, setIncludeText] = useState(() => new URLSearchParams(location.search).get('service') || '');
  const [excludeText, setExcludeText] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [maxLines, setMaxLines] = useState('1000');
  const [logql, setLogql] = useState('{job=~".+"} |= "error"');
  const [manualQueryEdited, setManualQueryEdited] = useState(false);
  const [fromRange, setFromRange] = useState(() => new URLSearchParams(location.search).get('from') || 'now-1h');
  const [toRange, setToRange] = useState(() => new URLSearchParams(location.search).get('to') || 'now');

  const [categoryFilter, setCategoryFilter] = useState('all');
  const [patternSearch, setPatternSearch] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LogsAnalysisResult | null>(null);
  const [copiedQuery, setCopiedQuery] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const qpDsUid = new URLSearchParams(location.search).get('dsUid') || '';
  const selectedUid =
    manualUid && datasources.some((d) => d.uid === manualUid)
      ? manualUid
      : qpDsUid && datasources.some((d) => d.uid === qpDsUid)
        ? qpDsUid
        : datasources[0]?.uid ?? '';

  useEffect(() => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    let active = true;
    void discoverLogLabelsForDatasource(ds.uid, ds.type, fromRange, toRange).then((labels) => {
      if (!active) {
        return;
      }
      setAvailableLabels(labels);
      const preferred = ['resource.service.name', 'service.name', 'service_name', 'service', 'app', 'namespace', 'k8s.namespace.name', 'job', 'container', 'host'].find((l) => labels.includes(l));
      const initialLabel = preferred || labels[0] || '';
      setSelectedLabel((prev) => (prev && labels.includes(prev) ? prev : initialLabel));
    });
    return () => {
      active = false;
    };
  }, [datasources, fromRange, selectedUid, toRange]);

  useEffect(() => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds || !selectedLabel) {
      return;
    }
    let active = true;
    void discoverLogLabelValuesForDatasource(ds.uid, ds.type, selectedLabel, fromRange, toRange).then((vals) => {
      if (active) {
        setLabelValues(vals);
        setSelectedLabelValue((prev) => (prev && vals.includes(prev) ? prev : ''));
      }
    });
    return () => {
      active = false;
    };
  }, [datasources, fromRange, selectedLabel, selectedUid, toRange]);

  const activeDs = datasources.find((d) => d.uid === selectedUid);
  const effectiveLogql = manualQueryEdited
    ? logql
    : buildLogQueryForDatasource(activeDs?.type, {
        labelName: selectedLabel || undefined,
        labelValue: selectedLabelValue || undefined,
        focusPreset,
        includeText,
        excludeText,
        useRegex,
        caseInsensitive: true,
        fallbackLabels: availableLabels,
      });

  const analyzeLogs = async (withAiDiagnosis = false) => {
    const ds = datasources.find((d) => d.uid === selectedUid);
    if (!ds) {
      return;
    }
    setRunning(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await runLogsIntelligence(ds.uid, ds.name, effectiveLogql, redactionPolicy, fromRange, toRange, {
        maxLines: Number(maxLines) || 1000,
        datasourceType: ds.type,
      });
      setResult(res);

      if (withAiDiagnosis) {
        const fallback: StructuredDiagnosticOutput = {
          executiveSummary: `Analyzed ${res.totalLinesAnalyzed} log line(s) from ${ds.name} (${res.queryUsed}). Found ${res.errorLineCount} error/warning lines grouped into ${res.clusters.length} pattern(s).`,
          overallSeverity: res.clusters.some((c) => c.severity === 'critical') ? 'critical' : res.errorLineCount > 0 ? 'high' : 'info',
          affectedResources: res.topLabels?.map((tl) => `${tl.label}=${tl.value}`) || [ds.name],
          confirmedObservations: res.clusters.slice(0, 8).map((c) => `[${c.severity.toUpperCase()} • ${c.count}x] ${c.redactedExampleLine}`),
          stronglySupportedConclusions: [],
          possibleExplanations: [],
          unknownInformation: [],
          detectedIssues: res.clusters.slice(0, 8).map((c) => ({
            id: c.fingerprint,
            title: `${c.category}: ${c.pattern.slice(0, 80)}`,
            severity: c.severity,
            affectedComponent: Object.entries(c.labels).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ') || ds.name,
            category: 'error_spike',
            evidence: [`${c.count}x (${c.firstSeen}..${c.lastSeen}): ${c.redactedExampleLine}`],
            likelyCause: `Recurring ${c.category} signature in logs.`,
            confidence: 'confirmed',
          })),
          rootCauseHypotheses: [],
          confidence: 'high',
          operationalImpact: res.errorLineCount > 0 ? `${res.errorLineCount} error/warning events observed across active streams.` : 'No active error spikes found.',
          recommendedFixes: [],
          suggestedQueries: res.suggestedQueries.map((sq) => ({
            label: sq.title,
            datasourceType: ds.type,
            query: sq.query,
            purpose: sq.purpose,
          })),
          verificationSteps: [],
          generatedBy: 'deterministic_fallback',
          generatedAt: new Date().toISOString(),
        };
        const llmReady = Boolean(status.llm?.enabled && status.llm?.ok);
        startStream(
          {
            title: `Logs Analysis: ${ds.name}`,
            taskType: 'logs',
            evidencePayload: {
              datasource: ds.name,
              queryUsed: res.queryUsed,
              window: `${fromRange}..${toRange}`,
              totalLinesAnalyzed: res.totalLinesAnalyzed,
              errorLineCount: res.errorLineCount,
              topLabels: res.topLabels,
              clusters: res.clusters.slice(0, 20),
            },
            deterministicFindings: fallback,
            modelTier: settings?.preferredModel ?? 'base',
            timeoutMs: settings?.llmTimeoutMs ?? 30000,
            maxContextTokens: settings?.maxContextTokens ?? 2000,
            redactionPolicy,
          },
          fallback,
          llmReady
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Log query execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSaveReport = async () => {
    if (!result || !streamState.structured) {
      return;
    }
    const id = `logs-${result.datasourceUid}-${Date.now().toString(36)}`;
    const report: InvestigationReport = {
      id,
      title: `Logs Intelligence: ${result.datasourceName}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: status.capabilities?.userLogin || 'current-user',
      orgId: status.capabilities?.orgId || 1,
      kind: 'logs',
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
    setSaveMessage(ok ? `Saved logs report "${id}".` : 'Failed to save logs report.');
  };

  const filteredClusters = (result?.clusters ?? []).filter((c) => {
    if (categoryFilter !== 'all' && c.category !== categoryFilter) {
      return false;
    }
    if (patternSearch.trim()) {
      const q = patternSearch.trim().toLowerCase();
      return c.pattern.toLowerCase().includes(q) || c.redactedExampleLine.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <PluginPage
      subTitle="Discover Loki & OpenSearch stream fields, cluster recurring errors (disk/OOM/DB/host/crash signatures), and run AI synthesis with redaction"
    >
      <div className={s.pageContainer} data-testid="logs-intelligence-page">

        <LlmStatusBanner
          loading={status.loading}
          llm={status.llm}
          mcp={status.mcp}
          redactionPolicy={redactionPolicy}
        />

        <div className={s.card}>
          <InlineFieldRow>
            <Button size="sm" variant="secondary" icon="edit" onClick={() => setShowNativeEditor((v) => !v)}>
              {showNativeEditor ? 'Hide Native Log Query Editor' : 'Open Native Log Query Editor'}
            </Button>
          </InlineFieldRow>
          {showNativeEditor && (
            <div style={{ marginTop: 10, marginBottom: 10 }}>
              <NativeQueryEditor
                datasource={activeDs}
                capability="logs"
                from={fromRange}
                to={toRange}
                initialExpression={logql}
                onExpressionChange={(expr) => {
                  if (expr.trim()) {
                    setLogql(expr);
                    setManualQueryEdited(true);
                  }
                }}
              />
            </div>
          )}
          <InlineFieldRow>
            <InlineField label="Log Data Source">
              <Combobox
                width={26}
                options={datasources.map((d) => ({ label: `${d.name} (${d.type})`, value: d.uid }))}
                value={selectedUid || null}
                onChange={(opt) => {
                  const val = opt?.value || '';
                  setSelectedUid(val);
                  setAvailableLabels([]);
                  setLabelValues([]);
                  setManualQueryEdited(false);
                }}
                placeholder="No Loki/log data source found"
              />
            </InlineField>
            <InlineField label="Stream Label">
              <Combobox
                width={18}
                options={[
                  { label: 'Auto', value: '' },
                  ...availableLabels.map((l) => ({ label: l, value: l })),
                ]}
                value={selectedLabel}
                onChange={(opt) => {
                  setSelectedLabel(opt?.value || '');
                  setSelectedLabelValue('');
                  setLabelValues([]);
                  setManualQueryEdited(false);
                }}
              />
            </InlineField>
            <InlineField label="Label Value">
              <Combobox
                width={22}
                options={[
                  { label: 'All values (.+)', value: '' },
                  ...labelValues.map((v) => ({ label: v, value: v })),
                ]}
                value={selectedLabelValue}
                onChange={(opt) => {
                  setSelectedLabelValue(opt?.value || '');
                  setManualQueryEdited(false);
                }}
              />
            </InlineField>
            <InlineField label="Focus Preset">
              <Combobox
                width={20}
                options={FOCUS_OPTIONS}
                value={focusPreset}
                onChange={(opt) => {
                  setFocusPreset((opt?.value as LogFocusPreset) || 'errors');
                  setManualQueryEdited(false);
                }}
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
            <InlineField label="Include Text">
              <Input
                width={20}
                value={includeText}
                placeholder="e.g. Z:, timeout, 500"
                onChange={(e) => {
                  setIncludeText(e.currentTarget.value);
                  setManualQueryEdited(false);
                }}
              />
            </InlineField>
            <InlineField label="Exclude Text">
              <Input
                width={18}
                value={excludeText}
                placeholder="e.g. healthcheck"
                onChange={(e) => {
                  setExcludeText(e.currentTarget.value);
                  setManualQueryEdited(false);
                }}
              />
            </InlineField>
            <InlineField label="Regex">
              <InlineSwitch
                value={useRegex}
                onChange={(e) => {
                  setUseRegex(e.currentTarget.checked);
                  setManualQueryEdited(false);
                }}
              />
            </InlineField>
            <InlineField label="Max Lines">
              <Combobox
                width={12}
                options={[
                  { label: '500', value: '500' },
                  { label: '1000', value: '1000' },
                  { label: '2500', value: '2500' },
                  { label: '5000', value: '5000' },
                ]}
                value={maxLines}
                onChange={(opt) => setMaxLines(opt?.value || '1000')}
              />
            </InlineField>
          </InlineFieldRow>

          <InlineFieldRow>
            <InlineField label="LogQL / Filter Query" grow>
              <Input
                width={54}
                value={effectiveLogql}
                onChange={(e) => {
                  setLogql(e.currentTarget.value);
                  setManualQueryEdited(true);
                }}
                placeholder='{service_name=~".+"} |= "error"'
              />
            </InlineField>
            {manualQueryEdited && (
              <Button size="sm" variant="secondary" onClick={() => setManualQueryEdited(false)}>
                Sync from Filters
              </Button>
            )}
            <Button icon="file-alt" onClick={() => void analyzeLogs(false)} disabled={!selectedUid || running}>
              {running ? 'Clustering...' : 'Analyze Logs'}
            </Button>
            <Button variant="primary" icon="comments-alt" onClick={() => void analyzeLogs(true)} disabled={!selectedUid || running}>
              Analyze + AI Diagnosis
            </Button>
            {streamState.status === 'streaming' && (
              <Button variant="destructive" icon="times" onClick={cancel}>
                Cancel AI
              </Button>
            )}
          </InlineFieldRow>
        </div>

        {error && (
          <Alert title="Logs Analysis Error" severity="error">
            {error}
          </Alert>
        )}

        {running && (
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner />
            <span>Fetching logs, redacting sensitive values, and clustering recurring patterns...</span>
          </Stack>
        )}

        {result && (
          <>
            <div className={s.grid4}>
              <div className={s.statCard}>
                <span className={s.muted}>Lines Analyzed</span>
                <span className={s.statValue}>{result.totalLinesAnalyzed}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Error / Warning Lines</span>
                <span className={s.statValue}>{result.errorLineCount}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Clustered Patterns</span>
                <span className={s.statValue}>{result.clusters.length}</span>
              </div>
              <div className={s.statCard}>
                <span className={s.muted}>Secrets / PII Redacted</span>
                <span className={s.statValue}>{result.redactedItemsCount}</span>
              </div>
            </div>

            {result.timeBuckets && result.timeBuckets.length > 0 && <LogTrendTimeline buckets={result.timeBuckets} />}

            {result.topLabels && result.topLabels.length > 0 && (
              <div className={s.card}>
                <div className={s.cardHeader}>
                  <h4 style={{ margin: 0 }}>Top Active Stream Labels (Click to Filter / Trace)</h4>
                  {(selectedLabelValue || includeText) && (
                    <LinkButton
                      size="sm"
                      variant="secondary"
                      icon="sitemap"
                      href={`${PLUGIN_BASE_URL}/${ROUTES.Traces}?service=${encodeURIComponent(selectedLabelValue || includeText)}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                    >
                      Inspect Traces for &quot;{selectedLabelValue || includeText}&quot;
                    </LinkButton>
                  )}
                </div>
                <Stack direction="row" gap={1} wrap="wrap">
                  {result.topLabels.map((tl) => (
                    <Button
                      key={`${tl.label}-${tl.value}`}
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setSelectedLabel(tl.label);
                        setSelectedLabelValue(tl.value);
                        setManualQueryEdited(false);
                      }}
                    >
                      {tl.label}=&quot;{tl.value}&quot; ({tl.count})
                    </Button>
                  ))}
                </Stack>
              </div>
            )}

            <div className={s.card}>
              <div className={s.cardHeader}>
                <h4 style={{ margin: 0 }}>Clustered Log Patterns ({filteredClusters.length})</h4>
                <InlineFieldRow>
                  <InlineField label="Category">
                    <Combobox
                      width={18}
                      options={[
                        { label: 'All Categories', value: 'all' },
                        { label: 'Connection Pool', value: 'connection_pool' },
                        { label: 'Disk / I/O', value: 'disk_io' },
                        { label: 'OOM', value: 'oom' },
                        { label: 'Crash', value: 'crash' },
                        { label: 'Kubernetes Pod', value: 'k8s_pod' },
                        { label: 'Timeout', value: 'timeout' },
                        { label: 'Database', value: 'database' },
                        { label: 'Auth Failure', value: 'auth_failure' },
                        { label: 'Exception / Warn', value: 'exception' },
                      ]}
                      value={categoryFilter}
                      onChange={(opt) => setCategoryFilter(opt?.value || 'all')}
                    />
                  </InlineField>
                  <InlineField label="Search Results">
                    <Input
                      width={22}
                      value={patternSearch}
                      onChange={(e) => setPatternSearch(e.currentTarget.value)}
                      placeholder="Filter patterns..."
                    />
                  </InlineField>
                </InlineFieldRow>
              </div>

              {filteredClusters.length === 0 ? (
                <p className={s.muted}>No log lines matched the selected filters in `{result.queryUsed}`.</p>
              ) : (
                <Stack direction="column" gap={1.5}>
                  {result.sampledDisclosure && (
                    <Alert title="Log Sampling Disclosure" severity="info">
                      {result.sampledDisclosure}
                    </Alert>
                  )}
                  {filteredClusters.map((c) => (
                    <div key={c.fingerprint} style={{ borderBottom: '1px solid rgba(128,128,128,0.2)', paddingBottom: 10 }}>
                      <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
                        <SeverityBadge severity={c.severity} />
                        <Badge text={c.category} color="blue" />
                        <Badge text={`${c.count} occurrences`} color="purple" />
                        {c.isNewSignature && <Badge text="NEW SIGNATURE" color="red" />}
                        {c.changePercent !== undefined && c.changePercent !== null && (
                          <Badge
                            text={`${c.changePercent > 0 ? '+' : ''}${c.changePercent}% vs baseline`}
                            color={c.changePercent > 50 ? 'red' : 'orange'}
                          />
                        )}
                        {c.service && <Badge text={`svc:${c.service}`} color="green" />}
                        {c.exceptionType && <Badge text={c.exceptionType} color="orange" />}
                        <span className={s.muted}>
                          {c.firstSeen} → {c.lastSeen}
                        </span>
                        <LinkButton
                          size="sm"
                          variant="secondary"
                          icon="link"
                          href={`${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?dsLoki=${encodeURIComponent(result.datasourceUid)}&service=${encodeURIComponent(c.service || '')}&customLogql=${encodeURIComponent(c.service ? (isOpenSearchLike(activeDs?.type) ? `resource.service.name:"${c.service}"` : `{service_name="${c.service}"}`) : result.queryUsed)}&pattern=${encodeURIComponent(c.pattern.slice(0, 60))}&from=${encodeURIComponent(fromRange)}&to=${encodeURIComponent(toRange)}`}
                        >
                          Correlate with Metrics
                        </LinkButton>
                      </Stack>
                      <div style={{ marginTop: 6 }}>
                        <strong>Pattern:</strong> <code>{c.pattern}</code>
                      </div>
                      {c.relatedTraceIds && c.relatedTraceIds.length > 0 && (
                        <div className={s.muted} style={{ marginTop: 4 }}>
                          Trace IDs: <code>{c.relatedTraceIds.join(', ')}</code>
                        </div>
                      )}
                      <pre className={s.codeBox}>{c.redactedExampleLine}</pre>
                    </div>
                  ))}
                </Stack>
              )}
            </div>

            <div className={s.card}>
              <h4 style={{ marginTop: 0 }}>Suggested LogQL Investigation Queries</h4>
              <Stack direction="column" gap={1}>
                {result.suggestedQueries.map((sq) => (
                  <div key={sq.title}>
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <span>
                        <strong>{sq.title}</strong> — <span className={s.muted}>{sq.purpose}</span>
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="copy"
                        onClick={() => {
                          void navigator.clipboard.writeText(sq.query);
                          setCopiedQuery(sq.title);
                          setTimeout(() => setCopiedQuery(null), 1500);
                        }}
                      >
                        {copiedQuery === sq.title ? 'Copied' : 'Copy'}
                      </Button>
                    </Stack>
                    <pre className={s.codeBox}>{sq.query}</pre>
                  </div>
                ))}
              </Stack>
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
