# Grafana AI Doctor — Architecture

## Overview

Grafana AI Doctor follows a modular frontend + Go backend Grafana App Plugin architecture designed for clean separation between deterministic evidence collection, statistical computation, security/redaction controls, and optional LLM streaming enrichment.

## Frontend (`src/`)

- `src/module.tsx` & `src/plugin.json`: Registers the root `AppPlugin`, the 10 navigation routes, the Admin `Configuration` page, and Grafana UI extensions (`DashboardPanelMenu`, `DashboardSidebar`, `CommandPalette`, `DataSourceConfigActions`).
- `src/services/grafana/grafanaApi.ts`: Typed wrappers around Grafana HTTP APIs (`/api/search`, `/api/dashboards/uid/:uid`, `/api/annotations`, `/api/datasources`, `/api/plugins/shortpiranha1554-aidoctor-app/resources/*`).
- `src/services/datasource/datasourceService.ts`: Executes panel queries via `/api/ds/query` with template variable interpolation (`getTemplateSrv().replace`) and extracts exact `DataFrame` statistics without fabricating missing metrics.
- `src/services/dashboard/dashboardCollector.ts`: Collects dashboard JSON, variables, annotations, flattened row panels, query execution outcomes, and frames.
- `src/services/llm/llmService.ts`: Wraps `@grafana/llm` (`llm.enabled()`, `llm.health()`, `llm.streamChatCompletions`, `llm.accumulateContent`) with token budgeting, cancellation, timeouts, prompt-injection delimiters, and structured JSON extraction.
- `src/services/mcp/mcpService.ts`: Optional read-only MCP client via `mcp.StreamableHTTPClientTransport`, automatically falling back to Grafana HTTP APIs when MCP is disabled or `< 0.22.0`.
- `src/features/*`: Independent diagnostic engines for Dashboard Health Scoring, Panel Inspection, Metrics Intelligence, Logs Clustering, Trace Bottlenecks, Anomaly Detection (MAD/Z-score), 10-step RCA, and Markdown/JSON/PDF Reporting.

## Go Backend (`pkg/`)

- `pkg/main.go`: Registers `shortpiranha1554-aidoctor-app` via `app.Manage`.
- `pkg/plugin/security`: Extracts `backend.PluginConfigFromContext` user & namespace identity, validates identifiers, and scrubs secrets/PII.
- `pkg/plugin/diagnostics`: Exposes user capability & RBAC readiness.
- `pkg/plugin/datasource`: Static PromQL/LogQL validation helpers.
- `pkg/plugin/analysis`: Bounded, namespace- and user-isolated in-memory investigation store with configurable retention eviction.
