# Changelog

## 2.3.0 (2026-12-25) — Dynamic Universal Data Source Integration

- **Universal Discovery, Capability Detection & Adapter Registry (`src/services/datasource/`)**: Added `DataSourceDiscoveryService`, `CapabilityDetectionService`, `DataSourceQueryService`, and `ProviderAdapterRegistry` with built-in adapters (`Prometheus`, `OpenSearch`, `Elasticsearch`, `Loki`, `CloudWatch`, `Tempo`, `InfluxDB`, `Datadog`, `SQL/ClickHouse`, `Profiles`, and `GenericDataSourceAdapter`) plus custom adapter registration via `registerAdapter()`.
- **Multi-Capability Selectors & Cross-Provider Correlation**: Removed hardcoded mutual-exclusion regex filters across Metrics Analysis, Logs Analysis, Trace Analysis, Logs + Metrics Correlation, RCA, Anomaly Detection, Live Monitor, Multi-Signal Correlation, Predictive Intelligence, and Dependency Map so multi-capability sources (e.g., OpenSearch, CloudWatch, Loki) appear in every supported role, including same-source Metrics + Logs correlation and configurable service field mappings (`service` ↔ `service.name` ↔ `app`).
- **Data Sources Manager UI & Native Query Editor (`src/pages/DataSourcesPage.tsx`, `src/components/NativeQueryEditor.tsx`)**: Added searchable Grafana data source inventory with capability/health filters, Connection Testing, Read-Only Query Validation, Manual Capability Overrides, and embedded Grafana plugin / provider-native query authoring with history and saved queries.
- **Navigation, Consent & Read-Only Guardrails**: Updated navigation to `Overview`, `Data Sources`, `Dashboard Analysis`, `Metrics Analysis`, `Logs Analysis`, `Trace Analysis`, `Logs + Metrics Correlation`, `Incident Intelligence`, `AI Root Cause Analysis`, `Anomaly Detection`, and `AI Provider Settings`; added external AI telemetry consent toggle in `AppConfig.tsx` and read-only SQL/DSL mutation blocking in `pkg/plugin/datasource/validator.go`.

## 2.2.0 (2026-12-23) — Fast LLM Execution, OpenSearch ECS & On-Prem Intelligence

- **Fast Single-Shot LLM Execution & 5k–10k Token Optimization (`llmService.ts`, `useDiagnosticStream.ts`, `dashboardSignalEnricher.ts`)**: Added priority-ranked semantic distillation (`distillTelemetryPayload`, `distillDeterministicFindings`, `extractOverflowTailDigest`) and a compact `<diagnostic_json>` output contract with `max_tokens: 2000` headroom and resilient first-token/chunk watchdogs — cutting analysis latency to ~4–6s across 5k–10k budgets with zero browser hangs or JSON truncation.
- **OpenSearch & OpenTelemetry ECS Support (`logsIntelligence.ts`, `metricsIntelligence.ts`, `tracesIntelligence.ts`, `logsMetricsEngine.ts`)**: Added full support for OpenSearch `grafana-opensearch-datasource` ECS & OTel log schemas (`Body.value`, `SeverityText`, `Attributes.*.keyword`), `hostmetrics` (`system_filesystem_*`, `system_cpu_*`, `system_memory_*`) discovery, and host/IP/mount/volume entity correlation.
- **UI & Report Polish (`reportExporter.ts`, `DiagnosticResultView.tsx`, `HealthScoreCard.tsx`, pages)**: Fixed `PDF / Print` export via isolated hidden `iframe.srcdoc`, eliminated duplicate `<PluginPage>` headings across all navigation routes, exposed live prompt token estimates after completion, and prevented `-10` Health Score badges from wrapping.

## 2.1.1 (2026-12-22)

- **Metrics Intelligence Auto-Population (`MetricsIntelligencePage.tsx`, `metricsIntelligence.ts`)**: Automatically discovers Prometheus/Mimir/VictoriaMetrics metric names (bounded `/label/__name__/values`, unbounded fallback, and `/metadata` keys), populates a searchable **Discovered Metric** Combobox immediately on data source selection, and auto-executes Golden Signals + diagnostic checks.
- **Logs + Metrics Correlation Data Source & Selector Fixes (`LogsMetricsCorrelationPage.tsx`, `logsMetricsEngine.ts`)**: Strictly separated Metrics vs Logs data source filters so metric and log sources never mix across selectors, added auto-populated **Metric Series**, **Log Stream Label**, and **Log Label Value** selectors, and replaced invalid label-only `rate({...}[5m])` PromQL generation with metric-resolved PromQL (`sum by (job, instance) (rate(<metric>{<label>}[5m]))` for counters, `avg by (job, instance) (<metric>{<label>})` for gauges) with automatic unfiltered fallback.

## 2.1.0 (2026-12-22) — Advanced Correlation Intelligence

### Highlights
- **Dedicated Navigation & Routes (`src/plugin.json`, `src/constants.ts`, `src/components/App/App.tsx`)**: Added direct top-level navigation pages for **Logs + Metrics Correlation**, **Multi-Signal Correlation**, **Service Dependency Map**, **Live Incident Monitor**, and **Predictive Intelligence**.
- **Logs + Metrics Correlation Workspace (`src/pages/LogsMetricsCorrelationPage.tsx`, `src/services/correlation/logsMetricsEngine.ts`)**: Automatic Mode (one-click metric/log discovery + service ambiguity chooser) & Advanced Query Mode (custom PromQL/LogQL, lag tolerance, statistical method selector), **Deployment Regression Detection**, **Sortable/Filterable Correlation Table**, **17-Question AI Reasoning Synthesis**, and expandable Evidence Inspector.
- **Statistical Correlation Algorithms (`src/services/correlation/statisticalCorrelation.ts`)**: Time-bucket alignment, Pearson correlation (`r`), Spearman rank (`ρ`), cross-correlation with optimal time-lag precedence, rolling correlation, event coincidence score, CUSUM change-point index, traffic-adjusted log error rate, minimum-sample/zero-variance guards, and explicit causal disclaimers.
- **Synchronized Interactive Timeline (`src/components/SynchronizedTimelineView.tsx`)**: Synchronized SVG chart showing metrics line + baseline band alongside log error histogram, anomaly shading, deployment annotations, trace markers, zoom/pan, crosshair tooltips, and clickable interval filtering.
- **Four Golden Signals & SLO Error Budget (`src/features/metrics-analysis/metricsIntelligence.ts`, `MetricsIntelligencePage.tsx`)**: Latency P95, Traffic RPS, Error Rate %, Saturation %, Error Budget Remaining %, fast/slow burn rate status, and custom mapping support.
- **Cross-Signal Deep-Link Navigation**: Added **"Correlate with Metrics"** on every Log Cluster in `LogsIntelligencePage`, **"Correlate with Logs and Metrics"** on Trace spans/dependencies in `TracesIntelligencePage`, and one-click dashboard/panel menus in `module.tsx` (`Analyze with AI Doctor`, `Correlate Logs + Metrics`, `Analyze Related Traces`, `Detect Anomalies`, `Investigate Root Cause`, `Open Incident Workspace`).
- **Live Incident Monitor, Predictive OLS Intelligence, Multi-Signal Incident Grouping & Service Map**: Added `LiveIncidentMonitorPage` (opt-in browser-session polling with Pause/Stop/Start), `PredictiveIntelligencePage` (OLS trend regression with R² quality gates & 95% prediction intervals), `MultiSignalCorrelationPage` + `groupCorrelatedIncidents`, `ServiceDependencyMapPage`, and enhanced report diffing in `IncidentReportsPage`.

## 2.0.0 (2026-12-22) — Unified Observability Intelligence Engine

### Highlights
- **Unified Metrics + Logs + Traces Correlation Engine**: Added `src/services/correlation/correlationEngine.ts`, `evidenceRegistry.ts`, and `labelNormalizer.ts` to assign sequential evidence IDs (`MET-NNN`, `LOG-NNN`, `TRC-NNN`, `ANM-NNN`, `COR-NNN`) and establish weighted direct/contextual/weak correlations with explicit causal disclaimers.
- **Real-Time Telemetry Engine**: Added `src/services/realtime/telemetryEngine.ts` with bounded concurrency (`runBounded`), in-flight request deduplication, short-lived permission-scoped caching, `AbortSignal` cancellation, sample freshness/staleness classification, and material-change fingerprinting to avoid redundant LLM calls.
- **10-Tab Unified Investigation UI & Visualizations**: Upgraded Root Cause Analysis into a 10-tab workspace (`Executive Summary`, `Root Cause`, `Metrics`, `Logs`, `Traces`, `Correlation`, `Incident Timeline`, `Service Dependencies`, `Evidence`, `Remediation`) with live auto-refresh (`Off / 15s / 30s / 60s`), `ServiceDependencyGraphView`, `IncidentTimelineView`, and searchable `EvidenceDrawerView` with Grafana Explore deep links.
- **Log Intelligence v2**: Added multiline Java/Python/Go stack-trace folding, structured JSON + logfmt extraction (`service`, `namespace`, `pod`, `exceptionType`, `errorCode`, `httpStatus`, `traceId`, `requestId`), `connection_pool` classification, equal-window baseline comparison (`baselineCount`, `changePercent`, `isNewSignature`), and explicit sampling disclosure.
- **Trace Intelligence v2**: Added interval-merging critical-path calculation, clock-skew guard, sibling retry-burst (`retry_storm`) & timeout-propagation detectors, healthy-vs-affected baseline slowdown factor, and structured diagnostic answers covering request entry, fault origin, dependencies, and upstream impact.
- **Anomaly Detection v2**: Added cumulative counter-reset suppression, EWMA trend detector, Quantile/IQR fence detector, Change-Point mean shift, variance surge ratio, stale-telemetry age check, flatline detector, and per-series anomaly deduplication.
- **Explainable Health Score & Baseline Selection v2**: Added correlated-symptom deduplication across panels, data coverage percentage, and `insufficient_data` grading so missing telemetry is never scored healthy; RCA baseline selection now evaluates both preceding and `-24h` same-time-of-day windows.
- **Validated AI Reasoning & Security Hardening**: Added strict `validateAiResponseAgainstRegistry()` rejecting fabricated/nonexistent evidence IDs; removed HTTP header auth fallback in Go `ExtractUserContext`; added PEM private-key & DB URI redaction in Go & TypeScript; added Go backend per-user sliding-window rate limiting (`429`) and regression tests covering all 20 incident scenarios.

## 1.0.5 (2026-12-18)
- Deepened RCA and deterministic saturation diagnosis with full series label preservation (`device`, `mountpoint`, `app`, `instance`), flatline 100% capacity exhaustion checks, and firing Grafana alert correlation.
- Fixed false query execution errors on working panels and added shared `TimeRangeSelector`.

## 1.0.4 (2026-12-17)
- Set `go 1.27.4` in `go.mod` for compatibility with Grafana Catalog's hosted `govulncheck` validator (`1.27.4`) while keeping `golang.org/x/net v0.64.0` and Release builds on Go `1.27.5`.

## 1.0.3 (2026-12-17)
- Replaced local filesystem persistence in `pkg/plugin/analysis/store.go` with bounded in-memory tenant-isolated storage.

## 1.0.2 (2026-12-17)
- Updated plugin ID to `shortpiranha1554-aidoctor-app`.

## 1.0.1 (2026-12-17)
- Fixed Go backend `golangci-lint` findings and set `grafanaDependency` to `>=12.0.0`.

## 1.0.0 (2026-12-16)
- Initial release of Grafana AI Doctor App Plugin.
