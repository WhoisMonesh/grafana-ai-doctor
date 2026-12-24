<p align="center">
  <img src="src/img/logo.svg" alt="Grafana AI Doctor logo" width="96" height="96" />
</p>

<h1 align="center">Grafana AI Doctor v2.2.0 — Real-Time OTel, OpenSearch &amp; Fast Correlation Intelligence</h1>

<p align="center">
  Synchronized Logs + Metrics correlation, statistical cross-correlation lag analysis, Golden Signals &amp; SLO burn rate, deployment regression detection, multi-signal incident grouping, and evidence-backed RCA for Grafana.
</p>

---

**Grafana AI Doctor** (`shortpiranha1554-aidoctor-app`) is an Apache-2.0 licensed open-source Grafana App Plugin that connects real Grafana telemetry from metrics, logs, and distributed traces into an inspectable evidence registry (`MET-NNN`, `LOG-NNN`, `TRC-NNN`, `ANM-NNN`, `COR-NNN`). When the official **Grafana LLM App** (`grafana-llm-app`) is installed and enabled, every AI hypothesis streamed via `@grafana/llm` is strictly validated against real collected evidence IDs — ungrounded or fabricated claims are automatically flagged and downgraded. When LLM or MCP integrations are absent or disabled, every diagnostic engine operates deterministically without synthetic telemetry.

## Architecture Overview

```mermaid
flowchart LR
  Dash["Grafana Dashboards & Panels"] --> RT["Real-Time Telemetry Engine (Dedup, Cache, Abort, Freshness)"]
  Prom["Metrics (Prometheus, Mimir, CloudWatch, Azure, GCP, Influx, Graphite)"] --> RT
  Loki["Logs (Loki + Structured JSON / Logfmt / Multiline)"] --> RT
  Tempo["Traces (Tempo / Jaeger Critical Path & Spans)"] --> RT
  RT --> Eng["Diagnostic Engines (Logs v2, Traces v2, Anomaly v2, Health Score v2)"]
  Eng --> Reg["Evidence Registry + Cross-Signal Correlation Engine"]
  Reg --> Graph["Service Dependency & Propagation Graph + Timeline"]
  Reg --> Val["Validated @grafana/llm Reasoning & Optional Grafana MCP"]
  Reg --> Backend["Go Backend (/validate-query, /redact, /reports, Rate Limit & RBAC)"]
```

## Key Features

- **Universal Dynamic Data Source Integration (`Data Sources`)**: Layered capability-driven discovery (`getDataSourceSrv()`, plugin metadata, runtime APIs, extensible `ProviderAdapterRegistry`, read-only probes, and per-org manual overrides) supporting multi-capability sources such as **OpenSearch** (Metrics & Logs), **Loki** (Logs & LogQL metrics), **Prometheus/Mimir**, **CloudWatch**, **Tempo/Jaeger**, **Elasticsearch**, **InfluxDB**, **Datadog**, **SQL/ClickHouse**, **Pyroscope**, and unknown/future plugins — plus an embedded **Native Query Editor** (supporting Grafana's native plugin `QueryEditor`, OpenSearch aggregations/DSL/PPL, PromQL, LogQL, CloudWatch Logs Insights, history, and saved queries). See [docs/datasource-adapters.md](docs/datasource-adapters.md).
- **Logs + Metrics Correlation Workspace**: Dedicated navigation page with Automatic & Advanced query modes, interactive `SynchronizedTimelineView` (zoom, pan, crosshair tooltips, metric line + log histogram + deployment annotations), Pearson/Spearman/cross-correlation lag analysis, deployment regression detection, filterable Correlation Results Table, and 17-question evidence-grounded AI synthesis.
- **Multi-Signal Correlation & Incident Grouping**: Unifies metrics, logs, traces, annotations, and firing alerts into deduplicated per-service incidents, separating unrelated simultaneous spikes.
- **Four Golden Signals & SLO Error Budget**: Evaluates Latency P95, Traffic RPS, Error Rate %, and Saturation % with SLO burn-rate estimation and direct `"Correlate with Logs"` navigation.
- **Cross-Signal Deep-Link Navigation**: Includes `"Correlate with Metrics"` on every Loki cluster row, `"Correlate with Logs and Metrics"` on Trace spans/dependencies, and direct panel/dashboard extension menus (`Analyze with AI Doctor`, `Correlate Logs + Metrics`, `Analyze Related Traces`, `Detect Anomalies`, `Investigate Root Cause`, `Open Incident Workspace`).
- **Live Incident Monitor, Predictive OLS Intelligence & Service Dependency Map**: Dedicated workspaces for opt-in browser-session polling (`Start`/`Pause`/`Stop`), OLS regression capacity forecasting with `R²` quality gates & prediction intervals, and observed trace service topology filtering.
- **Real-Time Telemetry Collection Engine**: Request deduplication, permission-aware 15s caching, bounded concurrency, `AbortSignal` cancellation, sample freshness classification (`fresh`, `stale`, `delayed`, `empty`), and material-change fingerprinting to avoid redundant LLM calls.
- **Unified Metrics, Logs & Traces Correlation**: Weighted direct (`traceId`/`requestId`), contextual (`service` + `pod` + window), and weak (`timestamp_only` with causal disclaimers) correlation across signals, materialized in an expandable `EvidenceDrawerView` with Grafana Explore deep links.
- **10-Tab Root Cause Analysis Workspace**: Inspect Executive Summary, 10-Step Root Cause Trace (evaluating preceding & `-24h` baseline candidates), Metrics Baseline Deltas, Logs, Traces, Cross-Signal Correlations, Chronological Incident Timeline, Interactive Service Dependency & Failure Propagation Graph, Evidence Registry, and Read-Only Remediations — with Live Auto-Refresh (`Off / 15s / 30s / 60s`).
- **Logs Intelligence v2**: Auto-discovers Loki labels/values, folds multiline stack traces, extracts structured JSON/logfmt metadata (`exceptionType`, `errorCode`, `httpStatus`, `traceId`), detects `connection_pool` / `disk_io` / `oom` / `k8s_pod` / `timeout` clusters, diffs against baseline windows, and explicitly discloses log sampling limits.
- **Trace Intelligence v2**: Computes interval-merged critical paths (handling parallel sibling spans accurately), detects clock skew, retry bursts (`retry_storm`), and timeout propagation, compares healthy vs affected trace latencies, and summarizes root entry vs fault origin services.
- **Statistical Anomaly Detection v2**: Combines MAD Z-score, Classical Z-score, EWMA trend control limits, Quantile IQR fences, Change-Point step shifts, variance surge ratio, flatline, and stale/missing telemetry checks with cumulative counter-reset protection and capacity saturation checks.
- **Explainable Health Score (0–100)**: Deduplicates correlated panel symptoms, tracks data coverage %, and marks missing telemetry as `insufficient_data` rather than healthy.
- **Investigation Archive & Comparison**: Org- and user-isolated backend archive supporting side-by-side investigation comparison plus Markdown, JSON, clipboard, and print-to-PDF export.

## Screenshots

| AI Overview & Data-Source Health | Dashboard Analyzer & Health Score |
| --- | --- |
| ![AI Overview](src/img/screenshots/ai-overview.png) | ![Dashboard Analyzer](src/img/screenshots/dashboard-analyzer.png) |

| Logs + Metrics Correlation Workspace | 10-Step Root Cause Analysis |
| --- | --- |
| ![Logs + Metrics Correlation](src/img/screenshots/logs-metrics-correlation.png) | ![Root Cause Analysis](src/img/screenshots/root-cause-analysis.png) |

## Supported Data Sources & Versions

- **Metrics**: Prometheus, Grafana Mimir, CloudWatch, Azure Monitor, Google Cloud Monitoring, InfluxDB, Graphite (via capability-aware Grafana data source query adapters).
- **Logs**: Grafana Loki (with native `/loki/api/v1/labels` discovery and LogQL queries) and generic Grafana log data sources.
- **Traces**: Grafana Tempo (TraceQL v2 & legacy search) and Jaeger.
- **Grafana Compatibility**: Grafana `>= 12.0.0` (verified on Grafana 12.1–13.4).
- **Optional Integrations**: `grafana-llm-app` for streaming LLM synthesis via `@grafana/llm`, and `grafana-llm-app >= 0.22.0` for optional read-only Grafana MCP resource discovery.

## Installation & Upgrade from v1.0.x

### Fresh Install
1. Download `shortpiranha1554-aidoctor-app-2.0.0.zip` from [GitHub Releases](https://github.com/WhoisMonesh/grafana-ai-doctor/releases).
2. Extract into your Grafana plugins directory (`/var/lib/grafana/plugins/shortpiranha1554-aidoctor-app`).
3. Make sure the backend binary `gpx_aidoctor_*` matches your OS/architecture and is executable (`chmod +x gpx_aidoctor_*`).
4. In self-managed environments prior to official catalog signing, allow loading via `GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=shortpiranha1554-aidoctor-app`.
5. Restart Grafana and enable **Grafana AI Doctor** under **Administration → Plugins**.

### Upgrading from v1.0.x to v2.0.0
1. Replace the plugin directory contents with the `2.0.0` release archive (same plugin ID `shortpiranha1554-aidoctor-app`, existing AppConfig settings preserved).
2. Restart Grafana so the updated `gpx_aidoctor` Go backend (`2.0.0`) initializes.
3. Note: Because v2.0.0 removes legacy HTTP header identity fallback and adds PEM/DB-URI redaction, ensure Grafana's standard authenticated `PluginContext` is used when invoking plugin routes.

## Configuration

1. Open **Administration → Plugins → Grafana AI Doctor → Configuration**.
2. Verify **Grafana LLM App** detection status (all LLM API keys stay strictly inside `grafana-llm-app`).
3. Adjust model preference (`base` / `large`), stream timeout, token budget, MCP toggle, redaction policies (secrets/PEM/DB-URI, emails, IPv4, custom regexes), default anomaly sensitivity, and investigation retention days.

## Development & Verification

```bash
npm ci
npm run typecheck
npm run lint
npm run test:ci
npm run build
go vet ./...
go test -race ./pkg/...
govulncheck ./...
```

## Security & Documentation

- Security Policy: `SECURITY.md`
- v2.0.0 Security Audit: `docs/security-audit-v2.md`
- Dependency Audit: `docs/dependency-audit.md`
- Architecture Guide: `docs/architecture.md`
- License: Apache-2.0 (`LICENSE`)
