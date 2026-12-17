# Grafana AI Doctor

**Grafana AI Doctor** (`shortpiranha1554-aidoctor-app`) is an AI-powered observability assistant that investigates Grafana dashboards, panels, metrics, logs, traces, data-source health, query failures, and monitoring anomalies. It identifies actual problems from collected telemetry, explains root causes with supporting evidence, and provides read-only remediation and verification queries.

## Features

- **AI Overview**: Live monitoring health summary, datasource connectivity checks, analyzed dashboards/panels, active anomalies, critical errors, and failed queries.
- **Dashboard Analyzer**: Collects dashboard configuration, variables, annotations, panel queries, and returned data frames; inspects each panel independently; and computes an explainable 0–100 Observability Health Score.
- **Panel Analyzer**: Context-aware troubleshooting directly from dashboard panel menus (`AI Doctor: Analyze Panel`), analyzing queries, transformations, units, thresholds, returned frames, and PromQL/LogQL best practices without modifying panels.
- **Root Cause Analysis**: 10-step structured investigation workflow comparing affected telemetry windows against baseline windows while clearly separating confirmed facts, supported conclusions, possible explanations, and unknown information.
- **Metrics, Logs & Trace Intelligence**:
  - Metrics discovery and checks across Prometheus, Mimir, InfluxDB, Graphite, CloudWatch, Azure Monitor, and Google Cloud Monitoring.
  - Loki log error clustering with automatic secret/PII redaction and data minimization.
  - Tempo slow/failed span bottleneck analysis, service dependency mapping, and cross-signal correlation.
- **Statistical Anomaly Detection**: Robust MAD & Z-score spike/drop detection, baseline deviations, missing telemetry detection, and sustained threshold breach detection.
- **Incident Reports**: Org- and user-isolated investigation archive with Markdown, JSON, clipboard, and print-to-PDF export.

## Requirements

- **Grafana**: `>= 12.0.0`
- **Grafana LLM App** (`grafana-llm-app`): Required for streaming AI synthesis (`>= 0.22.0` recommended for optional Grafana MCP tooling). When unavailable or unconfigured, Grafana AI Doctor gracefully degrades to deterministic and statistical diagnostics.

## Configuration

1. Install and enable **Grafana LLM App** (`grafana-llm-app`) and configure your LLM provider inside it.
2. Enable **Grafana AI Doctor** under **Administration → Plugins**.
3. Open **Grafana AI Doctor → Configuration** to customize model tier preference (`base` / `large`), stream timeout, token budget, optional MCP toggle, secret/PII redaction policy, anomaly sensitivity, and report retention days.

## Security & Privacy

- Zero duplicated LLM credentials — all LLM requests route through `@grafana/llm`.
- Respects Grafana user RBAC and data-source permissions.
- Redacts Bearer tokens, JWTs, API keys, emails, and custom regex patterns prior to LLM prompt transmission.
- Strictly advisory and read-only — never mutates dashboards, clusters, or production configs automatically.

## License

Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
