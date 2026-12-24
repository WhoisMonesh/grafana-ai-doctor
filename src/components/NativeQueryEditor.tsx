import React, { useEffect, useId, useState } from 'react';
import { DataSourceApi } from '@grafana/data';
import { DataQuery } from '@grafana/schema';
import { getDataSourceSrv } from '@grafana/runtime';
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
  TextArea,
  useStyles2,
} from '@grafana/ui';
import { defaultDataSourceQueryService } from '../services/datasource/dataSourceQueryService';
import { validateQueryInBackend } from '../services/grafana/grafanaApi';
import { getDoctorSharedStyles } from '../styles/theme';
import {
  DiscoveredDataSource,
  DiscoveredSchemaHints,
  NativeQueryEditorOptions,
  NormalizedQueryResponse,
  QueryLanguage,
  SavedQueryRecord,
  TelemetryCapability,
} from '../types';

interface NativeQueryEditorProps {
  datasource?: DiscoveredDataSource;
  capability: TelemetryCapability;
  from: string;
  to: string;
  initialExpression?: string;
  onExpressionChange?: (expr: string, options: NativeQueryEditorOptions) => void;
  onQueryResult?: (result: NormalizedQueryResponse) => void;
}

export const NativeQueryEditor: React.FC<NativeQueryEditorProps> = ({
  datasource,
  capability,
  from,
  to,
  initialExpression = '',
  onExpressionChange,
  onQueryResult,
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const dsType = datasource?.type || '';
  const dsUid = datasource?.uid || '';

  const [runtimeDs, setRuntimeDs] = useState<DataSourceApi | null>(null);
  const [useGrafanaPluginEditor, setUseGrafanaPluginEditor] = useState(false);
  const [nativeTarget, setNativeTarget] = useState<DataQuery>({ refId: 'NQ' });

  const [language, setLanguage] = useState<QueryLanguage>('native');
  const [draftExpr, setDraftExpr] = useState<string | null>(null);
  const expression = draftExpr ?? initialExpression;
  const setExpression = (updater: string | ((prev: string) => string)) => {
    setDraftExpr((prev) => (typeof updater === 'function' ? updater(prev ?? initialExpression) : updater));
  };
  const [schema, setSchema] = useState<DiscoveredSchemaHints>({
    metrics: [],
    labelsOrFields: [],
    indicesOrNamespaces: [],
    services: [],
  });

  // Provider-specific structured options
  const [indexPattern, setIndexPattern] = useState('');
  const [timeField, setTimeField] = useState('@timestamp');
  const [messageField, setMessageField] = useState('Body.value');
  const [severityField, setSeverityField] = useState('SeverityText');
  const [serviceField, setServiceField] = useState('service.name');
  const [aggregation, setAggregation] = useState<NativeQueryEditorOptions['aggregation']>('date_histogram');
  const [metricField, setMetricField] = useState('');
  const [namespace, setNamespace] = useState('AWS/EC2');
  const [metricName, setMetricName] = useState('CPUUtilization');
  const [dimensions, setDimensions] = useState('');
  const [region, setRegion] = useState('default');
  const [logGroup, setLogGroup] = useState('');

  const [running, setRunning] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationMsg, setValidationMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastResult, setLastResult] = useState<NormalizedQueryResponse | null>(null);
  const [history, setHistory] = useState<SavedQueryRecord[]>(() => defaultDataSourceQueryService.getQueryHistory());
  const [savedQueries, setSavedQueries] = useState<SavedQueryRecord[]>(() =>
    defaultDataSourceQueryService.getSavedQueries()
  );
  const [saveName, setSaveName] = useState('');
  const requestKey = useId();

  useEffect(() => {
    if (!datasource) {
      return;
    }
    let active = true;
    void Promise.all([
      getDataSourceSrv()
        .get(datasource.uid)
        .catch(() => null),
      defaultDataSourceQueryService.discoverSchema(datasource.uid, datasource.type, from, to).catch(() => ({
        metrics: [],
        labelsOrFields: [],
        indicesOrNamespaces: [],
        services: [],
      })),
    ]).then(([dsApi, hints]) => {
      if (!active) {
        return;
      }
      setRuntimeDs(dsApi);
      setSchema(hints);
      const capLang = datasource.capabilities[capability]?.languages?.[0];
      setLanguage(capLang || datasource.supportedLanguages[0] || 'native');
      setTimeField(datasource.safeConfigHints?.timeField || '@timestamp');
      setIndexPattern(datasource.safeConfigHints?.database || datasource.safeConfigHints?.index || '');
      setRegion(datasource.safeConfigHints?.defaultRegion || 'default');
    });
    return () => {
      active = false;
    };
  }, [capability, datasource, from, to]);

  const currentEditorOptions: NativeQueryEditorOptions = {
    capability,
    language,
    expression,
    indexPattern,
    timeField,
    messageField,
    severityField,
    serviceField,
    aggregation,
    metricField,
    namespace,
    metricName,
    dimensions,
    region,
    logGroup,
    rawTarget: useGrafanaPluginEditor ? (nativeTarget as unknown as Record<string, unknown>) : undefined,
  };

  useEffect(() => {
    onExpressionChange?.(expression, currentEditorOptions);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expression, language, aggregation, metricField, timeField, indexPattern, namespace, metricName]);

  if (!datasource) {
    return (
      <Alert title="No Data Source Selected" severity="info">
        Select a compatible data source to open its capability-aware Query Editor.
      </Alert>
    );
  }

  const isProm = /prometheus|mimir|victoriametrics/i.test(dsType);
  const isOpenSearch = /opensearch|elastic/i.test(dsType);
  const isLoki = /loki/i.test(dsType);
  const isCloudWatch = /cloudwatch/i.test(dsType);

  const availableLanguages =
    datasource.capabilities[capability]?.languages.length > 0
      ? datasource.capabilities[capability].languages
      : datasource.supportedLanguages.length > 0
        ? datasource.supportedLanguages
        : (['native'] as QueryLanguage[]);

  const handleRun = async () => {
    setRunning(true);
    setValidationMsg(null);
    try {
      const res = await defaultDataSourceQueryService.executeQuery(
        {
          datasourceUid: dsUid,
          datasourceType: dsType,
          capability,
          language,
          expression,
          from,
          to,
          editorOptions: currentEditorOptions,
          rawTarget: useGrafanaPluginEditor ? (nativeTarget as unknown as Record<string, unknown>) : undefined,
        },
        requestKey
      );
      setLastResult(res);
      setHistory(defaultDataSourceQueryService.getQueryHistory());
      onQueryResult?.(res);
    } finally {
      setRunning(false);
    }
  };

  const handleCancel = () => {
    defaultDataSourceQueryService.cancelQuery(requestKey);
    setRunning(false);
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const guard = defaultDataSourceQueryService.validateReadOnlyAndDialect(dsType, capability, language, expression);
      if (!guard.valid) {
        setValidationMsg({ ok: false, text: guard.error || 'Invalid query.' });
        return;
      }
      const backendRes = await validateQueryInBackend(language, expression);
      if (!backendRes) {
        setValidationMsg({ ok: true, text: `Read-only dialect check passed (${language}).` });
        return;
      }
      if (!backendRes.valid) {
        setValidationMsg({
          ok: false,
          text: backendRes.findings.map((f) => `[${f.code}] ${f.message}`).join(' · '),
        });
      } else if (backendRes.findings.length > 0) {
        setValidationMsg({
          ok: true,
          text: `Valid (${language}) with notes: ${backendRes.findings.map((f) => f.message).join(' · ')}`,
        });
      } else {
        setValidationMsg({ ok: true, text: `Query validated cleanly (${language}).` });
      }
    } finally {
      setValidating(false);
    }
  };

  const handleSave = () => {
    if (!expression.trim()) {
      return;
    }
    const next = defaultDataSourceQueryService.saveQuery({
      name: saveName.trim() || `${datasource.name}: ${expression.slice(0, 32)}`,
      datasourceUid: dsUid,
      datasourceType: dsType,
      capability,
      language,
      expression,
      editorOptions: currentEditorOptions,
    });
    setSavedQueries(next);
    setSaveName('');
  };

  const NativePluginQueryEditor = runtimeDs?.components?.QueryEditor;

  return (
    <div className={s.card} data-testid="native-query-editor">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>
            Native Query Editor — {datasource.name} ({dsType})
          </h4>
          <span className={s.muted}>
            Capability: <code>{capability}</code> · Adapter: <code>{datasource.adapterId}</code>
          </span>
        </div>
        <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
          {NativePluginQueryEditor && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setUseGrafanaPluginEditor((v) => !v)}
            >
              {useGrafanaPluginEditor ? 'Switch to AI Doctor Builder' : 'Use Grafana Plugin QueryEditor'}
            </Button>
          )}
          <Badge text={`Dialect: ${language}`} color="blue" />
        </Stack>
      </div>

      {useGrafanaPluginEditor && NativePluginQueryEditor && runtimeDs ? (
        <div style={{ marginBottom: 12 }}>
          <NativePluginQueryEditor
            datasource={runtimeDs}
            query={nativeTarget as never}
            onChange={(nextQ) => setNativeTarget(nextQ as DataQuery)}
            onRunQuery={() => void handleRun()}
          />
        </div>
      ) : (
        <Stack direction="column" gap={1}>
          <InlineFieldRow>
            <InlineField label="Query Language">
              <Combobox
                width={20}
                options={availableLanguages.map((l) => ({ label: l.toUpperCase(), value: l }))}
                value={language}
                onChange={(opt) => opt?.value && setLanguage(opt.value as QueryLanguage)}
              />
            </InlineField>

            {isProm && schema.metrics.length > 0 && (
              <InlineField label="Metric Browser">
                <Combobox
                  width={34}
                  options={schema.metrics.map((m) => ({ label: m, value: m }))}
                  value={null}
                  placeholder="Insert metric name..."
                  onChange={(opt) => {
                    if (opt?.value) {
                      setExpression((prev) => (prev.trim() ? `${prev} # ${opt.value}` : String(opt.value)));
                    }
                  }}
                />
              </InlineField>
            )}

            {(isProm || isLoki) && schema.labelsOrFields.length > 0 && (
              <InlineField label="Label Browser">
                <Combobox
                  width={22}
                  options={schema.labelsOrFields.map((l) => ({ label: l, value: l }))}
                  value={null}
                  placeholder="Insert label..."
                  onChange={(opt) => {
                    if (opt?.value) {
                      const snippet = `{${opt.value}=~".+"}`;
                      setExpression((prev) => (prev.trim() ? prev : snippet));
                    }
                  }}
                />
              </InlineField>
            )}
          </InlineFieldRow>

          {isOpenSearch && (
            <InlineFieldRow>
              <InlineField label="Index Pattern">
                <Combobox
                  width={24}
                  createCustomValue
                  options={schema.indicesOrNamespaces.map((idx) => ({ label: idx, value: idx }))}
                  value={indexPattern || null}
                  placeholder="logs-*, otel-*"
                  onChange={(opt) => setIndexPattern(opt?.value || '')}
                />
              </InlineField>
              <InlineField label="Timestamp Field">
                <Input width={16} value={timeField} onChange={(e) => setTimeField(e.currentTarget.value)} />
              </InlineField>
              <InlineField label="Message Field">
                <Input width={16} value={messageField} onChange={(e) => setMessageField(e.currentTarget.value)} />
              </InlineField>
              <InlineField label="Severity Field">
                <Input width={16} value={severityField} onChange={(e) => setSeverityField(e.currentTarget.value)} />
              </InlineField>
              <InlineField label="Service Field">
                <Input width={16} value={serviceField} onChange={(e) => setServiceField(e.currentTarget.value)} />
              </InlineField>
              {capability === 'metrics' && (
                <>
                  <InlineField label="Aggregation">
                    <Combobox
                      width={18}
                      options={[
                        { label: 'Date Histogram + Count', value: 'date_histogram' },
                        { label: 'Average', value: 'avg' },
                        { label: 'Max', value: 'max' },
                        { label: 'Min', value: 'min' },
                        { label: 'Percentiles', value: 'percentiles' },
                        { label: 'Terms Breakdown', value: 'terms' },
                        { label: 'Count', value: 'count' },
                      ]}
                      value={aggregation || 'date_histogram'}
                      onChange={(opt) =>
                        setAggregation((opt?.value as NativeQueryEditorOptions['aggregation']) || 'date_histogram')
                      }
                    />
                  </InlineField>
                  <InlineField label="Metric Field">
                    <Combobox
                      width={24}
                      createCustomValue
                      options={schema.metrics.map((m) => ({ label: m, value: m }))}
                      value={metricField || null}
                      placeholder="Numeric field"
                      onChange={(opt) => setMetricField(opt?.value || '')}
                    />
                  </InlineField>
                </>
              )}
            </InlineFieldRow>
          )}

          {isCloudWatch && (
            <InlineFieldRow>
              <InlineField label="Region">
                <Input width={14} value={region} onChange={(e) => setRegion(e.currentTarget.value)} />
              </InlineField>
              {capability === 'logs' ? (
                <InlineField label="Log Group">
                  <Input
                    width={28}
                    value={logGroup}
                    onChange={(e) => setLogGroup(e.currentTarget.value)}
                    placeholder="/aws/lambda/my-service"
                  />
                </InlineField>
              ) : (
                <>
                  <InlineField label="Namespace">
                    <Input width={18} value={namespace} onChange={(e) => setNamespace(e.currentTarget.value)} />
                  </InlineField>
                  <InlineField label="Metric Name">
                    <Input width={20} value={metricName} onChange={(e) => setMetricName(e.currentTarget.value)} />
                  </InlineField>
                  <InlineField label="Dimensions">
                    <Input
                      width={24}
                      value={dimensions}
                      onChange={(e) => setDimensions(e.currentTarget.value)}
                      placeholder="InstanceId=i-123"
                    />
                  </InlineField>
                </>
              )}
            </InlineFieldRow>
          )}

          <TextArea
            rows={3}
            value={expression}
            onChange={(e) => setExpression(e.currentTarget.value)}
            placeholder={
              isProm
                ? 'e.g. rate(http_requests_total[5m])'
                : isOpenSearch
                  ? language === 'ppl'
                    ? 'source = logs-* | where SeverityText = "ERROR" | stats count() by span(@timestamp, 1m)'
                    : 'SeverityText:ERROR OR status:[500 TO 599]'
                  : isLoki
                    ? '{app=~".+"} |= "error"'
                    : 'Enter provider-native read-only query...'
            }
          />
        </Stack>
      )}

      <InlineFieldRow style={{ marginTop: 10 }}>
        <Button icon="play" onClick={() => void handleRun()} disabled={running} data-testid="native-editor-run-btn">
          {running ? 'Running Query...' : 'Run Query'}
        </Button>
        {running && (
          <Button variant="destructive" icon="times" onClick={handleCancel}>
            Cancel Query
          </Button>
        )}
        <Button variant="secondary" icon="check" onClick={() => void handleValidate()} disabled={validating}>
          {validating ? 'Validating...' : 'Validate Query'}
        </Button>
        <InlineField label="Save As">
          <Input
            width={22}
            value={saveName}
            onChange={(e) => setSaveName(e.currentTarget.value)}
            placeholder="Saved query name"
          />
        </InlineField>
        <Button size="sm" variant="secondary" icon="save" onClick={handleSave} disabled={!expression.trim()}>
          Save Query
        </Button>
      </InlineFieldRow>

      {running && (
        <div style={{ marginTop: 8 }}>
          <Stack direction="row" gap={1} alignItems="center">
            <Spinner size={14} />
            <span>Executing read-only query against {datasource.name}...</span>
          </Stack>
        </div>
      )}

      {validationMsg && (
        <Alert
          title="Query Validation"
          severity={validationMsg.ok ? 'success' : 'error'}
          style={{ marginTop: 10 }}
        >
          {validationMsg.text}
        </Alert>
      )}

      {lastResult && (
        <div style={{ marginTop: 12 }}>
          <div style={{ marginBottom: 8 }}>
            <Stack direction="row" gap={1} alignItems="center" wrap="wrap">
              <Badge
                text={`Status: ${lastResult.status.toUpperCase()}`}
                color={lastResult.status === 'ok' ? 'green' : lastResult.status === 'empty' ? 'orange' : 'red'}
              />
              <Badge text={`Duration: ${lastResult.durationMs}ms`} color="blue" />
              <Badge text={`Rows: ${lastResult.totalRows}`} color="purple" />
              <Badge text={`Series: ${lastResult.numericSeriesCount}`} color="orange" />
            </Stack>
          </div>
          {lastResult.errors.length > 0 && (
            <Alert title="Query Error" severity="error">
              {lastResult.errors.join(' | ')}
            </Alert>
          )}
          {lastResult.logLines.length > 0 && (
            <pre className={s.codeBox}>
              {lastResult.logLines
                .slice(0, 12)
                .map((l) => `[${l.timestamp}] ${l.level || ''} ${l.line}`)
                .join('\n')}
            </pre>
          )}
        </div>
      )}

      {(history.length > 0 || savedQueries.length > 0) && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            Query History ({history.length}) & Saved Queries ({savedQueries.length})
          </summary>
          <div className={s.grid2} style={{ marginTop: 8 }}>
            <div>
              <strong>Saved Queries</strong>
              <ul className={s.listReset}>
                {savedQueries.slice(0, 8).map((sq) => (
                  <li key={sq.id} style={{ marginBottom: 4 }}>
                    <Button size="sm" variant="secondary" onClick={() => setExpression(sq.expression)}>
                      Load
                    </Button>{' '}
                    <code>{sq.name}</code> ({sq.language})
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <strong>Recent Query History</strong>
              <ul className={s.listReset}>
                {history.slice(0, 8).map((hq) => (
                  <li key={hq.id} style={{ marginBottom: 4 }}>
                    <Button size="sm" variant="secondary" onClick={() => setExpression(hq.expression)}>
                      Reuse
                    </Button>{' '}
                    <code>{hq.expression.slice(0, 64)}</code>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </details>
      )}
    </div>
  );
};
