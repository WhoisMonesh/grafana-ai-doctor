import React, { useState } from 'react';
import { lastValueFrom } from 'rxjs';
import { AppPluginMeta, PluginConfigPageProps, PluginMeta } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  Field,
  FieldSet,
  Input,
  Stack,
  Switch,
  TextArea,
  useStyles2,
} from '@grafana/ui';
import { DEFAULT_APP_SETTINGS } from '../../constants';
import { useLlmAndMcpStatus } from '../../hooks/useLlmAndMcpStatus';
import { getDoctorSharedStyles } from '../../styles/theme';
import { AnomalySensitivity, AppPluginSettings, PreferredModelTier } from '../../types';
import { settingsToRedactionPolicy } from '../../utils/security';
import { LlmStatusBanner } from '../LlmStatusBanner';

export interface AppConfigProps extends PluginConfigPageProps<AppPluginMeta<AppPluginSettings>> {}

const AppConfig = ({ plugin }: AppConfigProps) => {
  const s = useStyles2(getDoctorSharedStyles);
  const { enabled, pinned, jsonData } = plugin.meta;

  const [state, setState] = useState<AppPluginSettings>({
    ...DEFAULT_APP_SETTINGS,
    ...jsonData,
  });
  const [customPatternsText, setCustomPatternsText] = useState((jsonData?.customRedactPatterns ?? []).join('\n'));
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const status = useLlmAndMcpStatus(state.enableMcp);
  const redactionPolicy = settingsToRedactionPolicy(state);

  const onSave = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveFeedback(null);

    const patterns = customPatternsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const nextJsonData: AppPluginSettings = {
      ...state,
      llmTimeoutMs: Math.max(5000, Math.min(180000, Number(state.llmTimeoutMs) || 30000)),
      maxContextTokens: Math.max(1500, Math.min(10000, Number(state.maxContextTokens) || 2000)),
      retentionDays: Math.max(1, Math.min(365, Number(state.retentionDays) || 30)),
      customRedactPatterns: patterns,
    };

    try {
      const req = getBackendSrv().fetch({
        url: `/api/plugins/${plugin.meta.id}/settings`,
        method: 'POST',
        data: {
          enabled,
          pinned,
          jsonData: nextJsonData,
        } satisfies Partial<PluginMeta<AppPluginSettings>>,
      });
      await lastValueFrom(req);
      setSaveFeedback({ type: 'success', message: 'Grafana AI Doctor settings saved. Reloading plugin context...' });
      window.location.reload();
    } catch (err: unknown) {
      setSaveFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save plugin configuration.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void onSave(e)} className={s.pageContainer} data-testid="ai-doctor-config-form">
      <LlmStatusBanner
        loading={status.loading}
        llm={status.llm}
        mcp={status.mcp}
        redactionPolicy={redactionPolicy}
      />

      <Alert title="Centralized LLM Authentication via Grafana LLM App" severity="info">
        Grafana AI Doctor delegates all LLM provider credentials, API keys, and model routing to the installed{' '}
        <strong>Grafana LLM App</strong> (<code>grafana-llm-app</code>). No LLM API keys are stored or duplicated by this plugin.
      </Alert>

      {saveFeedback && (
        <Alert title="Configuration Update" severity={saveFeedback.type === 'success' ? 'success' : 'error'}>
          {saveFeedback.message}
        </Alert>
      )}

      <FieldSet label="LLM & MCP Integration">
        <Field label="Preferred Model Tier" description="Abstracted model tier routed through Grafana LLM App">
          <Combobox
            width={30}
            options={[
              { label: 'Base (Fast, cost-efficient)', value: 'base' },
              { label: 'Large (Complex multi-signal RCA)', value: 'large' },
            ]}
            value={state.preferredModel}
            onChange={(opt) => setState({ ...state, preferredModel: (opt?.value as PreferredModelTier) || 'base' })}
          />
        </Field>

        <Field label="Enable Optional Grafana MCP Integration" description="Uses Grafana MCP tools when grafana-llm-app >= 0.22 has MCP enabled; automatically falls back to Grafana APIs otherwise.">
          <Switch
            value={state.enableMcp}
            onChange={(e) => setState({ ...state, enableMcp: e.currentTarget.checked })}
          />
        </Field>

        <Field label="LLM Stream Timeout (ms)" description="Hard stream deadline with 15s first-token & stall recovery (5,000–180,000 ms; default 30,000 ms)">
          <Input
            width={20}
            type="number"
            value={state.llmTimeoutMs}
            onChange={(e) => setState({ ...state, llmTimeoutMs: Number(e.currentTarget.value) })}
          />
        </Field>

        <Field label="Max Context Token Budget" description="Telemetry is distilled first to eliminate noise (default 2,000 tokens for fast streaming; supports 1,500–10,000)">
          <Input
            width={20}
            type="number"
            value={state.maxContextTokens}
            onChange={(e) => setState({ ...state, maxContextTokens: Number(e.currentTarget.value) })}
          />
        </Field>
      </FieldSet>

      <FieldSet label="Security, Privacy & Data Redaction Policy">
        <Field label="Enable Secret & Token Redaction" description="Scrubs Bearer tokens, JWTs, AWS keys, and API secrets before sending telemetry to the LLM">
          <Switch
            value={state.redactionEnabled}
            onChange={(e) => setState({ ...state, redactionEnabled: e.currentTarget.checked })}
          />
        </Field>

        <Field label="Redact Email Addresses" description="Replaces email addresses in logs and descriptions with [REDACTED_EMAIL]">
          <Switch
            value={state.redactEmails}
            onChange={(e) => setState({ ...state, redactEmails: e.currentTarget.checked })}
          />
        </Field>

        <Field label="Redact IPv4 Addresses" description="Replaces IPv4 addresses in telemetry with [REDACTED_IP]">
          <Switch
            value={state.redactIps}
            onChange={(e) => setState({ ...state, redactIps: e.currentTarget.checked })}
          />
        </Field>

        <Field label="Custom Redaction Regex Patterns (one per line)" description="Optional case-insensitive regular expressions to scrub internal identifiers">
          <TextArea
            rows={4}
            cols={55}
            value={customPatternsText}
            onChange={(e) => setCustomPatternsText(e.currentTarget.value)}
            placeholder="customer_id=[0-9]+"
          />
        </Field>

        <Field
          label="Require Explicit Consent for External AI Telemetry"
          description="Prompts/acknowledges explicit user awareness before dispatching redacted diagnostic summaries to external LLM providers"
        >
          <Switch
            value={Boolean(state.requireExternalAiConsent)}
            onChange={(e) => setState({ ...state, requireExternalAiConsent: e.currentTarget.checked })}
          />
        </Field>
      </FieldSet>

      <FieldSet label="Anomaly Detection & Report Retention">
        <Field label="Default Anomaly Sensitivity">
          <Combobox
            width={24}
            options={[
              { label: 'Low (4.0σ)', value: 'low' },
              { label: 'Medium (3.0σ)', value: 'medium' },
              { label: 'High (2.2σ)', value: 'high' },
            ]}
            value={state.anomalySensitivity}
            onChange={(opt) => setState({ ...state, anomalySensitivity: (opt?.value as AnomalySensitivity) || 'medium' })}
          />
        </Field>

        <Field label="Investigation Report Retention (days)" description="Backend automatically evicts reports older than retention days">
          <Input
            width={20}
            type="number"
            value={state.retentionDays}
            onChange={(e) => setState({ ...state, retentionDays: Number(e.currentTarget.value) })}
          />
        </Field>
      </FieldSet>

      <Stack direction="row" gap={1}>
        <Button type="submit" disabled={saving} data-testid="save-config-btn">
          {saving ? 'Saving...' : 'Save Configuration'}
        </Button>
      </Stack>
    </form>
  );
};

export default AppConfig;
