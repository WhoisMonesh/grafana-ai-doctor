# Changelog

## 1.0.5 (2026-12-18)

- Deepened Root Cause Analysis and deterministic saturation diagnosis with full series label preservation (`device`, `mountpoint`, `app`, `instance`), flatline 100% capacity exhaustion checks, and firing Grafana alert correlation.
- Fixed false query execution errors on working panels by preserving complete panel target payloads, skipping hidden targets, resolving built-in interval variables (`$__interval`, `$__rate_interval`), and supporting native `DataSourceSrv.query()` fallback.
- Added shared `TimeRangeSelector` (presets and custom ranges) to Panel Analyzer, Metrics Intelligence, Trace Intelligence, Logs Intelligence, Anomaly Detection, Dashboard Analyzer, and RCA.
- Upgraded Logs Intelligence (auto-discovered Loki labels/values, LogQL builder, focus presets, regex/include/exclude filtering, trend timeline), Trace Intelligence (Tempo/Jaeger service discovery, status/duration/TraceQL filters, per-service stats), Anomaly Detection (algorithm/sensitivity/baseline split selectors, ad-hoc query mode, capacity anomalies), and added interactive follow-up Q&A plus Grafana Alert Rule YAML generation.

## 1.0.4 (2026-12-17)

- Set `go 1.27.4` in `go.mod` for compatibility with Grafana Catalog's hosted `govulncheck` validator (`1.27.4`) while keeping `golang.org/x/net v0.64.0` and Release builds on Go `1.27.5`.

## 1.0.3 (2026-12-17)

- Replaced local filesystem persistence in `pkg/plugin/analysis/store.go` with bounded in-memory tenant-isolated storage to comply with Grafana Catalog security rules (`code-rules-access-file-system-with-os`).
- Updated Go toolchain requirement to `1.27.5` and `golang.org/x/net` to `v0.64.0` to resolve `govulncheck` findings.
- Fixed extension registration (`path` fallback on `addLink`) and skipped false empty-query lint warnings for non-text utility data sources such as `testdata`.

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
