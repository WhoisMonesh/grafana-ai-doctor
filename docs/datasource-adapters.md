# Grafana AI Doctor — Universal Data Source Adapters & Capabilities Guide

Grafana AI Doctor discovers configured data sources dynamically using Grafana's supported runtime APIs (`getDataSourceSrv().getList()`, `getDataSourceSrv().getInstanceSettings()`, `getDataSourceSrv().get()`) and RBAC-scoped metadata without hardcoding display names or restricting multi-capability providers to a single telemetry column.

---

## 1. Layered Capability Detection Model

Each discovered data source is uniquely keyed by its Grafana **UID** and evaluated across eight capabilities:
`metrics`, `logs`, `traces`, `profiles`, `sql`, `events`, `annotations`, `alerts`.

Detection runs in six layers:

1. **Plugin Metadata**: Inspects `DataSourcePluginMeta` (`metrics`, `logs`, `tracing`, `annotations`, `alerting`, `category`).
2. **Runtime Interfaces**: Checks live `DataSourceApi` methods when available (`query`, `testDatasource`, `components.QueryEditor`, `annotations`, `metricFindQuery`, `languageProvider`).
3. **Provider Adapter Registry**: Matches installed plugin types via `ProviderAdapterRegistry.resolveAdapter()`.
4. **Provider Schemas & Hints**: Checks non-secret structural metadata (`jsonData.database`, `jsonData.index`, `jsonData.timeField`) without ever touching `secureJsonData`.
5. **Bounded Connection / Query Validation**: Separates transient `connection_error` and `permission_denied` (401/403) states from true `unsupported` capabilities.
6. **Manual Capability Overrides**: Users and admins can explicitly toggle any capability on **AI Doctor → Data Sources** (persisted per Grafana org ID cleanly without modifying Grafana data source credentials).

---

## 2. Built-in Provider Capability Matrix

| Provider Plugin | Metrics | Logs | Traces | SQL / Other | Native Query Languages |
|---|---|---|---|---|---|
| **Prometheus / Mimir / VictoriaMetrics** | Supported | Unsupported | Unsupported | Annotations, Alerts | PromQL |
| **OpenSearch** (`grafana-opensearch-datasource`) | Supported (numeric aggs, `date_histogram`, PPL) | Supported | Unknown (Supported when trace index detected/manual) | Annotations, Alerts | Lucene, Query DSL, PPL |
| **Elasticsearch** | Supported (numeric aggs) | Supported | Optional (`meta.tracing`) | Annotations | Lucene, Query DSL |
| **Grafana Loki** | Supported (`rate`, `count_over_time`) | Supported | Unsupported | Annotations, Alerts | LogQL |
| **AWS CloudWatch** | Supported (Metrics & Metrics Insights) | Supported (Logs Insights) | Unsupported | Annotations, Alerts | Native, SQL, Logs Insights |
| **Grafana Tempo / Jaeger / Zipkin** | Supported (Tempo TraceQL metrics) | Unsupported | Supported | Annotations | TraceQL, Native |
| **InfluxDB** | Supported | Unknown | Unsupported | Annotations, Alerts | InfluxQL, Flux |
| **Datadog** | Supported | Supported (per plugin) | Optional | Events, Annotations | Datadog Query |
| **SQL / ClickHouse / Postgres / MySQL / MSSQL** | Supported (time-series SQL) | Supported on ClickHouse / `meta.logs` | Optional | SQL (`SELECT`), Annotations | SQL (Read-Only Guarded) |
| **Continuous Profilers** (Pyroscope / Parca) | Supported | Unsupported | Unsupported | Profiles | Native Label Selectors |
| **Any Unknown / Custom Plugin** | Metadata / Runtime | Metadata / Runtime | Metadata / Runtime | Generic `query()` & `QueryEditor` | Native |

---

## 3. Writing & Registering a Custom Data Source Adapter

New plugins do **not** require modifying AI Doctor's UI pages. Implement `DataSourceAdapter` and register it with `defaultProviderAdapterRegistry.registerAdapter(...)`:

```ts
import {
  DataSourceAdapter,
  defaultProviderAdapterRegistry,
} from './services/datasource/adapters';

export const CustomObservabilityAdapter: DataSourceAdapter = {
  id: 'custom-vendor-adapter',
  name: 'Custom Vendor Telemetry Adapter',
  priority: 95,
  supportedLanguages: ['sql', 'native'],
  matches: (ctx) => ctx.type === 'vendor-custom-datasource',
  detectCapabilities: () => ({
    metrics: {
      capability: 'metrics',
      status: 'supported',
      confidence: 'high',
      source: 'adapter',
      languages: ['sql'],
      reason: 'Vendor plugin supports time-series SQL metric queries.',
    },
    logs: {
      capability: 'logs',
      status: 'supported',
      confidence: 'high',
      source: 'adapter',
      languages: ['native'],
      reason: 'Vendor plugin supports log stream search.',
    },
  }),
  buildQueryPayload: ({ refId, datasourceUid, datasourceType, expression, capability }) => ({
    refId,
    datasource: { uid: datasourceUid, type: datasourceType },
    queryType: capability === 'logs' ? 'logs' : 'timeseries',
    query: expression,
  }),
  buildValidationQuery: (cap) => (cap === 'logs' ? '*' : 'SELECT 1'),
};

defaultProviderAdapterRegistry.registerAdapter(CustomObservabilityAdapter);
```

---

## 4. Security, Privacy & Known Limitations

- **Read-Only Query Enforcement**: Both `DataSourceQueryService.validateReadOnlyAndDialect()` (frontend) and `datasource.ValidateQuery()` in [pkg/plugin/datasource/validator.go](file:///Users/whoismatrix/.gemini/antigravity/scratch/grafana-ai-doctor/pkg/plugin/datasource/validator.go) block SQL/OpenSearch mutating verbs (`DELETE`, `DROP`, `INSERT`, `UPDATE`, `_delete_by_query`, `_update_by_query`, `_bulk`).
- **Dialect Safety**: PromQL queries are rejected before execution against log-only sources (`Loki`, `OpenSearch`); LogQL is rejected against Prometheus.
- **Credential Isolation**: Discovery reads only non-secret configuration fields and preserves existing Grafana credentials, TLS, proxy auth, org boundaries, and RBAC (`getDataSourceSrv`). `secureJsonData` is never inspected or exposed to the frontend.
- **Known Limitations**: Third-party plugins that implement proprietary visual builders without `ds.components.QueryEditor` or standard `query` / `rawSql` / `expr` fields require manual capability toggle and JSON target configuration via Grafana's native query editor mode.
