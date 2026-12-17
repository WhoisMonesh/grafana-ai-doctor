import { mcp } from '@grafana/llm';
import { McpAvailabilityStatus } from '../../types';
import { PLUGIN_ID } from '../../constants';

export interface McpToolExecutionResult {
  usedMcp: boolean;
  data?: unknown;
  error?: string;
}

const READ_ONLY_ALLOWED_TOOLS = new Set([
  'search_dashboards',
  'get_dashboard_by_uid',
  'get_dashboard_summary',
  'list_datasources',
  'get_datasource_by_uid',
  'list_prometheus_metric_names',
  'list_prometheus_label_names',
  'list_prometheus_label_values',
  'query_prometheus',
  'query_loki_logs',
  'list_alert_rules',
]);

/**
 * Probes optional Grafana MCP availability via @grafana/llm without failing if disabled or <0.22.
 */
export async function detectMcpAvailability(enableMcpSetting = true): Promise<McpAvailabilityStatus> {
  if (!enableMcpSetting) {
    return {
      enabled: false,
      connected: false,
      toolCount: 0,
      toolNames: [],
      fallbackActive: true,
      error: 'MCP integration is disabled in Grafana AI Doctor configuration.',
    };
  }

  try {
    const enabled = await mcp.enabled();
    if (!enabled) {
      return {
        enabled: false,
        connected: false,
        toolCount: 0,
        toolNames: [],
        fallbackActive: true,
        error: 'Grafana MCP server is not enabled in Grafana LLM App (requires grafana-llm-app >= 0.22). Using Grafana HTTP/datasource APIs.',
      };
    }

    const transport = new mcp.StreamableHTTPClientTransport(mcp.streamableHTTPURL());
    const client = new mcp.Client({
      name: PLUGIN_ID,
      version: '1.0.0',
    });

    await client.connect(transport);
    try {
      const toolsResp = await client.listTools();
      const toolNames = (toolsResp?.tools ?? []).map((t) => t.name);
      return {
        enabled: true,
        connected: true,
        toolCount: toolNames.length,
        toolNames,
        fallbackActive: false,
      };
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (err: unknown) {
    return {
      enabled: false,
      connected: false,
      toolCount: 0,
      toolNames: [],
      fallbackActive: true,
      error: err instanceof Error ? err.message : 'MCP unavailable; using Grafana API fallback.',
    };
  }
}

/**
 * Calls only documented, read-only Grafana MCP tools when available; returns usedMcp=false on fallback.
 */
export async function callReadOnlyMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  enableMcpSetting = true
): Promise<McpToolExecutionResult> {
  if (!enableMcpSetting || !READ_ONLY_ALLOWED_TOOLS.has(toolName)) {
    return { usedMcp: false };
  }

  try {
    const enabled = await mcp.enabled();
    if (!enabled) {
      return { usedMcp: false };
    }

    const transport = new mcp.StreamableHTTPClientTransport(mcp.streamableHTTPURL());
    const client = new mcp.Client({
      name: PLUGIN_ID,
      version: '1.0.0',
    });

    await client.connect(transport);
    try {
      const result = await client.callTool({ name: toolName, arguments: args });
      return {
        usedMcp: true,
        data: result,
      };
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (err: unknown) {
    return {
      usedMcp: false,
      error: err instanceof Error ? err.message : 'MCP tool invocation failed',
    };
  }
}
