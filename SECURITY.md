# Security Policy

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories at:
https://github.com/WhoisMonesh/grafana-ai-doctor/security/advisories/new

Do not open public GitHub issues for unpatched security vulnerabilities or credential leakage reports.

## Security Guarantees in v2.0.0

- **Zero Stored LLM Credentials**: All model routing and API keys remain strictly inside Grafana Labs' official `grafana-llm-app`.
- **Server-Side Identity Enforcement**: Backend routes authenticate exclusively via Grafana SDK's verified `PluginContext.User` (untrusted HTTP identity headers are rejected).
- **Org & User Isolation**: Saved investigations are partitioned by Grafana Organization (`PluginContext.Namespace`) and creator identity.
- **Automatic Data Minimization & Redaction**: Secrets (PEM private keys, database URIs with passwords, JWTs, AWS/API/GitHub/Grafana tokens, bearer headers) and optional PII (emails, IPv4 addresses, custom regexes) are redacted prior to LLM requests, backend persistence, and exports.
- **Evidence-Grounded AI Validation**: All streamed telemetry context is wrapped in untrusted data delimiters, and structured AI hypotheses are checked against collected `EvidenceRegistry` IDs before display.
- **Advisory Read-Only**: No automated mutations are made to dashboards, alert rules, Kubernetes workloads, or data sources.
