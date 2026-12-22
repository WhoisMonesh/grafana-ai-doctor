# Grafana AI Doctor v2.0.0 — Dependency & Vulnerability Audit

## Go Toolchain & Modules (`go.mod` / `go.sum`)

- **Command**: `govulncheck ./...` (verified locally on Go `1.27.5` after all v2.0.0 changes)
- **Result**: `No vulnerabilities found.` (`golang.org/x/net v0.64.0`, `github.com/grafana/grafana-plugin-sdk-go v0.303.0`).
- **`go.mod` toolchain directive**: Retained at `go 1.27.4` with explicit dependency floor `golang.org/x/net v0.64.0` because Grafana Catalog's hosted submission validator currently runs Go `1.27.4` for source scanning (`govulncheck-scan-failed` occurs if `go.mod` sets `1.27.5`). Release binaries in `.github/workflows/release.yml` compile with Go `1.27.5`.

## JavaScript / TypeScript Dependencies (`package.json`)

- **Runtime bundle (`dist/*.js`)**: Verified via webpack production build. Only `@grafana/data`, `@grafana/runtime`, `@grafana/ui`, `@grafana/llm`, `react`, `react-router-dom`, `@emotion/css`, and `rxjs` are loaded in the browser bundle.
- **Transitive Advisories Audited (`npm audit`)**:
  - `react-router` (`6.30.6` pinned for Grafana `>=12.0.0` plugin runtime compatibility; upgrading to `react-router@7` introduces breaking runtime mismatches with Grafana Core `@grafana/ui` which ships `react-router-dom@5.3.4`). Open-redirect vector mitigated by validating all internal plugin routes against static constants (`PLUGIN_BASE_URL`, `ROUTES`).
  - `parse5` (`GHSA-wp8c-jm64-5g84` / `CVE-2026-133245`, dev-only via `jest-environment-jsdom`): pinned to `^8.1.1` via `package.json` `overrides`, verified by full Jest suite pass and `plugincheck2` (`osv-scanner` clean, exit code `0`).
  - `glob` (dev-only via `jest`), `minimatch` (dev-only via `fork-ts-checker-webpack-plugin`): dev-only tooling not bundled into production runtime artifacts (`dist/`).

## CI/CD Security Gates (`.github/workflows/ci.yml`)
- `permissions: contents: read` least-privilege default.
- Pinned third-party GitHub Actions (`golangci/golangci-lint-action`, `magefile/mage-action` by commit SHA).
- Executes TypeScript typecheck, ESLint (with React Compiler strict rules), Jest CI test suite, Go vet, `go test -race ./pkg/...`, and Grafana `plugin-validator-cli`.
