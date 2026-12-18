<p align="center">
  <img src="src/img/logo.svg" alt="Grafana AI Doctor logo" width="96" height="96" />
</p>

<h1 align="center">Grafana AI Doctor</h1>

<p align="center">
  Evidence-backed dashboard diagnostics, panel troubleshooting, statistical anomaly detection, multi-signal telemetry intelligence (metrics, logs, traces), and 10-step root cause analysis for Grafana.
</p>

---

**Grafana AI Doctor** (`shortpiranha1554-aidoctor-app`) is an open-source Grafana App Plugin that integrates with the official **Grafana LLM App** (`grafana-llm-app`) via `@grafana/llm` for streaming AI synthesis and optional **Grafana MCP** tooling, while remaining fully functional in deterministic mode when LLM or MCP features are disabled or unconfigured.

## Screenshots

| AI Overview & Data-Source Health | Dashboard Analyzer & Health Score |
| --- | --- |
| ![AI Overview](src/img/screenshots/ai-overview.png) | ![Dashboard Analyzer](src/img/screenshots/dashboard-analyzer.png) |

| Panel Analyzer & Capacity Breakdown | 10-Step Root Cause Analysis |
| --- | --- |
| ![Panel Analyzer](src/img/screenshots/panel-analyzer.png) | ![Root Cause Analysis](src/img/screenshots/root-cause-analysis.png) |

## Key Features

- **AI Overview**: Real-time summary of datasource connectivity health, analyzed dashboards/panels, active anomalies, critical errors, failed queries, and saved investigations (never fabricated).
- **Dashboard Analyzer**: Collects dashboard JSON, template variables, annotations, panel queries, returned data frames, and execution errors; inspects each panel independently; and computes an **explainable 0–100 Observability Health Score** with factor-by-factor deductions.
- **Panel Analyzer**: Integrates directly with Grafana's `DashboardPanelMenu` (`AI Doctor: Analyze Panel`), inspecting queries, transformations, units, thresholds, data frames, and PromQL/LogQL lint rules with copyable query improvements. Never auto-modifies dashboards.
- **Root Cause Analysis Engine**: Executes a 10-step structured workflow comparing the affected time window against a preceding baseline window and separating **Confirmed Observations**, **Strongly Supported Conclusions**, **Possible Explanations**, and **Unknown Information**.
- **Metrics, Logs & Trace Intelligence**:
  - Metrics discovery and diagnostic queries for Prometheus, Mimir, InfluxDB, Graphite, CloudWatch, Azure Monitor, and Google Cloud Monitoring.
  - Loki log clustering with automatic secret/PII redaction and data minimization.
  - Tempo slow/failed span bottleneck detection, service dependency mapping, and cross-signal correlation hints.
- **Statistical Anomaly Detection**: Robust MAD & Z-score spike/drop detection, baseline shift detection, missing telemetry detection, and sustained threshold breach detection with configurable sensitivity.
- **Incident Reports & Exports**: Namespace- and user-isolated investigation archive managed by the Go backend with retention eviction and Markdown, JSON, clipboard, and print-ready PDF export.

## Prerequisites & Compatibility

- **Grafana**: `>= 12.0.0` (E2E verified against Grafana 12.1, 13.1, 13.4, and nightly; built with Grafana Plugin SDK v13.2.x & `grafana-plugin-sdk-go` v0.303.x).
- **Grafana LLM App** (`grafana-llm-app`): Optional for deterministic diagnostics; required for streaming AI synthesis. Version `>= 0.22.0` required for optional Grafana MCP integration.

## Installation

1. Download the latest plugin archive from [GitHub Releases](https://github.com/WhoisMonesh/grafana-ai-doctor/releases) (or build from source).
2. Extract it into your Grafana plugins directory (e.g., `/var/lib/grafana/plugins/shortpiranha1554-aidoctor-app`).
3. If running an unsigned build in a development environment, allow loading via `GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=shortpiranha1554-aidoctor-app`.
4. Restart Grafana and enable **Grafana AI Doctor** under **Administration → Plugins**.

## Configuration

1. Open **Administration → Plugins → Grafana AI Doctor → Configuration**.
2. Verify that **Grafana LLM App** (`grafana-llm-app`) is detected and healthy. All LLM API keys and provider configurations remain managed inside **Grafana LLM App** — Grafana AI Doctor never stores LLM API keys.
3. Configure model tier preference (`base` / `large`), stream timeout, token budget, optional MCP usage, redaction policies (secrets, emails, IPs, custom regexes), default anomaly sensitivity, and report retention days.

## Documentation

- Architecture Guide: `docs/architecture.md`
- Security & Privacy Model: `docs/security.md`

## Development & Testing

```bash
npm install
npm run typecheck
npm run lint
npm run test:ci
npm run build
go test -v ./pkg/...
mage -v buildAll
```

## License

Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
