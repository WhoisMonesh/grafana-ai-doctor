# Grafana AI Doctor v2.0.0 — Security Audit Report

## Scope
Full-stack security review of the Go backend (`pkg/`), React/TypeScript frontend (`src/`), Grafana plugin metadata (`src/plugin.json`), and GitHub Actions CI/CD workflows (`.github/workflows/`).

## Controls Verified & Hardened in v2.0.0

| ID | Control Area | Finding / Risk | Remediation Implemented | Status |
| --- | --- | --- | --- | --- |
| SEC-01 | Authentication & Privilege Escalation (`pkg/plugin/security/security.go`) | `ExtractUserContext` previously fell back to inspecting raw `X-Grafana-User` and `X-Grafana-Role` HTTP headers when `cfg.User` was `nil`. | Removed header-trust fallback completely; `ExtractUserContext` now strictly authenticates via Grafana SDK verified `PluginContext.User` / `PluginConfigFromContext(ctx).User`. Added regression test `TestExtractUserContextRejectsSpoofedHeaders`. | Remediated |
| SEC-02 | Cross-Org & Cross-User Isolation (`pkg/plugin/analysis/store.go`) | Multi-tenant investigation archive could leak across orgs or users without strict ownership enforcement. | Enforced server-side `orgId` matching via `PluginContext.Namespace`, owner-scoped Viewer reads/writes, and org-scoped Admin audits (`TestCallResourceAuthorizationAndRoutes`). | Verified |
| SEC-03 | Credential & Secret Leakage (`src/utils/security.ts`, `pkg/plugin/security/security.go`) | Logs/traces containing PEM private keys or DB connection URIs (`postgres://user:pass@host`) could pass redaction before LLM prompts or exports. | Added `privateKeyPat` / PEM block scrubbing and `dbUriPattern` scrubbing in both Go backend and TypeScript pre-prompt sanitizer (`TestRedactText`, `v2Scenarios.test.ts`). | Remediated |
| SEC-04 | API Abuse / DoS Protection (`pkg/plugin/resources.go`) | Unlimited resource endpoint calls could exhaust backend memory/CPU. | Added bounded `2 MiB` JSON body cap (`maxRequestBodyBytes`), bounded in-memory report store (`maxStoredReports = 500`), and per-user sliding-window rate limiter (`120 req/min` per `OrgID:Login`, returning HTTP `429`). | Remediated |
| SEC-05 | LLM Prompt Injection & Hallucination (`src/utils/security.ts`, `src/services/llm/llmService.ts`) | Log lines or dashboard labels may embed instruction overrides or cause ungrounded AI claims. | All telemetry wrapped in `wrapUntrustedTelemetry()` neutralizing injection phrases; added `validateAiResponseAgainstRegistry()` verifying every cited `EvidenceRecord` ID against the active `EvidenceRegistry` and downgrading unsupported `confirmed_observation` claims. | Remediated |
| SEC-06 | Read-Only Operations & Datasource RBAC | Plugin could be pressured into mutating production dashboards/infrastructure or bypassing datasource permissions. | All remediation remains advisory-only; all queries execute through Grafana's `/api/ds/query` and `getDataSourceSrv()` inheriting caller RBAC permissions; cache entries in `telemetryEngine.ts` are prefixed with `org:<id>:user:<login>`. | Verified |
| SEC-07 | Filesystem Access Rules (`pkg/`) | Grafana Plugin Catalog prohibits unrestricted `os` filesystem access in Go backend. | Zero `os` filesystem calls exist in `pkg/`; storage uses bounded in-memory store. | Verified |

## Remaining Known Risks
- **In-memory report persistence**: `ReportStore` clears upon backend plugin process restart; long-term retention requires exporting reports (`Markdown`/`JSON`) or Grafana external storage APIs in a future minor release.
- **Unsigned Catalog Development State**: Until Grafana Labs approves initial catalog review and signs `MANIFEST.txt`, self-managed installations require explicitly allowing the unsigned plugin ID (`GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=shortpiranha1554-aidoctor-app`).
- **Transitive Dev/Grafana Runtime Dependencies**: Upstream `@grafana/ui@13.2.4` and `@grafana/plugin-e2e` pull transitive advisories documented in `docs/dependency-audit.md`.
