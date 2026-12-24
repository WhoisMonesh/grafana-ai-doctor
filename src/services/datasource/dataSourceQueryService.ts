import { DataFrame } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import {
  DiscoveredSchemaHints,
  NormalizedQueryResponse,
  QueryLanguage,
  SavedQueryRecord,
  TelemetryCapability,
  UniversalQueryRequest,
} from '../../types';
import { defaultProviderAdapterRegistry, ProviderAdapterRegistry } from './adapters/adapterRegistry';
import { defaultDataSourceDiscoveryService, DataSourceDiscoveryService } from './dataSourceDiscoveryService';
import { executePanelQueries, resolveTimeRangeMs } from './datasourceService';

const QUERY_HISTORY_KEY = 'grafana-ai-doctor:query-history:v1';
const SAVED_QUERIES_KEY = 'grafana-ai-doctor:saved-queries:v1';

const MUTATING_QUERY_PATTERNS: RegExp[] = [
  /^\s*(?:drop|delete|insert|update|alter|truncate|create|grant|revoke)\b/i,
  /_delete_by_query|_update_by_query|\/_bulk\b/i,
];

function extractFramesLogLines(frames: DataFrame[]): NormalizedQueryResponse['logLines'] {
  const lines: NormalizedQueryResponse['logLines'] = [];
  for (const frame of frames) {
    const rowCount = frame.length || 0;
    const fields = frame.fields ?? [];
    const timeField = fields.find((f) => f.type === 'time' || /time|@timestamp/i.test(f.name));
    const bodyField =
      fields.find((f) => /^(?:line|body|message|log|body\.value|raw)$/i.test(f.name)) ??
      fields.find((f) => f.type === 'string' && !/labels?|id/i.test(f.name));
    const levelField = fields.find((f) => /^(?:level|severity|severitytext|log\.level)$/i.test(f.name));
    const labelsField = fields.find((f) => f.name === 'labels' || f.type === 'other');

    for (let i = 0; i < Math.min(rowCount, 500); i++) {
      const lineText = bodyField?.values?.[i] !== undefined ? String(bodyField.values[i]) : '';
      if (!lineText) {
        continue;
      }
      const rawLabels = labelsField?.values?.[i];
      const labels: Record<string, string> = {};
      if (rawLabels && typeof rawLabels === 'object') {
        for (const [k, v] of Object.entries(rawLabels as Record<string, unknown>)) {
          if (v !== undefined && v !== null) {
            labels[k] = String(v);
          }
        }
      }
      for (const f of fields) {
        if (f !== timeField && f !== bodyField && f !== labelsField && f.values?.[i] !== undefined && f.values?.[i] !== null) {
          const val = String(f.values[i]);
          if (val.length <= 160 && !labels[f.name]) {
            labels[f.name] = val;
          }
        }
      }
      const tsVal = timeField?.values?.[i];
      lines.push({
        timestamp: tsVal ? new Date(Number(tsVal)).toISOString() : new Date().toISOString(),
        line: lineText,
        labels,
        level: levelField?.values?.[i] !== undefined ? String(levelField.values[i]) : labels.level || labels.SeverityText,
      });
    }
  }
  return lines;
}

/**
 * Unified, capability-aware query orchestrator across all configured Grafana data sources.
 * Preserves Grafana auth/TLS/RBAC, enforces read-only guards, prevents dialect mismatches,
 * supports request cancellation, and backs off cleanly on transient 5xx/rate-limit errors.
 */
export class DataSourceQueryService {
  private activeControllers = new Map<string, AbortController>();

  constructor(
    private readonly discovery: DataSourceDiscoveryService = defaultDataSourceDiscoveryService,
    private readonly registry: ProviderAdapterRegistry = defaultProviderAdapterRegistry
  ) {}

  cancelQuery(requestKey: string): void {
    const ctrl = this.activeControllers.get(requestKey);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(requestKey);
    }
  }

  validateReadOnlyAndDialect(
    datasourceType: string,
    capability: TelemetryCapability,
    language: QueryLanguage,
    expression: string
  ): { valid: boolean; error?: string } {
    for (const pat of MUTATING_QUERY_PATTERNS) {
      if (pat.test(expression)) {
        return {
          valid: false,
          error: 'Read-only policy violation: mutating or destructive statements are blocked in Grafana AI Doctor.',
        };
      }
    }

    const lowerType = datasourceType.toLowerCase();
    // Guard against sending PromQL to a log-only source or LogQL to Prometheus
    if (language === 'promql' && (/loki|opensearch|elastic/.test(lowerType) || capability === 'logs')) {
      return {
        valid: false,
        error: `Dialect mismatch: PromQL cannot execute against ${datasourceType} (${capability}).`,
      };
    }
    if (language === 'logql' && /prometheus|mimir|victoriametrics/.test(lowerType)) {
      return {
        valid: false,
        error: `Dialect mismatch: LogQL is unsupported on Prometheus/Mimir (${datasourceType}).`,
      };
    }
    return { valid: true };
  }

  async executeQuery(
    req: UniversalQueryRequest,
    requestKey?: string
  ): Promise<NormalizedQueryResponse> {
    const startedAt = Date.now();
    const dsRecord = this.discovery.getByUid(req.datasourceUid);
    const dsType = req.datasourceType || dsRecord?.type || 'unknown';
    const capability = req.capability || (dsRecord?.supportedCapabilities[0] ?? 'metrics');
    const adapter = this.registry.resolveAdapter({
      uid: req.datasourceUid,
      name: dsRecord?.name || req.datasourceUid,
      type: dsType,
      meta: dsRecord?.meta,
    });
    const capDetail = dsRecord?.capabilities[capability];
    const language: QueryLanguage = req.language || capDetail?.languages[0] || adapter.supportedLanguages[0] || 'native';

    if (capDetail && capDetail.status === 'unsupported') {
      return this.buildErrorResponse(
        req.datasourceUid,
        dsType,
        capability,
        language,
        [`Capability "${capability}" is unsupported on "${dsRecord?.name || req.datasourceUid}" (${dsType}): ${capDetail.reason}`],
        Date.now() - startedAt
      );
    }

    const guard = this.validateReadOnlyAndDialect(dsType, capability, language, req.expression || '');
    if (!guard.valid) {
      return this.buildErrorResponse(
        req.datasourceUid,
        dsType,
        capability,
        language,
        [guard.error || 'Query validation failed.'],
        Date.now() - startedAt
      );
    }

    if (requestKey) {
      this.cancelQuery(requestKey);
    }
    const ctrl = new AbortController();
    const combinedSignal = req.signal;
    if (combinedSignal?.aborted) {
      ctrl.abort();
    } else if (combinedSignal) {
      combinedSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    if (requestKey) {
      this.activeControllers.set(requestKey, ctrl);
    }

    const rawTarget = adapter.buildQueryPayload({
      refId: req.refId || 'A',
      datasourceUid: req.datasourceUid,
      datasourceType: dsType,
      capability,
      expression: req.expression,
      language,
      maxLines: req.maxLines,
      maxDataPoints: req.maxDataPoints,
      editorOptions: req.editorOptions,
      rawTarget: req.rawTarget,
    });

    let lastOutcome: Awaited<ReturnType<typeof executePanelQueries>> | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (ctrl.signal.aborted) {
        break;
      }
      lastOutcome = await executePanelQueries(
        [
          {
            refId: req.refId || 'A',
            datasourceUid: req.datasourceUid,
            datasourceType: dsType,
            rawExpr: req.expression,
            rawTarget,
          },
        ],
        req.datasourceUid,
        req.from,
        req.to,
        req.scopedVars,
        {
          maxDataPoints: req.maxDataPoints,
          maxLines: req.maxLines,
          signal: ctrl.signal,
        }
      );

      const errText = lastOutcome.errors.join(' ');
      const transient = lastOutcome.status === 'error' && /\b(?:429|502|503|504|timeout|temporarily)\b/i.test(errText);
      if (!transient || attempt === 1) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }

    if (requestKey) {
      this.activeControllers.delete(requestKey);
    }

    const normalized = this.normalizeResponse(
      lastOutcome!,
      req.datasourceUid,
      dsType,
      capability,
      language,
      Date.now() - startedAt
    );

    if (req.expression.trim()) {
      this.recordQueryHistory({
        id: `hist-${Date.now().toString(36)}`,
        name: req.expression.slice(0, 60),
        datasourceUid: req.datasourceUid,
        datasourceType: dsType,
        capability,
        language,
        expression: req.expression,
        editorOptions: req.editorOptions,
        createdAt: new Date().toISOString(),
      });
    }

    return normalized;
  }

  normalizeResponse(
    outcome: Awaited<ReturnType<typeof executePanelQueries>>,
    datasourceUid: string,
    datasourceType: string,
    capability: TelemetryCapability,
    language: QueryLanguage,
    durationMs: number
  ): NormalizedQueryResponse {
    const errors = this.handleErrors(outcome.errors);
    const logLines = capability === 'logs' ? extractFramesLogLines(outcome.frames) : [];
    return {
      status: outcome.status,
      datasourceUid,
      datasourceType,
      capability,
      language,
      frames: outcome.frames,
      errors,
      partialWarnings: outcome.partialWarnings,
      durationMs: outcome.queryDurationMs ?? durationMs,
      totalRows: outcome.summary.totalRows,
      logLines,
      numericSeriesCount: outcome.summary.numericStats.length,
      latestSampleTimestamp: outcome.latestSampleTimestamp,
    };
  }

  handleErrors(errors: string[]): string[] {
    return errors.map((e) => {
      if (/\b(?:401|403)\b|unauthorized|forbidden/i.test(e)) {
        return `Permission denied: ${e}. Verify Grafana RBAC permissions for this data source.`;
      }
      if (/\b(?:502|503|504)\b|econnrefused|network/i.test(e)) {
        return `Data source connection unavailable: ${e}`;
      }
      return e;
    });
  }

  async discoverSchema(
    datasourceUid: string,
    datasourceType: string,
    from = 'now-1h',
    to = 'now'
  ): Promise<DiscoveredSchemaHints> {
    const lower = datasourceType.toLowerCase();
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);

    if (/prometheus|mimir|victoriametrics/.test(lower)) {
      const startSec = String(Math.floor(fromMs / 1000));
      const endSec = String(Math.floor(toMs / 1000));
      const [metricsResp, labelsResp] = await Promise.all([
        getBackendSrv()
          .get<{ data?: string[] }>(
            `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/label/__name__/values?start=${startSec}&end=${endSec}`
          )
          .catch(() => ({ data: [] as string[] })),
        getBackendSrv()
          .get<{ data?: string[] }>(
            `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/api/v1/labels?start=${startSec}&end=${endSec}`
          )
          .catch(() => ({ data: [] as string[] })),
      ]);
      return {
        metrics: (metricsResp?.data ?? []).slice(0, 200),
        labelsOrFields: (labelsResp?.data ?? []).filter((l) => l !== '__name__').slice(0, 100),
        indicesOrNamespaces: [],
        services: [],
      };
    }

    if (/opensearch|elastic/.test(lower)) {
      const mapping = await getBackendSrv()
        .get<Record<string, { mappings?: { properties?: Record<string, unknown> } }>>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/_mapping`
        )
        .catch(() => ({} as Record<string, { mappings?: { properties?: Record<string, unknown> } }>));
      const indices = Object.keys(mapping ?? {});
      const fields = new Set<string>();
      const numericMetrics = new Set<string>();
      const walk = (props: Record<string, unknown> | undefined, prefix = '') => {
        if (!props) {
          return;
        }
        for (const [k, v] of Object.entries(props)) {
          const full = prefix ? `${prefix}.${k}` : k;
          const node = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
          if (node?.properties && typeof node.properties === 'object') {
            walk(node.properties as Record<string, unknown>, full);
          } else if (!k.startsWith('_')) {
            fields.add(full);
            const t = String(node?.type || '');
            if (['long', 'integer', 'float', 'double', 'scaled_float', 'half_float'].includes(t)) {
              numericMetrics.add(full);
            }
          }
        }
      };
      Object.values(mapping ?? {}).forEach((meta) => walk(meta?.mappings?.properties));
      return {
        metrics: Array.from(numericMetrics).slice(0, 150),
        labelsOrFields: Array.from(fields).slice(0, 150),
        indicesOrNamespaces: indices.slice(0, 50),
        services: [],
      };
    }

    if (/loki/.test(lower)) {
      const labelsResp = await getBackendSrv()
        .get<{ data?: string[] }>(
          `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/loki/api/v1/labels?start=${fromMs * 1_000_000}&end=${toMs * 1_000_000}`
        )
        .catch(() => ({ data: [] as string[] }));
      return {
        metrics: ['count_over_time', 'rate', 'bytes_over_time'],
        labelsOrFields: (labelsResp?.data ?? []).filter((l) => !l.startsWith('__')).slice(0, 100),
        indicesOrNamespaces: [],
        services: [],
      };
    }

    return { metrics: [], labelsOrFields: [], indicesOrNamespaces: [], services: [] };
  }

  getQueryHistory(): SavedQueryRecord[] {
    try {
      const raw = window.localStorage.getItem(QUERY_HISTORY_KEY);
      return raw ? (JSON.parse(raw) as SavedQueryRecord[]) : [];
    } catch {
      return [];
    }
  }

  private recordQueryHistory(entry: SavedQueryRecord): void {
    try {
      const existing = this.getQueryHistory().filter(
        (h) => !(h.datasourceUid === entry.datasourceUid && h.expression === entry.expression)
      );
      window.localStorage.setItem(QUERY_HISTORY_KEY, JSON.stringify([entry, ...existing].slice(0, 25)));
    } catch {
      // Ignore storage errors
    }
  }

  getSavedQueries(): SavedQueryRecord[] {
    try {
      const raw = window.localStorage.getItem(SAVED_QUERIES_KEY);
      return raw ? (JSON.parse(raw) as SavedQueryRecord[]) : [];
    } catch {
      return [];
    }
  }

  saveQuery(record: Omit<SavedQueryRecord, 'id' | 'createdAt'>): SavedQueryRecord[] {
    const next: SavedQueryRecord = {
      ...record,
      id: `sq-${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
    };
    const updated = [next, ...this.getSavedQueries()].slice(0, 50);
    try {
      window.localStorage.setItem(SAVED_QUERIES_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage errors
    }
    return updated;
  }

  deleteSavedQuery(id: string): SavedQueryRecord[] {
    const updated = this.getSavedQueries().filter((q) => q.id !== id);
    try {
      window.localStorage.setItem(SAVED_QUERIES_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage errors
    }
    return updated;
  }

  private buildErrorResponse(
    datasourceUid: string,
    datasourceType: string,
    capability: TelemetryCapability,
    language: QueryLanguage,
    errors: string[],
    durationMs: number
  ): NormalizedQueryResponse {
    return {
      status: 'error',
      datasourceUid,
      datasourceType,
      capability,
      language,
      frames: [],
      errors,
      partialWarnings: [],
      durationMs,
      totalRows: 0,
      logLines: [],
      numericSeriesCount: 0,
    };
  }
}

export const defaultDataSourceQueryService = new DataSourceQueryService();
