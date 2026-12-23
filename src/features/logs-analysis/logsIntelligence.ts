import { DataFrame } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import { ConfidenceLevel, LogCluster, LogsAnalysisResult, RedactionPolicy, SeverityLevel } from '../../types';
import { executePanelQueries, resolveTimeRangeMs } from '../../services/datasource/datasourceService';
import { normalizeTelemetryLabels } from '../../services/correlation/labelNormalizer';
import { redactTelemetryText } from '../../utils/security';

export type LogFocusPreset = 'errors' | 'all' | 'crashes_oom' | 'disk_io' | 'timeouts_db' | 'auth';

export function isOpenSearchLike(datasourceType?: string): boolean {
  return Boolean(datasourceType && /opensearch|elastic/i.test(datasourceType));
}

export interface LogQueryBuilderParams {
  labelName?: string;
  labelValue?: string;
  secondaryLabelName?: string;
  secondaryLabelValue?: string;
  focusPreset?: LogFocusPreset;
  includeText?: string;
  excludeText?: string;
  useRegex?: boolean;
  caseInsensitive?: boolean;
  fallbackLabels?: string[];
}

export async function discoverLokiLabels(
  datasourceUid: string,
  from = 'now-1h',
  to = 'now'
): Promise<string[]> {
  try {
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);
    const params = new URLSearchParams({
      start: String(fromMs * 1_000_000),
      end: String(toMs * 1_000_000),
    });
    const resp = await getBackendSrv().get<{ status?: string; data?: string[] }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/loki/api/v1/labels?${params.toString()}`
    );
    return (resp?.data ?? []).filter((l) => !l.startsWith('__'));
  } catch {
    return [];
  }
}

export async function discoverLokiLabelValues(
  datasourceUid: string,
  labelName: string,
  from = 'now-1h',
  to = 'now'
): Promise<string[]> {
  if (!labelName) {
    return [];
  }
  try {
    const { fromMs, toMs } = resolveTimeRangeMs(from, to);
    const params = new URLSearchParams({
      start: String(fromMs * 1_000_000),
      end: String(toMs * 1_000_000),
    });
    const resp = await getBackendSrv().get<{ status?: string; data?: string[] }>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/loki/api/v1/label/${encodeURIComponent(labelName)}/values?${params.toString()}`
    );
    return (resp?.data ?? []).slice(0, 150);
  } catch {
    return [];
  }
}

const openSearchKeywordFieldsCache = new Map<string, Set<string>>();

function collectMappingFields(
  props: unknown,
  prefix = '',
  out = new Set<string>(),
  keywordRequired = new Set<string>()
): string[] {
  if (!props || typeof props !== 'object') {
    return Array.from(out);
  }
  for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
    const full = prefix ? `${prefix}.${k}` : k;
    const obj = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    if (obj && obj.properties) {
      collectMappingFields(obj.properties, full, out, keywordRequired);
    } else if (!k.startsWith('_')) {
      out.add(full);
      const subFields = obj?.fields && typeof obj.fields === 'object' ? (obj.fields as Record<string, unknown>) : null;
      if (obj?.type === 'text' && subFields && 'keyword' in subFields) {
        keywordRequired.add(full);
      }
    }
  }
  return Array.from(out);
}

export async function discoverOpenSearchFields(datasourceUid: string): Promise<string[]> {
  try {
    const resp = await getBackendSrv().get<Record<string, { mappings?: { properties?: unknown } }>>(
      `/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/_mapping`
    );
    const fields = new Set<string>();
    const kwSet = new Set<string>();
    for (const indexMeta of Object.values(resp ?? {})) {
      for (const f of collectMappingFields(indexMeta?.mappings?.properties, '', new Set<string>(), kwSet)) {
        fields.add(f);
      }
    }
    if (kwSet.size > 0) {
      openSearchKeywordFieldsCache.set(datasourceUid, kwSet);
    }
    return Array.from(fields).filter((f) => !/@timestamp|body|message|log|raw/i.test(f)).slice(0, 60);
  } catch {
    return [];
  }
}

export async function discoverOpenSearchFieldValues(datasourceUid: string, fieldName: string): Promise<string[]> {
  if (!fieldName) {
    return [];
  }
  const kwCache = openSearchKeywordFieldsCache.get(datasourceUid);
  const preferKeywordFirst =
    Boolean(kwCache?.has(fieldName)) ||
    /^(?:Attributes|Resource)\./i.test(fieldName) ||
    fieldName === 'SeverityText';
  const candidates = fieldName.endsWith('.keyword')
    ? [fieldName]
    : preferKeywordFirst
      ? [`${fieldName}.keyword`, fieldName]
      : [fieldName, `${fieldName}.keyword`];

  for (const aggField of candidates) {
    try {
      const resp = await getBackendSrv().post<{
        aggregations?: { vals?: { buckets?: Array<{ key?: unknown }> } };
      }>(`/api/datasources/proxy/uid/${encodeURIComponent(datasourceUid)}/_search`, {
        size: 0,
        aggs: {
          vals: {
            terms: { field: aggField, size: 60 },
          },
        },
      });
      const buckets = resp?.aggregations?.vals?.buckets ?? [];
      if (buckets.length > 0) {
        return buckets.map((b) => String(b.key ?? '')).filter(Boolean);
      }
    } catch {
      // Try fallback subfield cleanly
    }
  }
  return [];
}

export async function discoverLogLabelsForDatasource(
  datasourceUid: string,
  datasourceType: string,
  from = 'now-1h',
  to = 'now'
): Promise<string[]> {
  if (isOpenSearchLike(datasourceType)) {
    return discoverOpenSearchFields(datasourceUid);
  }
  return discoverLokiLabels(datasourceUid, from, to);
}

export async function discoverLogLabelValuesForDatasource(
  datasourceUid: string,
  datasourceType: string,
  labelOrField: string,
  from = 'now-1h',
  to = 'now'
): Promise<string[]> {
  if (isOpenSearchLike(datasourceType)) {
    return discoverOpenSearchFieldValues(datasourceUid, labelOrField);
  }
  return discoverLokiLabelValues(datasourceUid, labelOrField, from, to);
}

export function buildLogqlFromFilters(p: LogQueryBuilderParams): string {
  const matchers: string[] = [];
  if (p.labelName && p.labelValue) {
    matchers.push(`${p.labelName}="${p.labelValue.replace(/"/g, '\\"')}"`);
  } else if (p.labelName) {
    matchers.push(`${p.labelName}=~".+"`);
  }

  if (p.secondaryLabelName && p.secondaryLabelValue) {
    matchers.push(`${p.secondaryLabelName}="${p.secondaryLabelValue.replace(/"/g, '\\"')}"`);
  }

  if (matchers.length === 0) {
    const preferred = ['service_name', 'app', 'namespace', 'job', 'container', 'host', 'filename'];
    const bestLabel = preferred.find((l) => p.fallbackLabels?.includes(l)) || p.fallbackLabels?.[0] || 'job';
    matchers.push(`${bestLabel}=~".+"`);
  }

  let expr = `{${matchers.join(', ')}}`;

  const presetRegex: Record<LogFocusPreset, string | null> = {
    all: null,
    errors: '(?i)(error|err|fatal|critical|exception|panic|fail|warn)',
    crashes_oom: '(?i)(out of memory|oomkill|killed process|panic:|segfault|crashloop|fatal)',
    disk_io: '(?i)(no space left|enospc|disk full|volume full|read-only file system|i/o error|quota exceeded|write error)',
    timeouts_db: '(?i)(timeout|timed out|deadline exceeded|connection refused|deadlock|too many connections|pool exhausted|sqlstate)',
    auth: '(?i)(unauthorized|forbidden|authentication failed|invalid token|401|403)',
  };

  const preset = presetRegex[p.focusPreset ?? 'errors'];
  if (preset) {
    expr += ` |~ "${preset}"`;
  }

  const inc = (p.includeText || '').trim();
  if (inc) {
    const escaped = inc.replace(/"/g, '\\"');
    if (p.useRegex) {
      expr += ` |~ "${p.caseInsensitive ? '(?i)' : ''}${escaped}"`;
    } else if (p.caseInsensitive) {
      expr += ` |~ "(?i)${escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`;
    } else {
      expr += ` |= "${escaped}"`;
    }
  }

  const exc = (p.excludeText || '').trim();
  if (exc) {
    const escaped = exc.replace(/"/g, '\\"');
    if (p.useRegex) {
      expr += ` !~ "${p.caseInsensitive ? '(?i)' : ''}${escaped}"`;
    } else {
      expr += ` != "${escaped}"`;
    }
  }

  return expr;
}

export function buildLuceneQueryFromFilters(p: LogQueryBuilderParams): string {
  const clauses: string[] = [];
  if (p.labelName && p.labelValue) {
    clauses.push(`${p.labelName}:"${p.labelValue.replace(/"/g, '\\"')}"`);
  }
  if (p.secondaryLabelName && p.secondaryLabelValue) {
    clauses.push(`${p.secondaryLabelName}:"${p.secondaryLabelValue.replace(/"/g, '\\"')}"`);
  }

  const presetLucene: Record<LogFocusPreset, string | null> = {
    all: null,
    errors: '(SeverityText:(ERROR OR FATAL OR CRITICAL OR WARN) OR severityText:(ERROR OR FATAL OR CRITICAL OR WARN) OR level:(error OR fatal OR critical OR warn) OR error OR exception OR fail OR timeout)',
    crashes_oom: '("out of memory" OR oomkill OR panic OR segfault OR crashloop OR fatal)',
    disk_io: '("no space left" OR enospc OR "disk full" OR "disk space critical" OR "read-only file system" OR write_buffer_stalled)',
    timeouts_db: '(timeout OR "timed out" OR "deadline exceeded" OR "connection refused" OR deadlock OR "too many connections" OR pool OR sqlstate)',
    auth: '(unauthorized OR forbidden OR "authentication failed" OR "invalid token" OR 401 OR 403)',
  };

  const preset = presetLucene[p.focusPreset ?? 'errors'];
  if (preset) {
    clauses.push(preset);
  }
  const inc = (p.includeText || '').trim();
  if (inc) {
    clauses.push(p.useRegex ? `/${inc.replace(/\//g, '\\/')}/` : `"${inc.replace(/"/g, '\\"')}"`);
  }
  const exc = (p.excludeText || '').trim();
  if (exc) {
    clauses.push(`NOT "${exc.replace(/"/g, '\\"')}"`);
  }
  return clauses.length > 0 ? clauses.join(' AND ') : '*';
}

export function buildLogQueryForDatasource(datasourceType: string | undefined, p: LogQueryBuilderParams): string {
  if (isOpenSearchLike(datasourceType)) {
    return buildLuceneQueryFromFilters(p);
  }
  return buildLogqlFromFilters(p);
}

export interface RunLogsOptions {
  maxLines?: number;
  datasourceType?: string;
  includeBaselineComparison?: boolean;
  signal?: AbortSignal;
}

export async function runLogsIntelligence(
  datasourceUid: string,
  datasourceName: string,
  logqlQuery: string,
  redactionPolicy: RedactionPolicy,
  from = 'now-1h',
  to = 'now',
  options: RunLogsOptions = {}
): Promise<LogsAnalysisResult> {
  const dsType = options.datasourceType || 'loki';
  const isOs = isOpenSearchLike(dsType);
  const maxLines = Math.max(200, Math.min(5000, options.maxLines ?? 1000));
  let safeQuery = logqlQuery.trim();

  if (isOs && /^\{[^}]*\}/.test(safeQuery)) {
    // Translate accidental LogQL selector into valid OpenSearch Lucene wildcard/service filter
    const svcMatch = safeQuery.match(/(?:service_name|service|app|job)="([^"]+)"/);
    safeQuery = buildLuceneQueryFromFilters({
      labelName: svcMatch ? 'resource.service.name' : undefined,
      labelValue: svcMatch?.[1],
      focusPreset: 'errors',
    });
  } else if (!safeQuery || /^\{job=~"\.\+"\}$/.test(safeQuery)) {
    const labels = await discoverLogLabelsForDatasource(datasourceUid, dsType, from, to);
    safeQuery = buildLogQueryForDatasource(dsType, { fallbackLabels: labels, focusPreset: 'errors' });
  }

  const targetPayload = isOs
    ? {
        query: safeQuery,
        queryType: 'lucene',
        timeField: '@timestamp',
        metrics: [{ id: '1', type: 'logs', settings: { limit: String(maxLines) } }],
      }
    : { expr: safeQuery, maxLines, queryType: 'range' };

  let outcome = await executePanelQueries(
    [{ refId: 'A', datasourceUid, datasourceType: dsType, rawExpr: safeQuery, rawTarget: targetPayload }],
    datasourceUid,
    from,
    to,
    undefined,
    { maxLines, signal: options.signal }
  );

  if (outcome.status === 'empty' && !logqlQuery.trim().startsWith('__no_retry')) {
    const simplified = isOs
      ? safeQuery.includes(' AND ')
        ? safeQuery.split(' AND ')[0].trim()
        : safeQuery !== '*'
          ? '*'
          : ''
      : /(\|\=|\|\~)/.test(safeQuery)
        ? safeQuery.split(/\s*(?:\|\=|\|\~|\!\=|\!\~)/)[0]?.trim() || ''
        : '';
    if (simplified && simplified !== safeQuery) {
      const retryTarget = isOs
        ? {
            query: simplified,
            queryType: 'lucene',
            timeField: '@timestamp',
            metrics: [{ id: '1', type: 'logs', settings: { limit: String(maxLines) } }],
          }
        : { expr: simplified, maxLines, queryType: 'range' };
      const retryOutcome = await executePanelQueries(
        [{ refId: 'A', datasourceUid, datasourceType: dsType, rawExpr: simplified, rawTarget: retryTarget }],
        datasourceUid,
        from,
        to,
        undefined,
        { maxLines, signal: options.signal }
      );
      if (retryOutcome.frames.length > 0 && retryOutcome.summary.totalRows > 0) {
        outcome = retryOutcome;
        safeQuery = simplified;
      }
    }
  }

  if (outcome.status === 'error' && outcome.frames.length === 0) {
    throw new Error(outcome.errors.join('; ') || 'Log query execution failed');
  }

  // Optional equal-duration baseline window comparison (best-effort)
  let baselineResult: LogsAnalysisResult | null = null;
  if (options.includeBaselineComparison !== false && !options.signal?.aborted) {
    const baseTargetPayload = isOs
      ? {
          query: safeQuery,
          queryType: 'lucene',
          timeField: '@timestamp',
          metrics: [{ id: '1', type: 'logs', settings: { limit: String(Math.min(500, maxLines)) } }],
        }
      : { expr: safeQuery, maxLines: Math.min(500, maxLines), queryType: 'range' };
    try {
      const { fromMs, toMs } = resolveTimeRangeMs(from, to);
      const spanMs = Math.min(6 * 3_600_000, Math.max(60_000, toMs - fromMs));
      const baseFrom = String(fromMs - spanMs);
      const baseTo = String(fromMs);
      const baseOutcome = await executePanelQueries(
        [{ refId: 'B', datasourceUid, datasourceType: dsType, rawExpr: safeQuery, rawTarget: baseTargetPayload }],
        datasourceUid,
        baseFrom,
        baseTo,
        undefined,
        { maxLines: Math.min(500, maxLines), signal: options.signal }
      );
      if (baseOutcome.frames.length > 0) {
        baselineResult = clusterAndMinimizeLogs(
          datasourceUid,
          datasourceName,
          safeQuery,
          baseOutcome.frames,
          redactionPolicy,
          Math.min(500, maxLines)
        );
      }
    } catch {
      // Baseline comparison is optional; never block primary log analysis
    }
  }

  const primary = clusterAndMinimizeLogs(datasourceUid, datasourceName, safeQuery, outcome.frames, redactionPolicy, maxLines, dsType);

  if (baselineResult) {
    const baseByFp = new Map(baselineResult.clusters.map((c) => [c.fingerprint, c]));
    primary.baselineTotalLines = baselineResult.totalLinesAnalyzed;
    primary.baselineErrorCount = baselineResult.errorLineCount;
    for (const cluster of primary.clusters) {
      const prev = baseByFp.get(cluster.fingerprint);
      cluster.baselineCount = prev ? prev.count : 0;
      cluster.isNewSignature = !prev && cluster.count > 0;
      cluster.changePercent =
        prev && prev.count > 0 ? Number((((cluster.count - prev.count) / prev.count) * 100).toFixed(1)) : null;
    }
  }

  return primary;
}

interface ParsedLogFields {
  text: string;
  service?: string;
  namespace?: string;
  podOrInstance?: string;
  exceptionType?: string;
  errorCode?: string;
  httpStatus?: string;
  traceId?: string;
  requestId?: string;
  explicitLevel?: string;
}

function parseStructuredLogFields(rawLine: string): ParsedLogFields {
  const result: ParsedLogFields = { text: rawLine };
  const firstLine = rawLine.split('\n')[0]?.trim() || '';

  // JSON structured log parsing (supports single-line JSON and JSON with appended multiline stack frames)
  if (firstLine.startsWith('{') && firstLine.endsWith('}')) {
    try {
      const parsed = JSON.parse(firstLine) as Record<string, unknown>;
      const resObj = (parsed.resource && typeof parsed.resource === 'object' ? parsed.resource : {}) as Record<string, unknown>;
      const attrObj = (parsed.attributes && typeof parsed.attributes === 'object' ? parsed.attributes : {}) as Record<string, unknown>;
      const msg = parsed.body ?? parsed.msg ?? parsed.message ?? parsed.error ?? parsed.log;
      if (typeof msg === 'string' && msg.trim()) {
        const rest = rawLine.slice(firstLine.length).trim();
        result.text = rest ? `${msg}\n${rest}` : msg;
      }
      result.explicitLevel = String(parsed.severityText ?? parsed.level ?? parsed.severity ?? '').toLowerCase() || undefined;
      result.service =
        String(
          parsed['resource.service.name'] ??
            resObj['service.name'] ??
            parsed['service.name'] ??
            parsed.service ??
            parsed.service_name ??
            parsed.app ??
            ''
        ).trim() || undefined;
      result.namespace =
        String(
          parsed['resource.k8s.namespace.name'] ??
            resObj['k8s.namespace.name'] ??
            parsed['k8s.namespace.name'] ??
            parsed.namespace ??
            parsed.k8s_namespace ??
            ''
        ).trim() || undefined;
      result.podOrInstance =
        String(
          parsed['resource.k8s.pod.name'] ??
            resObj['k8s.pod.name'] ??
            parsed['k8s.pod.name'] ??
            parsed.pod ??
            parsed.instance ??
            parsed.host ??
            ''
        ).trim() || undefined;
      result.exceptionType =
        String(attrObj['exception.type'] ?? parsed['exception.type'] ?? parsed.exception ?? parsed.error_type ?? parsed.errType ?? '').trim() || undefined;
      result.errorCode = String(parsed.code ?? parsed.error_code ?? parsed.sqlstate ?? '').trim() || undefined;
      result.httpStatus =
        String(attrObj['http.response.status_code'] ?? parsed['http.response.status_code'] ?? parsed.status ?? parsed.status_code ?? parsed.http_status ?? '').trim() ||
        undefined;
      result.traceId = String(parsed.traceId ?? parsed.trace_id ?? parsed.traceID ?? '').trim() || undefined;
      result.requestId = String(parsed.requestId ?? parsed.request_id ?? parsed.req_id ?? '').trim() || undefined;
    } catch {
      // Fallback to text/logfmt parsing
    }
  }

  // logfmt key=value extraction when not found in JSON
  if (!result.traceId) {
    const traceMatch = rawLine.match(/\b(?:trace_?[iI][dD])="?([a-fA-F0-9]{16,32})"?/);
    if (traceMatch) {
      result.traceId = traceMatch[1];
    }
  }
  if (!result.requestId) {
    const reqMatch = rawLine.match(/\b(?:req(?:uest)?_?[iI][dD]|correlation_?[iI][dD])="?([a-zA-Z0-9._-]{6,64})"?/);
    if (reqMatch) {
      result.requestId = reqMatch[1];
    }
  }
  if (!result.exceptionType) {
    const excMatch = rawLine.match(/\b([A-Z][A-Za-z0-9]*(?:Exception|Error|Panic|Timeout|Fault))\b/);
    if (excMatch) {
      result.exceptionType = excMatch[1];
    }
  }
  if (!result.errorCode) {
    const codeMatch = rawLine.match(/\b(?:SQLSTATE|errno|code)[=:\s]+([A-Z0-9_]{3,16})\b/i);
    if (codeMatch) {
      result.errorCode = codeMatch[1];
    }
  }
  if (!result.httpStatus) {
    const statusMatch = rawLine.match(/\b(?:status|http_status|status_code)[=:\s]+(4\d{2}|5\d{2})\b/i);
    if (statusMatch) {
      result.httpStatus = statusMatch[1];
    }
  }

  return result;
}

function foldMultilineEntries(entries: Array<{ ts: string; line: string; labels: Record<string, string>; explicitLevel: string }>): Array<{ ts: string; line: string; labels: Record<string, string>; explicitLevel: string }> {
  const folded: Array<{ ts: string; line: string; labels: Record<string, string>; explicitLevel: string }> = [];
  for (const item of entries) {
    const isContinuation =
      folded.length > 0 &&
      /^(?:at\s+|\s+at\s+|\t|\s{2,}\S|Caused by:|Traceback\s*\(|File\s+"|goroutine\s+\d+|\.\.\.\s+\d+\s+more)/i.test(
        item.line
      );
    if (isContinuation && folded[folded.length - 1].line.length < 1800) {
      folded[folded.length - 1].line += `\n${item.line.trim()}`;
    } else {
      folded.push(item);
    }
  }
  return folded;
}

export function clusterAndMinimizeLogs(
  datasourceUid: string,
  datasourceName: string,
  queryUsed: string,
  frames: DataFrame[],
  redactionPolicy: RedactionPolicy,
  maxLines = 2500,
  datasourceType = 'loki'
): LogsAnalysisResult {
  let rawLinesSeen = 0;
  const rawEntries: Array<{ ts: string; line: string; labels: Record<string, string>; explicitLevel: string }> = [];

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === 'time' || f.name.toLowerCase().includes('time'));
    const bodyField =
      frame.fields.find((f) => /^(Line|line|Body|body|Body\.value|body\.value|message|msg|log|log\.original|event\.original|content|_source)$/i.test(f.name)) ||
      frame.fields.find((f) => f.type === 'string' && !/^(id|_id|tsNs|labels|SeverityText|TraceId|SpanId)$/i.test(f.name)) ||
      frame.fields.find((f) => f.type === 'string');
    const labelsField = frame.fields.find((f) => f.name.toLowerCase() === 'labels');
    const levelField = frame.fields.find((f) => /^(level|severity|severitytext|detected_level)$/i.test(f.name));

    if (!bodyField) {
      continue;
    }

    for (let i = 0; i < frame.length && rawLinesSeen < maxLines; i++) {
      const rawVal = bodyField.values[i];
      const rawLine = (typeof rawVal === 'object' && rawVal !== null ? JSON.stringify(rawVal) : String(rawVal ?? '')).trim();
      if (!rawLine) {
        continue;
      }
      rawLinesSeen++;

      let labelsObj: Record<string, string> = {};
      if (labelsField?.values?.[i] && typeof labelsField.values[i] === 'object') {
        labelsObj = labelsField.values[i] as Record<string, string>;
      } else if (bodyField.labels) {
        labelsObj = bodyField.labels as Record<string, string>;
      }
      // Also extract wide table columns from OpenSearch / Elasticsearch / SQL log frames
      for (const cf of frame.fields) {
        if (cf === bodyField || cf === timeField || cf === labelsField) {
          continue;
        }
        const cellVal = cf.values?.[i];
        if (cellVal !== undefined && cellVal !== null && typeof cellVal !== 'object' && String(cellVal).trim() !== '') {
          const strippedName = cf.name.replace(/^(?:Attributes|Resource)\./i, '');
          if (/^(resource\.service\.name|service\.name|service_name|service|app|k8s\.namespace\.name|k8s\.pod\.name|deployment\.environment\.name|namespace|pod|env|traceId|trace_id|spanId|span_id|severityText|level|host\.name|host\.hostname|host|hostname|nodename|computer|instance|agent\.name|agent\.hostname|winlog\.channel|winlog\.event_id|event\.code|systemd\.unit|unit|log\.file\.path|device|volume|mountpoint|server\.address|db\.system\.name|error\.code)$/i.test(strippedName)) {
            labelsObj[cf.name] = String(cellVal).trim();
          }
        }
      }

      rawEntries.push({
        ts: normalizeLogTimestamp(timeField?.values?.[i]),
        line: rawLine,
        labels: labelsObj,
        explicitLevel: levelField ? String(levelField.values[i] ?? '').toLowerCase() : '',
      });
    }
  }

  const foldedEntries = foldMultilineEntries(rawEntries);
  const totalLinesAnalyzed = foldedEntries.length;
  let errorLineCount = 0;
  let redactedItemsCount = 0;

  const clusterMap = new Map<string, LogCluster>();
  const labelFreq = new Map<string, number>();
  const bucketMap = new Map<string, { total: number; errors: number }>();

  for (const entry of foldedEntries) {
    const redacted = redactTelemetryText(entry.line, redactionPolicy);
    redactedItemsCount += redacted.redactionCount;

    const parsed = parseStructuredLogFields(redacted.text);
    const normDims = normalizeTelemetryLabels(entry.labels);
    const svc = parsed.service || normDims.service;
    const ns = parsed.namespace || normDims.namespace;
    const podOrInstance = parsed.podOrInstance || normDims.pod || normDims.instance || normDims.hostname;
    const resolvedTraceId = parsed.traceId || normDims.traceId;
    const resolvedRequestId = parsed.requestId || normDims.requestId;

    const effectiveLevel = entry.explicitLevel || parsed.explicitLevel || '';
    const classification = classifyLogLine(`${effectiveLevel ? `[${effectiveLevel}] ` : ''}${parsed.text}`);
    const isErr =
      classification.severity === 'critical' ||
      classification.severity === 'high' ||
      classification.severity === 'medium';
    if (isErr) {
      errorLineCount++;
    }

    const bucketKey = entry.ts.slice(0, 16) + ':00Z';
    const curBucket = bucketMap.get(bucketKey) ?? { total: 0, errors: 0 };
    curBucket.total += 1;
    if (isErr) {
      curBucket.errors += 1;
    }
    bucketMap.set(bucketKey, curBucket);

    const normalizedPattern = normalizeLogPattern(parsed.text);
    const existing = clusterMap.get(normalizedPattern);

    for (const keyName of ['service_name', 'service.name', 'resource.service.name', 'Attributes.service.name', 'service', 'app', 'namespace', 'k8s.namespace.name', 'pod', 'k8s.pod.name', 'job', 'host', 'host.name', 'Attributes.host.name', 'hostname', 'computer', 'instance', 'level', 'severityText', 'SeverityText', 'winlog.event_id', 'Attributes.winlog.event_id', 'Attributes.volume', 'systemd.unit']) {
      const val = entry.labels[keyName];
      if (val) {
        const lk = `${keyName}::${val}`;
        labelFreq.set(lk, (labelFreq.get(lk) ?? 0) + 1);
      }
    }

    if (existing) {
      existing.count += 1;
      if (entry.ts < existing.firstSeen) {
        existing.firstSeen = entry.ts;
      }
      if (entry.ts > existing.lastSeen) {
        existing.lastSeen = entry.ts;
      }
      if (resolvedTraceId && !(existing.relatedTraceIds ?? []).includes(resolvedTraceId)) {
        existing.relatedTraceIds = [...(existing.relatedTraceIds ?? []), resolvedTraceId].slice(0, 8);
      }
      if (resolvedRequestId && !(existing.relatedRequestIds ?? []).includes(resolvedRequestId)) {
        existing.relatedRequestIds = [...(existing.relatedRequestIds ?? []), resolvedRequestId].slice(0, 8);
      }
      existing.evidenceStrength = computeClusterConfidence(existing.count, Boolean(svc), Boolean(resolvedTraceId));
    } else {
      clusterMap.set(normalizedPattern, {
        fingerprint: hashString(normalizedPattern),
        pattern: normalizedPattern.slice(0, 220),
        severity: classification.severity,
        count: 1,
        firstSeen: entry.ts,
        lastSeen: entry.ts,
        labels: entry.labels,
        redactedExampleLine: redacted.text.slice(0, 420),
        category: classification.category,
        service: svc,
        namespace: ns,
        podOrInstance,
        exceptionType: parsed.exceptionType,
        errorCode: parsed.errorCode,
        httpStatus: parsed.httpStatus,
        relatedTraceIds: resolvedTraceId ? [resolvedTraceId] : [],
        relatedRequestIds: resolvedRequestId ? [resolvedRequestId] : [],
        evidenceStrength: computeClusterConfidence(1, Boolean(svc), Boolean(resolvedTraceId)),
        recommendedSteps: recommendedStepsForCategory(classification.category),
      });
    }
  }

  const clusters = Array.from(clusterMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 40);

  const timeBuckets = Array.from(bucketMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-24)
    .map(([timestamp, counts]) => ({ timestamp, ...counts }));

  const topLabels = Array.from(labelFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k, count]) => {
      const [label, value] = k.split('::');
      return { label, value, count };
    });

  const sampledDisclosure =
    rawLinesSeen >= maxLines
      ? `Sampled view: analysis capped at ${maxLines} raw lines (${totalLinesAnalyzed} folded entries); counts reflect sampled window rather than full cluster totals.`
      : undefined;

  return {
    datasourceUid,
    datasourceName,
    queryUsed,
    totalLinesAnalyzed,
    errorLineCount,
    redactedItemsCount,
    sampledDisclosure,
    clusters,
    timeBuckets,
    topLabels,
    suggestedQueries: isOpenSearchLike(datasourceType)
      ? [
          {
            title: 'OpenSearch Error & Exception Events (Lucene)',
            query: 'severityText:(ERROR OR FATAL OR CRITICAL) OR body:(error OR exception OR timeout)',
            purpose: 'Isolate OTel error/critical logs across services in OpenSearch',
          },
          {
            title: 'OpenSearch PPL Error Rate by OTel Service',
            query: 'source = logs-otel* | where severityText = "ERROR" OR severityText = "FATAL" | stats count() by resource.service.name',
            purpose: 'Aggregate failing services via OpenSearch PPL',
          },
          {
            title: 'OpenSearch Disk / OOM / Pool Exhaustion (Lucene)',
            query: '("no space left" OR "disk space critical" OR "out of memory" OR "pool" OR "connection slots")',
            purpose: 'Find storage saturation, OOM, and connection pool bottlenecks',
          },
        ]
      : [
          {
            title: 'Error Rate by Service / App',
            query: 'sum by (service_name, app, pod) (rate({level=~"error|fatal|critical"}[5m]))',
            purpose: 'Measure error log frequency spike across workloads',
          },
          {
            title: 'Disk / Storage / Volume Exhaustion Events',
            query: '{namespace=~".+"} |~ "(?i)(no space left|enospc|disk full|volume|read-only file system)"',
            purpose: 'Isolate disk-full and storage write failures',
          },
          {
            title: 'OOM & CrashLoop Events',
            query: '{namespace=~".+"} |~ "(?i)(out of memory|oomkilled|panic:|segfault|crashloop)"',
            purpose: 'Isolate pod crashes and OOM killer signatures',
          },
          {
            title: 'Connection Pool & Database Timeouts',
            query: '{namespace=~".+"} |~ "(?i)(pool exhausted|too many connections|connection refused|timeout|deadlock|sqlstate)"',
            purpose: 'Isolate connection pool exhaustion and DB failures',
          },
        ],
  };
}

function computeClusterConfidence(count: number, hasService: boolean, hasTraceId: boolean): ConfidenceLevel {
  if (count >= 10 && hasService && hasTraceId) {
    return 'high';
  }
  if (count >= 3 || (hasService && hasTraceId)) {
    return 'medium';
  }
  return 'low';
}

function recommendedStepsForCategory(cat: LogCluster['category']): string[] {
  switch (cat) {
    case 'connection_pool':
      return [
        'Inspect active vs idle DB connections and pool maxSize/acquireTimeout settings.',
        'Correlate with DB CPU/lock wait metrics and slow trace spans over the same window.',
      ];
    case 'disk_io':
      return [
        'Check volume usage and inode utilization on affected host or PersistentVolumeClaim.',
        'Identify log/WAL/tmp directories consuming capacity before clearing safely.',
      ];
    case 'oom':
      return [
        'Inspect container memory working set vs memory limit and kernel dmesg OOM events.',
        'Check recent deployment diff or unbounded heap/buffer allocation.',
      ];
    case 'timeout':
      return [
        'Check downstream service latency and TCP/HTTP timeout budgets along trace critical path.',
        'Verify upstream retry multipliers are not amplifying queue saturation.',
      ];
    case 'auth_failure':
      return [
        'Verify token/certificate rotation, IAM role bindings, and clock skew without exposing credentials.',
      ];
    case 'database':
      return [
        'Review slow query logs, lock contention, and deadlocks on target database instance.',
      ];
    default:
      return [
        'Correlate firstSeen timestamp against recent deployments and metric anomaly onset.',
      ];
  }
}

function classifyLogLine(line: string): { severity: SeverityLevel; category: LogCluster['category'] } {
  const l = line.toLowerCase();
  if (/connection pool.*exhaust|pool exhausted|hikaripool.*(?:timeout|not available)|connection is not available|cannot acquire.*connection|too many connections/.test(l)) {
    return { severity: 'critical', category: 'connection_pool' };
  }
  if (/no space left|enospc|disk full|disk space critical|disk usage.*\b(?:9\d|100)%|volume.*full|read-only file system|quota exceeded|write_buffer_stalled|filesystem.*\b(?:9\d|100)%/.test(l)) {
    return { severity: 'critical', category: 'disk_io' };
  }
  if (/out of memory|oomkill|killed process|cannot allocate memory/.test(l)) {
    return { severity: 'critical', category: 'oom' };
  }
  if (/panic:|fatal|segfault|unhandled exception|crashed/.test(l)) {
    return { severity: 'critical', category: 'crash' };
  }
  if (/crashloopbackoff|imagepullbackoff|evicted|back-off restarting/.test(l)) {
    return { severity: 'high', category: 'k8s_pod' };
  }
  if (/timeout|timed out|deadline exceeded|context canceled|connection refused|econnreset/.test(l)) {
    return { severity: 'high', category: 'timeout' };
  }
  if (/sql|postgres|mysql|mongo|redis|deadlock|sqlstate/.test(l)) {
    return { severity: 'high', category: 'database' };
  }
  if (/unauthorized|forbidden|invalid token|authentication failed|401|403/.test(l)) {
    return { severity: 'medium', category: 'auth_failure' };
  }
  if (/exception|traceback|stacktrace|error|warn/.test(l)) {
    return { severity: 'medium', category: 'exception' };
  }
  if (/deploy|rollout|config reload|migration/.test(l)) {
    return { severity: 'info', category: 'deployment' };
  }
  return { severity: 'low', category: 'other' };
}

function normalizeLogPattern(line: string): string {
  return line
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<TS>')
    .replace(/\b\d+(?:\.\d+)?(?:ms|s|us|ns)\b/g, '<DUR>')
    .replace(/\b\d+\b/g, '<N>');
}

function normalizeLogTimestamp(val: unknown): string {
  if (typeof val === 'number') {
    const ms = val > 1e15 ? Math.floor(val / 1e6) : val < 1e12 ? val * 1000 : val;
    return new Date(ms).toISOString();
  }
  if (typeof val === 'string' && val) {
    return val;
  }
  return new Date().toISOString();
}

function hashString(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `log-${(h >>> 0).toString(16)}`;
}
