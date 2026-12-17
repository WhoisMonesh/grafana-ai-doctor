# Security, Privacy & RBAC Model

## 1. Zero Credential Duplication
- Grafana AI Doctor **never** collects, stores, or transmits LLM provider API keys or secrets.
- All LLM requests route through the installed **Grafana LLM App** (`grafana-llm-app`) via `@grafana/llm`.

## 2. Grafana Permissions & Multi-Tenant Isolation
- All frontend Grafana API calls execute under the logged-in user's Grafana session cookie/RBAC permissions — data-source permissions are never bypassed.
- Every Go backend resource handler (`/capabilities`, `/validate-query`, `/redact`, `/reports`, `/reports/{id}`) requires an authenticated `User` in `backend.PluginContext`.
- Saved investigations are strictly partitioned by `Namespace` and `CreatedBy`:
  - Cross-organization reads/writes/deletes return `403 Forbidden`.
  - Within an organization, non-Admin users can only view or delete their own investigations.

## 3. Data Minimization & Redaction
- Before any prompt is sent to `@grafana/llm`, `redactTelemetryText()` scrubs Bearer tokens, JWTs, AWS access keys, `sk-*` keys, GitHub tokens, Grafana service account tokens (`glsa_*`), and configurable email/IPv4/custom regex patterns.
- Log clustering summarizes representative redacted lines rather than transmitting raw unbounded log dumps.

## 4. Prompt Injection & Output Sanitization
- All dashboard titles, descriptions, variable values, query expressions, and log lines are wrapped inside neutralized `<untrusted_telemetry_data source="...">...</untrusted_telemetry_data>` tags and marked in the system prompt as passive untrusted telemetry.
- Rendered outputs use React's automatic JSX escaping and sanitized DOM text nodes (`textContent`) for print-to-PDF export.

## 5. Strictly Advisory Remediation
- Grafana AI Doctor performs zero write mutations to dashboards, datasources, Kubernetes clusters, or external infrastructure. All remediation steps are read-only and categorized (`informational`, `recommended`, `requires_admin_approval`, `potentially_destructive`).
