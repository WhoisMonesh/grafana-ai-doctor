import { mcp } from '@grafana/llm';
import { callReadOnlyMcpTool, detectMcpAvailability } from './mcpService';

const mockConnect = jest.fn();
const mockListTools = jest.fn();
const mockCallTool = jest.fn();
const mockClose = jest.fn().mockResolvedValue(undefined);

jest.mock('@grafana/llm', () => ({
  mcp: {
    enabled: jest.fn(),
    streamableHTTPURL: jest.fn(() => new URL('http://localhost:3000/api/plugins/grafana-llm-app/resources/mcp/grafana')),
    StreamableHTTPClientTransport: jest.fn().mockImplementation(() => ({})),
    Client: jest.fn().mockImplementation(() => ({
      connect: mockConnect,
      listTools: mockListTools,
      callTool: mockCallTool,
      close: mockClose,
    })),
  },
}));

describe('services/mcp/mcpService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('falls back gracefully when MCP is disabled', async () => {
    (mcp.enabled as jest.Mock).mockResolvedValue(false);
    const status = await detectMcpAvailability(true);
    expect(status.enabled).toBe(false);
    expect(status.fallbackActive).toBe(true);
  });

  it('connects and discovers tools when MCP is enabled', async () => {
    (mcp.enabled as jest.Mock).mockResolvedValue(true);
    mockListTools.mockResolvedValue({ tools: [{ name: 'search_dashboards' }, { name: 'query_prometheus' }] });

    const status = await detectMcpAvailability(true);
    expect(status.connected).toBe(true);
    expect(status.toolCount).toBe(2);
    expect(status.toolNames).toContain('search_dashboards');
  });

  it('blocks non-read-only tools and only calls allowlisted read-only MCP tools', async () => {
    (mcp.enabled as jest.Mock).mockResolvedValue(true);
    mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

    const blocked = await callReadOnlyMcpTool('delete_dashboard', { uid: 'abc' }, true);
    expect(blocked.usedMcp).toBe(false);
    expect(mockCallTool).not.toHaveBeenCalled();

    const allowed = await callReadOnlyMcpTool('search_dashboards', { query: 'api' }, true);
    expect(allowed.usedMcp).toBe(true);
    expect(mockCallTool).toHaveBeenCalledTimes(1);
  });
});
