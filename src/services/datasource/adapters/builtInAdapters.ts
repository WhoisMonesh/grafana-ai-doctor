import { CapabilityDetail, NativeQueryEditorOptions, QueryLanguage, TelemetryCapability } from '../../../types';
import { DataSourceAdapter } from './types';

function detail(
  capability: TelemetryCapability,
  status: CapabilityDetail['status'],
  languages: QueryLanguage[],
  reason: string,
  confidence: CapabilityDetail['confidence'] = 'high',
  source: CapabilityDetail['source'] = 'adapter'
): CapabilityDetail {
  return { capability, status, confidence, source, languages, reason };
}

function defaultBasePayload(
  refId: string,
  datasourceUid: string,
  datasourceType: string,
  maxDataPoints?: number,
  rawTarget?: Record<string, unknown>
): Record<string, unknown> {
  return {
    ...(rawTarget || {}),
    refId,
    datasource: { uid: datasourceUid, type: datasourceType },
    ...(maxDataPoints ? { maxDataPoints } : {}),
  };
}

export const PrometheusAdapter: DataSourceAdapter = {
  id: 'prometheus-adapter',
  name: 'Prometheus / Mimir / VictoriaMetrics Adapter',
  priority: 100,
  supportedLanguages: ['promql'],
  matches: (ctx) => /prometheus|mimir|victoriametrics|cortex|thanos/i.test(ctx.type),
  detectCapabilities: (ctx) => ({
    metrics: detail('metrics', 'supported', ['promql'], `${ctx.type} supports PromQL instant & range metrics.`),
    logs: detail('logs', 'unsupported', [], `${ctx.type} is a time-series metrics store and does not store log lines by default.`),
    traces: detail('traces', 'unsupported', [], `${ctx.type} does not provide trace spans (only optional exemplars).`),
    annotations: detail('annotations', 'supported', ['promql'], 'PromQL queries can emit Grafana annotation markers.', 'medium'),
    alerts: detail('alerts', 'supported', ['promql'], 'PromQL threshold and rate alert queries supported.'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    expr: rawTarget?.expr ?? expression,
  }),
  buildValidationQuery: (cap) => (cap === 'metrics' ? 'up' : null),
};

function buildOpenSearchAggMetrics(options?: NativeQueryEditorOptions, expression?: string, maxLines = 500): Array<Record<string, unknown>> {
  const aggType = options?.aggregation || 'date_histogram';
  const metricField = options?.metricField?.trim();
  if (aggType === 'count' && !metricField) {
    return [{ id: '1', type: 'count' }];
  }
  if (aggType === 'avg' || aggType === 'max' || aggType === 'min' || aggType === 'percentiles') {
    return [
      {
        id: '1',
        type: aggType,
        ...(metricField ? { field: metricField } : {}),
      },
    ];
  }
  if (aggType === 'terms') {
    return [{ id: '1', type: 'count' }];
  }
  return expression && expression.includes('|')
    ? [{ id: '1', type: 'logs', settings: { limit: String(maxLines) } }]
    : [{ id: '1', type: 'count' }];
}

export const OpenSearchAdapter: DataSourceAdapter = {
  id: 'opensearch-adapter',
  name: 'OpenSearch Adapter',
  priority: 100,
  supportedLanguages: ['lucene', 'opensearch_dsl', 'ppl'],
  matches: (ctx) => /opensearch/i.test(ctx.type),
  detectCapabilities: (ctx) => {
    const indexHint = String(ctx.jsonData?.database || ctx.jsonData?.index || '');
    const pplEnabled = Boolean(ctx.jsonData?.pplEnabled ?? true);
    const langs: QueryLanguage[] = pplEnabled ? ['lucene', 'opensearch_dsl', 'ppl'] : ['lucene', 'opensearch_dsl'];
    const hasTraceHint = Boolean(ctx.meta?.tracing || /trace|otel-v1-apm|spans/i.test(indexHint));
    return {
      logs: detail('logs', 'supported', langs, 'OpenSearch supports full-text log search via Lucene, Query DSL, and PPL.'),
      metrics: detail(
        'metrics',
        'supported',
        langs,
        'OpenSearch supports date_histogram, numeric aggregations (avg/max/min/percentiles), and PPL stats metrics.',
        ctx.meta?.metrics === false ? 'medium' : 'high'
      ),
      traces: hasTraceHint
        ? detail('traces', 'supported', langs, 'OpenSearch trace index integration detected.', 'medium')
        : detail('traces', 'unknown', langs, 'Trace support in OpenSearch requires an OpenTelemetry Data Prepper trace index; verify or configure manually if present.', 'low'),
      annotations: detail('annotations', 'supported', langs, 'OpenSearch supports event & log annotations.'),
      alerts: detail('alerts', 'supported', langs, 'OpenSearch aggregation queries support Grafana alerting.'),
    };
  },
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, capability, expression, language, maxLines, maxDataPoints, editorOptions, rawTarget }) => {
    const payload = defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget);
    delete payload.expr;
    const isPpl = language === 'ppl' || /^\s*(?:source|search)\s+/i.test(expression);
    const isDsl = language === 'opensearch_dsl' || expression.trim().startsWith('{');
    payload.queryType = rawTarget?.queryType || (isPpl ? 'PPL' : 'lucene');
    payload.timeField = editorOptions?.timeField || rawTarget?.timeField || '@timestamp';
    payload.query = rawTarget?.query ?? (isDsl ? '*' : expression || '*');
    if (isDsl) {
      try {
        payload.rawQuery = JSON.parse(expression);
      } catch {
        payload.query = expression;
      }
    }
    if (capability === 'metrics') {
      payload.metrics = Array.isArray(rawTarget?.metrics) ? rawTarget.metrics : buildOpenSearchAggMetrics(editorOptions, expression, maxLines);
      payload.bucketAggs = Array.isArray(rawTarget?.bucketAggs)
        ? rawTarget.bucketAggs
        : [
            editorOptions?.aggregation === 'terms' && editorOptions?.serviceField
              ? { id: '2', type: 'terms', field: editorOptions.serviceField, settings: { size: '15' } }
              : { id: '2', type: 'date_histogram', field: payload.timeField, settings: { interval: 'auto' } },
          ];
    } else {
      payload.metrics = Array.isArray(rawTarget?.metrics)
        ? rawTarget.metrics
        : [{ id: '1', type: 'logs', settings: { limit: String(maxLines ?? 500) } }];
    }
    return payload;
  },
  buildValidationQuery: (cap) => (cap === 'logs' || cap === 'metrics' ? '*' : null),
};

export const ElasticsearchAdapter: DataSourceAdapter = {
  id: 'elasticsearch-adapter',
  name: 'Elasticsearch Adapter',
  priority: 95,
  supportedLanguages: ['lucene', 'opensearch_dsl'],
  matches: (ctx) => /elastic/i.test(ctx.type),
  detectCapabilities: (ctx) => ({
    logs: detail('logs', 'supported', ['lucene', 'opensearch_dsl'], 'Elasticsearch supports Lucene and DSL log queries.'),
    metrics: detail('metrics', 'supported', ['lucene', 'opensearch_dsl'], 'Elasticsearch supports numeric metric & date_histogram aggregations.', ctx.meta?.metrics ? 'high' : 'medium'),
    traces: ctx.meta?.tracing
      ? detail('traces', 'supported', ['lucene'], 'Elasticsearch APM trace plugin flag active.')
      : detail('traces', 'unsupported', [], 'Standard Elasticsearch plugin without APM traces configured.'),
    annotations: detail('annotations', 'supported', ['lucene'], 'Elasticsearch supports Grafana annotations.'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, capability, expression, maxLines, maxDataPoints, editorOptions, rawTarget }) => {
    const payload = defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget);
    delete payload.expr;
    payload.queryType = rawTarget?.queryType || 'lucene';
    payload.timeField = editorOptions?.timeField || rawTarget?.timeField || '@timestamp';
    payload.query = rawTarget?.query ?? (expression || '*');
    payload.metrics =
      rawTarget?.metrics ??
      (capability === 'metrics'
        ? buildOpenSearchAggMetrics(editorOptions, expression, maxLines)
        : [{ id: '1', type: 'logs', settings: { limit: String(maxLines ?? 500) } }]);
    if (capability === 'metrics' && !payload.bucketAggs) {
      payload.bucketAggs = [{ id: '2', type: 'date_histogram', field: payload.timeField, settings: { interval: 'auto' } }];
    }
    return payload;
  },
  buildValidationQuery: () => '*',
};

export const LokiAdapter: DataSourceAdapter = {
  id: 'loki-adapter',
  name: 'Grafana Loki Adapter',
  priority: 100,
  supportedLanguages: ['logql'],
  matches: (ctx) => /loki/i.test(ctx.type),
  detectCapabilities: () => ({
    logs: detail('logs', 'supported', ['logql'], 'Loki natively executes LogQL log stream queries.'),
    metrics: detail(
      'metrics',
      'supported',
      ['logql'],
      'Loki supports LogQL metric queries (rate, count_over_time, sum by).'
    ),
    traces: detail('traces', 'unsupported', [], 'Loki stores logs rather than trace spans (trace IDs link out via derived fields).'),
    annotations: detail('annotations', 'supported', ['logql'], 'LogQL range queries can drive dashboard annotations.'),
    alerts: detail('alerts', 'supported', ['logql'], 'LogQL metric queries support Grafana alerting rules.'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, capability, expression, maxLines, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    expr: rawTarget?.expr ?? (capability === 'metrics' && !/\b(?:rate|count_over_time|bytes_over_time|bytes_rate)\s*\(/i.test(expression) ? `sum(count_over_time(${expression.startsWith('{') ? expression : `{job=~".+"} |= "${expression.replace(/"/g, '\\"')}"`}[$__interval]))` : expression),
    queryType: rawTarget?.queryType || 'range',
    maxLines: rawTarget?.maxLines ?? maxLines ?? 1000,
    direction: rawTarget?.direction || 'backward',
  }),
  buildValidationQuery: (cap) =>
    cap === 'metrics' ? 'sum(count_over_time({job=~".+"}[5m]))' : '{job=~".+"}',
};

export const CloudWatchAdapter: DataSourceAdapter = {
  id: 'cloudwatch-adapter',
  name: 'AWS CloudWatch Adapter',
  priority: 100,
  supportedLanguages: ['cloudwatch_insights', 'sql', 'native'],
  matches: (ctx) => /cloudwatch/i.test(ctx.type),
  detectCapabilities: (ctx) => ({
    metrics: detail('metrics', 'supported', ['native', 'sql'], 'CloudWatch Metrics and Metrics Insights SQL supported.'),
    logs: detail('logs', 'supported', ['cloudwatch_insights'], 'CloudWatch Logs Insights queries supported.'),
    traces: ctx.meta?.tracing
      ? detail('traces', 'supported', ['native'], 'Tracing capability exposed by plugin metadata.')
      : detail('traces', 'unsupported', [], 'CloudWatch plugin does not query X-Ray traces directly (use X-Ray plugin).'),
    annotations: detail('annotations', 'supported', ['native'], 'CloudWatch alarms and events supported as annotations.'),
    alerts: detail('alerts', 'supported', ['native'], 'CloudWatch metric queries support Grafana alerts.'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, capability, expression, language, maxDataPoints, editorOptions, rawTarget }) => {
    const isLogs = capability === 'logs' || language === 'cloudwatch_insights';
    const base = defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget);
    if (isLogs) {
      return {
        ...base,
        queryMode: rawTarget?.queryMode || 'Logs',
        expression: rawTarget?.expression ?? expression,
        region: editorOptions?.region || rawTarget?.region || ctxSafeRegion(rawTarget),
        logGroups: editorOptions?.logGroup ? [{ name: editorOptions.logGroup, arn: editorOptions.logGroup }] : rawTarget?.logGroups,
      };
    }
    return {
      ...base,
      queryMode: rawTarget?.queryMode || 'Metrics',
      namespace: editorOptions?.namespace || rawTarget?.namespace || 'AWS/EC2',
      metricName: editorOptions?.metricName || rawTarget?.metricName || 'CPUUtilization',
      sqlExpression: language === 'sql' ? expression : rawTarget?.sqlExpression,
      expression: rawTarget?.expression ?? expression,
      region: editorOptions?.region || rawTarget?.region || 'default',
    };
  },
  buildValidationQuery: (cap) =>
    cap === 'logs' ? 'fields @timestamp, @message | sort @timestamp desc | limit 20' : 'SELECT MAX(CPUUtilization) FROM SCHEMA("AWS/EC2", InstanceId)',
};

function ctxSafeRegion(rawTarget?: Record<string, unknown>): string {
  return rawTarget?.region ? String(rawTarget.region) : 'default';
}

export const TempoAdapter: DataSourceAdapter = {
  id: 'tempo-adapter',
  name: 'Tempo / Jaeger / Zipkin Tracing Adapter',
  priority: 100,
  supportedLanguages: ['traceql', 'native'],
  matches: (ctx) => /tempo|jaeger|zipkin/i.test(ctx.type),
  detectCapabilities: (ctx) => {
    const isTempo = /tempo/i.test(ctx.type);
    return {
      traces: detail('traces', 'supported', isTempo ? ['traceql', 'native'] : ['native'], `${ctx.type} natively serves distributed traces and spans.`),
      metrics: isTempo
        ? detail('metrics', 'supported', ['traceql'], 'Tempo TraceQL metrics (rate / histogram_over_time on spans) supported when metrics-generator or TraceQL metrics is active.', 'medium')
        : detail('metrics', 'unsupported', [], `${ctx.type} does not execute general time-series metric queries.`),
      logs: detail('logs', 'unsupported', [], 'Tracing backend stores spans rather than raw log lines.'),
      annotations: detail('annotations', 'supported', ['traceql'], 'Trace search results can mark deployment/error span annotations.', 'low'),
    };
  },
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, capability, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    queryType: rawTarget?.queryType || (capability === 'metrics' ? 'traceql' : 'traceqlSearch'),
    query: rawTarget?.query ?? (expression || '{}'),
  }),
  buildValidationQuery: () => '{}',
};

export const InfluxDBAdapter: DataSourceAdapter = {
  id: 'influxdb-adapter',
  name: 'InfluxDB Adapter',
  priority: 95,
  supportedLanguages: ['influxql', 'flux'],
  matches: (ctx) => /influx/i.test(ctx.type),
  detectCapabilities: (ctx) => {
    const isFlux = String(ctx.jsonData?.version || '').toLowerCase() === 'flux';
    const langs: QueryLanguage[] = isFlux ? ['flux', 'influxql'] : ['influxql', 'flux'];
    return {
      metrics: detail('metrics', 'supported', langs, 'InfluxDB executes InfluxQL and Flux time-series metric queries.'),
      logs: detail('logs', 'unknown', langs, 'InfluxDB is primarily metrics/events; mark supported manually if querying log buckets.', 'low'),
      annotations: detail('annotations', 'supported', langs, 'InfluxDB supports event annotations.'),
      alerts: detail('alerts', 'supported', langs, 'InfluxDB supports alerting queries.'),
    };
  },
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    query: rawTarget?.query ?? expression,
  }),
};

export const DatadogAdapter: DataSourceAdapter = {
  id: 'datadog-adapter',
  name: 'Datadog Adapter',
  priority: 95,
  supportedLanguages: ['datadog', 'native'],
  matches: (ctx) => /datadog/i.test(ctx.type),
  detectCapabilities: (ctx) => ({
    metrics: detail('metrics', ctx.meta?.metrics !== false ? 'supported' : 'unsupported', ['datadog'], 'Datadog metrics explorer queries.'),
    logs: detail('logs', ctx.meta?.logs !== false ? 'supported' : 'unknown', ['datadog'], 'Datadog logs search query support.', 'medium'),
    traces: detail('traces', ctx.meta?.tracing ? 'supported' : 'unknown', ['datadog'], 'Datadog APM trace support depends on plugin version.', 'medium'),
    events: detail('events', 'supported', ['datadog'], 'Datadog monitors & event stream queries.', 'medium'),
    annotations: detail('annotations', 'supported', ['datadog'], 'Datadog events as dashboard annotations.'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    query: rawTarget?.query ?? expression,
  }),
};

export const SqlAnalyticsAdapter: DataSourceAdapter = {
  id: 'sql-analytics-adapter',
  name: 'SQL & ClickHouse Analytics Adapter',
  priority: 85,
  supportedLanguages: ['sql'],
  matches: (ctx) => /postgres|mysql|mssql|clickhouse|sqlite|bigquery|snowflake|trino|athena|redshift/i.test(ctx.type),
  detectCapabilities: (ctx) => {
    const isClickhouse = /clickhouse/i.test(ctx.type);
    return {
      sql: detail('sql', 'supported', ['sql'], `${ctx.type} natively executes read-only SQL queries.`),
      metrics: detail('metrics', 'supported', ['sql'], 'Time-bucketed SQL numeric queries return Grafana time-series frames.', 'medium'),
      logs:
        ctx.meta?.logs || isClickhouse
          ? detail('logs', 'supported', ['sql'], 'Structured log table queries supported (ClickHouse / SQL log plugin).', 'medium')
          : detail('logs', 'unknown', ['sql'], 'SQL sources can query log tables when configured manually.', 'low'),
      traces: ctx.meta?.tracing
        ? detail('traces', 'supported', ['sql'], 'SQL trace schema supported per plugin metadata.', 'medium')
        : detail('traces', 'unsupported', [], 'No default trace span schema advertised.'),
      annotations: detail('annotations', 'supported', ['sql'], 'SQL annotation queries supported.'),
    };
  },
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    rawSql: rawTarget?.rawSql ?? expression,
    sql: rawTarget?.sql ?? expression,
    format: rawTarget?.format || 'time_series',
  }),
  buildValidationQuery: () => 'SELECT 1 AS ok',
};

export const ProfilesAdapter: DataSourceAdapter = {
  id: 'profiles-adapter',
  name: 'Continuous Profiling Adapter',
  priority: 95,
  supportedLanguages: ['native'],
  matches: (ctx) => /pyroscope|parca|phlare|profile/i.test(ctx.type),
  detectCapabilities: () => ({
    profiles: detail('profiles', 'supported', ['native'], 'Continuous CPU/memory flamegraph profiling supported.'),
    metrics: detail('metrics', 'supported', ['native'], 'Profiling sample rate metrics supported.', 'medium'),
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => ({
    ...defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget),
    labelSelector: rawTarget?.labelSelector ?? (expression || '{}'),
  }),
};

export const GenericDataSourceAdapter: DataSourceAdapter = {
  id: 'generic-datasource-adapter',
  name: 'Generic Plugin Metadata & Runtime Adapter',
  priority: -100,
  supportedLanguages: ['native'],
  matches: () => true,
  detectCapabilities: (ctx) => {
    const meta = ctx.meta;
    const rt = ctx.runtimeInstance;
    const result: Partial<Record<TelemetryCapability, CapabilityDetail>> = {};
    const hasRuntimeQuery = typeof rt?.query === 'function';

    if (meta?.metrics) {
      result.metrics = detail('metrics', 'supported', ['native'], 'Plugin metadata declares metrics=true.', 'high', 'plugin_meta');
    } else if (hasRuntimeQuery && !meta?.logs && !meta?.tracing) {
      result.metrics = detail('metrics', 'unknown', ['native'], 'Runtime query() interface exists; validate or configure capability manually.', 'low', 'runtime_api');
    } else {
      result.metrics = detail('metrics', 'unknown', [], 'No metrics capability declared in plugin metadata.', 'low', 'plugin_meta');
    }

    if (meta?.logs) {
      result.logs = detail('logs', 'supported', ['native'], 'Plugin metadata declares logs=true.', 'high', 'plugin_meta');
    } else {
      result.logs = detail('logs', 'unknown', [], 'No logs capability declared in plugin metadata.', 'low', 'plugin_meta');
    }

    if (meta?.tracing) {
      result.traces = detail('traces', 'supported', ['native'], 'Plugin metadata declares tracing=true.', 'high', 'plugin_meta');
    }

    if (meta?.annotations || rt?.annotations) {
      result.annotations = detail('annotations', 'supported', ['native'], 'Annotations capability declared or exposed via runtime API.', 'medium', meta?.annotations ? 'plugin_meta' : 'runtime_api');
    }

    if (meta?.alerting) {
      result.alerts = detail('alerts', 'supported', ['native'], 'Plugin metadata declares alerting=true.', 'high', 'plugin_meta');
    }

    if (meta?.category === 'sql') {
      result.sql = detail('sql', 'supported', ['sql'], 'Plugin metadata category indicates SQL data source.', 'medium', 'plugin_meta');
    }

    return result;
  },
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, maxDataPoints, rawTarget }) => {
    const payload = defaultBasePayload(refId, datasourceUid, datasourceType, maxDataPoints, rawTarget);
    if (expression && payload.expr === undefined && payload.query === undefined && payload.rawSql === undefined) {
      payload.query = expression;
      payload.expr = expression;
    }
    return payload;
  },
};

export const BUILT_IN_ADAPTERS: DataSourceAdapter[] = [
  PrometheusAdapter,
  OpenSearchAdapter,
  ElasticsearchAdapter,
  LokiAdapter,
  CloudWatchAdapter,
  TempoAdapter,
  InfluxDBAdapter,
  DatadogAdapter,
  SqlAnalyticsAdapter,
  ProfilesAdapter,
  GenericDataSourceAdapter,
];
