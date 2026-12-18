import { DataFrame } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import { LogCluster, LogsAnalysisResult, RedactionPolicy, SeverityLevel } from '../../types';
import { executePanelQueries, resolveTimeRangeMs } from '../../services/datasource/datasourceService';
import { redactTelemetryText } from '../../utils/security';

export type LogFocusPreset = 'errors' | 'all' | 'crashes_oom' | 'disk_io' | 'timeouts_db' | 'auth';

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
    timeouts_db: '(?i)(timeout|timed out|deadline exceeded|connection refused|deadlock|too many connections|sqlstate)',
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

export interface RunLogsOptions {
  maxLines?: number;
  datasourceType?: string;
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
  const maxLines = Math.max(200, Math.min(5000, options.maxLines ?? 1000));
  let safeQuery = logqlQuery.trim();

  // Discover real stream labels automatically when query uses generic `{job=~".+"}` or is empty
  if (!safeQuery || /^\{job=~"\.\+"\}$/.test(safeQuery)) {
    const labels = dsType.toLowerCase().includes('loki') ? await discoverLokiLabels(datasourceUid, from, to) : [];
    if (labels.length > 0 && !labels.includes('job')) {
      safeQuery = buildLogqlFromFilters({ fallbackLabels: labels, focusPreset: 'errors' });
    } else if (!safeQuery) {
      safeQuery = buildLogqlFromFilters({ fallbackLabels: labels, focusPreset: 'errors' });
    }
  }

  let outcome = await executePanelQueries(
    [{ refId: 'A', datasourceUid, datasourceType: dsType, rawExpr: safeQuery, rawTarget: { expr: safeQuery, maxLines, queryType: 'range' } }],
    datasourceUid,
    from,
    to,
    undefined,
    { maxLines }
  );

  // If `{...} |~ "...error..."` returns 0 lines on an empty-error stream, retry without text filter to confirm stream reachability
  if (outcome.status === 'empty' && /(\|\=|\|\~)/.test(safeQuery) && !logqlQuery.trim().startsWith('__no_retry')) {
    const selectorOnly = safeQuery.split(/\s*(?:\|\=|\|\~|\!\=|\!\~)/)[0]?.trim();
    if (selectorOnly && selectorOnly !== safeQuery) {
      const retryOutcome = await executePanelQueries(
        [{ refId: 'A', datasourceUid, datasourceType: dsType, rawExpr: selectorOnly, rawTarget: { expr: selectorOnly, maxLines, queryType: 'range' } }],
        datasourceUid,
        from,
        to,
        undefined,
        { maxLines }
      );
      if (retryOutcome.frames.length > 0 && retryOutcome.summary.totalRows > 0) {
        outcome = retryOutcome;
        safeQuery = selectorOnly;
      }
    }
  }

  if (outcome.status === 'error' && outcome.frames.length === 0) {
    throw new Error(outcome.errors.join('; ') || 'Log query execution failed');
  }

  return clusterAndMinimizeLogs(datasourceUid, datasourceName, safeQuery, outcome.frames, redactionPolicy, maxLines);
}

export function clusterAndMinimizeLogs(
  datasourceUid: string,
  datasourceName: string,
  queryUsed: string,
  frames: DataFrame[],
  redactionPolicy: RedactionPolicy,
  maxLines = 2500
): LogsAnalysisResult {
  let totalLinesAnalyzed = 0;
  let errorLineCount = 0;
  let redactedItemsCount = 0;

  const clusterMap = new Map<string, LogCluster>();
  const labelFreq = new Map<string, number>();
  const bucketMap = new Map<string, { total: number; errors: number }>();

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === 'time' || f.name.toLowerCase().includes('time'));
    const bodyField =
      frame.fields.find((f) => /^(Line|line|Body|body|message|msg|log|content|_source)$/i.test(f.name)) ||
      frame.fields.find((f) => f.type === 'string' && !/^(id|tsNs|labels)$/i.test(f.name)) ||
      frame.fields.find((f) => f.type === 'string');
    const labelsField = frame.fields.find((f) => f.name.toLowerCase() === 'labels');
    const levelField = frame.fields.find((f) => /^(level|severity|severitytext|detected_level)$/i.test(f.name));

    if (!bodyField) {
      continue;
    }

    for (let i = 0; i < frame.length && totalLinesAnalyzed < maxLines; i++) {
      const rawVal = bodyField.values[i];
      const rawLine = (typeof rawVal === 'object' && rawVal !== null ? JSON.stringify(rawVal) : String(rawVal ?? '')).trim();
      if (!rawLine) {
        continue;
      }
      totalLinesAnalyzed++;

      const ts = normalizeLogTimestamp(timeField?.values?.[i]);
      const redacted = redactTelemetryText(rawLine, redactionPolicy);
      redactedItemsCount += redacted.redactionCount;

      const explicitLevel = levelField ? String(levelField.values[i] ?? '').toLowerCase() : '';
      const classification = classifyLogLine(`${explicitLevel ? `[${explicitLevel}] ` : ''}${redacted.text}`);
      const isErr = classification.severity === 'critical' || classification.severity === 'high' || classification.severity === 'medium';
      if (isErr) {
        errorLineCount++;
      }

      const bucketKey = ts.slice(0, 16) + ':00Z';
      const curBucket = bucketMap.get(bucketKey) ?? { total: 0, errors: 0 };
      curBucket.total += 1;
      if (isErr) {
        curBucket.errors += 1;
      }
      bucketMap.set(bucketKey, curBucket);

      const normalizedPattern = normalizeLogPattern(redacted.text);
      const existing = clusterMap.get(normalizedPattern);

      let labelsObj: Record<string, string> = {};
      if (labelsField?.values?.[i] && typeof labelsField.values[i] === 'object') {
        labelsObj = labelsField.values[i] as Record<string, string>;
      } else if (bodyField.labels) {
        labelsObj = bodyField.labels as Record<string, string>;
      }

      for (const keyName of ['service_name', 'app', 'namespace', 'pod', 'job', 'host', 'level']) {
        const val = labelsObj[keyName];
        if (val) {
          const lk = `${keyName}::${val}`;
          labelFreq.set(lk, (labelFreq.get(lk) ?? 0) + 1);
        }
      }

      if (existing) {
        existing.count += 1;
        if (ts < existing.firstSeen) {
          existing.firstSeen = ts;
        }
        if (ts > existing.lastSeen) {
          existing.lastSeen = ts;
        }
      } else {
        clusterMap.set(normalizedPattern, {
          fingerprint: hashString(normalizedPattern),
          pattern: normalizedPattern.slice(0, 220),
          severity: classification.severity,
          count: 1,
          firstSeen: ts,
          lastSeen: ts,
          labels: labelsObj,
          redactedExampleLine: redacted.text.slice(0, 320),
          category: classification.category,
        });
      }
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

  return {
    datasourceUid,
    datasourceName,
    queryUsed,
    totalLinesAnalyzed,
    errorLineCount,
    redactedItemsCount,
    clusters,
    timeBuckets,
    topLabels,
    suggestedQueries: [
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
        title: 'Database & Connection Timeouts',
        query: '{namespace=~".+"} |~ "(?i)(connection refused|timeout|deadlock|too many connections|sqlstate)"',
        purpose: 'Find database and upstream dependency errors',
      },
    ],
  };
}

function classifyLogLine(line: string): { severity: SeverityLevel; category: LogCluster['category'] } {
  const l = line.toLowerCase();
  if (/no space left|enospc|disk full|volume.*full|read-only file system|quota exceeded/.test(l)) {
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
  if (/sql|postgres|mysql|mongo|redis|deadlock|too many connections/.test(l)) {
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
