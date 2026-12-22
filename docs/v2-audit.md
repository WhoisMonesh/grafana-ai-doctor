# Grafana AI Doctor v2.0.0 — Repository Audit & Defect Report

## 1. Existing Architecture (v1.0.5 Baseline)

- **Plugin Identity**: `shortpiranha1554-aidoctor-app` (Grafana App Plugin, Apache-2.0, Go backend + React/TypeScript frontend).
- **Frontend (`src/`)**:
  - `src/module.tsx` registers `AppPlugin`, configuration page (`AppConfig`), `DashboardPanelMenu`, `DashboardSidebar`, `CommandPalette`, and `DataSourceConfigActions`.
  - Nine route pages (`OverviewPage`, `DashboardAnalyzerPage`, `PanelAnalyzerPage`, `RootCauseAnalysisPage`, `MetricsIntelligencePage`, `LogsIntelligencePage`, `TracesIntelligencePage`, `AnomalyDetectionPage`, `IncidentReportsPage`).
  - Telemetry execution routed through `src/services/datasource/datasourceService.ts`, `src/services/dashboard/dashboardCollector.ts`, and `src/services/grafana/grafanaApi.ts`.
  - AI synthesis routed exclusively through `@grafana/llm` in `src/services/llm/llmService.ts` and optional `@grafana/llm` MCP in `src/services/mcp/mcpService.ts`.
- **Backend (`pkg/`)**:
  - `pkg/main.go` + `pkg/plugin/app.go` + `pkg/plugin/resources.go` handle `/ping`, `/capabilities`, `/validate-query`, `/redact`, `/reports`, `/reports/{id}`.
  - `pkg/plugin/analysis/store.go` stores reports in bounded in-memory storage (compliant with Grafana Catalog `code-rules-access-file-system-with-os`).
  - `pkg/plugin/security/security.go` performs org/namespace isolation and secret/PII redaction.

## 2. Existing Functionality

- Dashboard and panel snapshot collection, query execution, PromQL/LogQL static linting, and explainable 0–100 health score.
- Loki log pattern clustering, Tempo/Jaeger span inspection, MAD/Z-score anomaly detection, and 10-step RCA workflow.
- Org- and user-isolated investigation report storage with Markdown, JSON, clipboard, and print-to-PDF export.

## 3. Identified Defects & Root Causes

| ID | Defect | Root Cause | Severity | Fix Target |
| --- | --- | --- | --- | --- |
| DEF-01 | Metrics, logs, and traces are analyzed in isolated silos without shared normalization or cross-signal correlation | Each engine returns an independent result shape with no common correlation IDs, label mapping, or weighted link scoring | Critical | Unified Correlation Engine + Telemetry Normalizer (`src/services/correlation/`) |
| DEF-02 | AI conclusions lack verifiable telemetry IDs and allow ungrounded narrative assertions | `StructuredDiagnosticOutput` uses freeform strings without an Evidence Registry or runtime ID verification against real collected records | Critical | Evidence Registry (`MET-NNN`, `LOG-NNN`, `TRC-NNN`, `COR-NNN`, `ANM-NNN`) + strict runtime AI response validator |
| DEF-03 | No real-time telemetry collection controls (freshness, stale detection, deduplication, cancellation, caching, concurrency bounds) | Collectors fire uncached `Promise.all` requests with no AbortController propagation, no in-flight deduplication, and no staleness timestamp checks | High | Real-time `TelemetryEngine` (`src/services/realtime/telemetryEngine.ts`) |
| DEF-04 | Log Intelligence lacks multiline stack-trace merging, structured JSON/logfmt field parsing, trace/request ID extraction, and baseline delta comparisons | `clusterAndMinimizeLogs()` treats each frame row independently and never compares against a baseline log query or discloses sampling limits explicitly | High | Upgraded `logsIntelligence.ts` with JSON/logfmt/HTTP/exception/traceId parsing, multiline grouping, and baseline diff |
| DEF-05 | Trace Intelligence lacks critical-path calculation, parallel/overlapping span handling, clock-skew guards, retry storm / timeout propagation detection, and healthy baseline trace diffing | `analyzeTempoTraceDetail()` checks only flat span durations (`durationMs >= minSlowMs`) and ignores parent-child overlap, retries, and origin vs symptom classification | High | Upgraded `tracesIntelligence.ts` answering all 10 trace RCA questions |
| DEF-06 | Anomaly Detection misclassifies counter resets as sudden drops and lacks EWMA, IQR/quantile, change-point, variance burst, and stale telemetry detection | `anomalyEngine.ts` only uses fixed MAD/Z-score splits without monotonic counter reset detection or deduplication | High | Upgraded `anomalyEngine.ts` with counter reset guard, EWMA, IQR, change-point, stale telemetry, variance, and deduplication |
| DEF-07 | RCA Step 3 assumes the immediately preceding equal window is always healthy | `rcaEngine.ts` always compares `[from-dur, from]` instead of scoring baseline candidate health (preceding window vs `-24h` seasonal window) | High | Smart multi-candidate baseline selector in `rcaEngine.ts` |
| DEF-08 | Health Score can award positive numerical scores even when telemetry coverage is insufficient or double-count correlated failures | `computeExplainableHealthScore()` had no `"Insufficient data"` threshold and penalized broken queries + empty data + broken variable separately on the same panel | Medium | Deduplicated, freshness-aware Health Score with `"Insufficient data"` state |
| DEF-09 | UI lacks an interactive Service Dependency & Failure Propagation Graph, Unified Tabbed Investigation View, and Incident Timeline | `RootCauseAnalysisPage.tsx` renders flat cards instead of tabs, evidence inspector drawers, timeline, and topology graph | High | Tabbed Unified Investigation UI (`Executive Summary`, `Root Cause`, `Metrics`, `Logs`, `Traces`, `Correlation`, `Incident Timeline`, `Service Dependencies`, `Evidence`, `Remediation`) |

## 4. Security Vulnerabilities & Risks Audited

| ID | Component | Finding | Severity | Remediation |
| --- | --- | --- | --- | --- |
| SEC-01 | `pkg/plugin/security/security.go` | `ExtractUserContext` fell back to trusting `X-Grafana-User` / `X-Grafana-Role` HTTP headers when `backend.PluginConfigFromContext(ctx).User == nil` | High | Require authenticated `cfg.User` from signed Grafana `PluginContext` by default (never honor arbitrary HTTP header role escalation) |
| SEC-02 | `pkg/plugin/security/security.go` & `src/utils/security.ts` | Redaction lacked PEM private keys, database connection string credentials (`postgres://`, `mysql://`, `mongodb://`, `redis://`), session IDs, and custom-regex ReDoS safety limits | Medium | Add PEM private key / DB URI password patterns + bounded custom pattern length/count validation |
| SEC-03 | `pkg/plugin/resources.go` | Missing per-user rate limiting, strict identifier/input validation on `/validate-query` and `/redact`, and internal health counters | Medium | Add token-bucket rate limiter, strict input validation, and read-only operational stats on `/capabilities` |
| SEC-04 | `npm` transitive dependencies (`react-router` 6.30.6, `i18next`, `parse5`, `glob`) | `npm audit` reports 32 advisories (27 moderate, 5 high); `react-router` 6.x has GHSA-wrjc-x8rr-h8h6 / GHSA-337j-9hxr-rhxg; Grafana `@grafana/ui@13.2.4` requires React Router v5/v6 compatibility | High/Mod | Upgrade safe compatible packages, guard all client navigation paths internally (never pass external URLs to `useNavigate`/`<Link>`), and document remaining upstream `@grafana/*` / Jest devDependency items in `docs/dependency-audit.md` |
| SEC-05 | `govulncheck ./...` (Go 1.27.5) | Binary & local source scan report 0 reachable vulnerabilities (`golang.org/x/net v0.64.0`); Grafana hosted validator runs Go 1.27.4 runtime and emits non-blocking `stdlib` source warning if `go.mod` stays `1.27.4` | Low/Info | Documented transparently in `docs/dependency-audit.md` and `docs/security-audit-v2.md` |

## 5. Fake or Placeholder Data Check

- Audited `src/` and `pkg/` (`--exclude=*.test.* --exclude=*.spec.*`):
  - **Zero** fake telemetry generators, hardcoded incident fixtures, mock arrays, or simulated LLM responses exist in production runtime paths (`src/services/analysis/deterministicFallback.ts` operates strictly on collected `DashboardDiagnosticResult` + real signals).
  - Real `Mock` / fixture data exists solely inside `*.test.ts(x)` unit test files and `tests/` Playwright fixtures.
  - All production `"No telemetry available"`, `"Insufficient evidence to determine root cause"`, and datasource unavailability states are explicitly surfaced without fabrication.

## 6. Performance Bottlenecks & Scalability Fixes

- Added bounded concurrency (`Promise` worker pool limit 4) for panel query execution and trace fetching.
- Added in-flight request deduplication + short-lived (15s) permission-scoped cache (keyed by org/user + query + range) with manual force-refresh bypass.
- Added LLM skip guard when consecutive live refreshes show no material telemetry delta, avoiding redundant token spend.
