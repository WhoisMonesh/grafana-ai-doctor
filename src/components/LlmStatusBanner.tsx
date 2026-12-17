import React from 'react';
import { Alert, Badge, InlineFieldRow, Spinner, Stack } from '@grafana/ui';
import { LlmAvailabilityStatus, McpAvailabilityStatus, RedactionPolicy } from '../types';

interface LlmStatusBannerProps {
  loading: boolean;
  llm: LlmAvailabilityStatus | null;
  mcp: McpAvailabilityStatus | null;
  redactionPolicy: RedactionPolicy;
}

export const LlmStatusBanner: React.FC<LlmStatusBannerProps> = ({ loading, llm, mcp, redactionPolicy }) => {
  if (loading) {
    return (
      <Stack direction="row" gap={1} alignItems="center">
        <Spinner size={14} />
        <span>Checking Grafana LLM App, MCP server, and RBAC capabilities...</span>
      </Stack>
    );
  }

  const llmReady = Boolean(llm?.installed && llm.enabled && llm.providerConfigured && llm.ok);

  return (
    <Stack direction="column" gap={1}>
      <InlineFieldRow>
        <Stack direction="row" gap={1} wrap="wrap" alignItems="center">
          <Badge
            text={llmReady ? 'Grafana LLM App: Ready' : 'Grafana LLM App: Unavailable (Deterministic Mode)'}
            color={llmReady ? 'green' : 'orange'}
            icon={llmReady ? 'check-circle' : 'exclamation-triangle'}
          />
          <Badge
            text={
              mcp?.connected
                ? `Grafana MCP: Connected (${mcp.toolCount} tools)`
                : 'Grafana MCP: Fallback to Grafana HTTP APIs'
            }
            color={mcp?.connected ? 'blue' : 'purple'}
            icon="plug"
          />
          <Badge
            text={
              redactionPolicy.enabled
                ? `Data Minimization & Redaction: Active${redactionPolicy.redactEmails ? ' (Secrets + Emails)' : ' (Secrets)'}`
                : 'Redaction: Disabled by Admin'
            }
            color={redactionPolicy.enabled ? 'green' : 'red'}
            icon="shield"
          />
        </Stack>
      </InlineFieldRow>

      {!llmReady && llm && (
        <Alert
          title="Grafana LLM App is not ready — running deterministic diagnostics only"
          severity="warning"
        >
          <div>{llm.error || 'LLM completions are disabled or unconfigured.'}</div>
          {llm.troubleshootingSteps.length > 0 && (
            <ul>
              {llm.troubleshootingSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
    </Stack>
  );
};
