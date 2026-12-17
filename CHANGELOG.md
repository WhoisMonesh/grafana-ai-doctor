# Changelog

## 1.0.2 (2026-12-17)

- Updated plugin ID to `shortpiranha1554-aidoctor-app` to match the registered Grafana Cloud organization.

## 1.0.1 (2026-12-17)

- Fixed Go backend `golangci-lint` findings (migrated `PluginContext.OrgID` to `PluginContext.Namespace` and checked `req.Body.Close` error).
- Set `grafanaDependency` to `>=12.0.0` matching `@grafana/ui` `Combobox` and UI extension compatibility, verified across Grafana 12.0–13.4 and nightly E2E tests.
- Configured Go `1.27.5` and Node `24` in the GitHub Actions Release workflow.

## 1.0.0 (2026-12-16)

### Initial Release
- Added Grafana App Plugin (`whoismatrix-aidoctor-app`) with 10-page navigation (AI Overview, Dashboard Analyzer, Panel Analyzer, Root Cause Analysis, Metrics Intelligence, Logs Intelligence, Trace Intelligence, Anomaly Detection, Incident Reports, Configuration).
- Integrated `@grafana/llm` for LLM availability/provider health detection, token-budgeted RxJS streaming completions, cancellation, timeouts, and structured output parsing with deterministic fallback.
- Integrated optional `@grafana/llm` Grafana MCP (`StreamableHTTPClientTransport`) read-only tooling with automatic Grafana HTTP API fallback.
- Implemented Dashboard & Panel Extension integrations (`DashboardPanelMenu`, `DashboardSidebar`, `CommandPalette`, `DataSourceConfigActions`).
- Implemented explainable 0–100 Observability Health Score, PromQL/LogQL static linter, MAD/Z-score statistical anomaly detection, Loki log clustering with secret/PII redaction, Tempo span/dependency analysis, and 10-step RCA workflow.
- Implemented Go backend (`pkg/plugin`) with Grafana `PluginContext` RBAC enforcement, org/user-isolated investigation persistence with retention eviction, query validation, and server-side redaction endpoints.
