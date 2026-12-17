import { useCallback, useEffect, useState } from 'react';
import {
  BackendHealthCapabilities,
  LlmAvailabilityStatus,
  McpAvailabilityStatus,
} from '../types';
import { detectLlmAvailability } from '../services/llm/llmService';
import { detectMcpAvailability } from '../services/mcp/mcpService';
import { fetchBackendCapabilities } from '../services/grafana/grafanaApi';

export interface PlatformStatusState {
  loading: boolean;
  llm: LlmAvailabilityStatus | null;
  mcp: McpAvailabilityStatus | null;
  capabilities: BackendHealthCapabilities | null;
  refresh: () => Promise<void>;
}

export function useLlmAndMcpStatus(enableMcp = true): PlatformStatusState {
  const [loading, setLoading] = useState(true);
  const [llmStatus, setLlmStatus] = useState<LlmAvailabilityStatus | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpAvailabilityStatus | null>(null);
  const [capabilities, setCapabilities] = useState<BackendHealthCapabilities | null>(null);

  const fetchStatus = useCallback(async () => {
    const [l, m, c] = await Promise.all([
      detectLlmAvailability(),
      detectMcpAvailability(enableMcp),
      fetchBackendCapabilities(),
    ]);
    return { l, m, c };
  }, [enableMcp]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const { l, m, c } = await fetchStatus();
      setLlmStatus(l);
      setMcpStatus(m);
      setCapabilities(c);
    } finally {
      setLoading(false);
    }
  }, [fetchStatus]);

  useEffect(() => {
    let active = true;
    void fetchStatus().then(({ l, m, c }) => {
      if (!active) {
        return;
      }
      setLlmStatus(l);
      setMcpStatus(m);
      setCapabilities(c);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchStatus]);

  return { loading, llm: llmStatus, mcp: mcpStatus, capabilities, refresh };
}
