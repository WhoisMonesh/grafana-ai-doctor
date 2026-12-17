# Grafana Plugin Catalog Submission Guide

This document describes the exact steps for the plugin owner to submit **Grafana AI Doctor** (`shortpiranha1554-aidoctor-app`) to the official [Grafana Plugin Catalog](https://grafana.com/grafana/plugins/).

## 1. Pre-Submission Checklist

Verify all checks pass locally or via GitHub Actions:

```bash
npm run typecheck
npm run lint
npm run test:ci
npm run build
go test -v ./pkg/...
mage -v buildAll
```

## 2. Create the Unsigned Distribution ZIP

Initial Grafana Plugin Catalog submissions **must be unsigned** (Grafana Labs assigns the signature level during review).

```bash
rm -rf dist-package && mkdir -p dist-package/shortpiranha1554-aidoctor-app
cp -R dist/* dist-package/shortpiranha1554-aidoctor-app/
cd dist-package && zip -r ../shortpiranha1554-aidoctor-app-1.0.2.zip shortpiranha1554-aidoctor-app
```

## 3. Run Grafana Plugin Validator

Run the official validator (`plugincheck2` or `grafana/plugin-validator-cli`) against the unsigned archive:

```bash
# Using Docker (includes Semgrep security checks)
docker run --pull=always -v "$PWD:/work" grafana/plugin-validator-cli \
  -sourceCodeUri https://github.com/WhoisMonesh/grafana-ai-doctor/tree/v1.0.2 \
  file:///work/shortpiranha1554-aidoctor-app-1.0.2.zip
```

Fix any reported errors or blocking warnings before submitting.

## 4. Submit to Grafana Cloud / Plugin Catalog

1. Push the repository and tag `v1.0.2` (attaching `shortpiranha1554-aidoctor-app-1.0.2.zip` and SHA256 checksum to the GitHub Release).
2. Sign in to **Grafana Cloud** as an organization administrator for `shortpiranha1554`.
3. Navigate to **Org Settings → My Plugins → Submit New Plugin**.
4. Select **Community (Public / Free)** plugin type, provide the repository URL, release tag, and unsigned ZIP release asset URL.
5. Wait for Grafana Labs catalog review & signature level approval.

## 5. Signing Subsequent Releases (Post-Approval)

Once Grafana Labs approves the initial submission and assigns your signature level:
1. Create a Grafana Cloud Access Policy token with `plugins:write` scope.
2. Export `GRAFANA_ACCESS_POLICY_TOKEN` (never commit it) and sign `dist/`:
   ```bash
   npx @grafana/sign-plugin@latest
   ```
3. Re-package the signed `dist/` directory into the release ZIP.
