# Changelog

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
