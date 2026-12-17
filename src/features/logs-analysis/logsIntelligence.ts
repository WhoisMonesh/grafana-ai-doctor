import { DataFrame } from '@grafana/data';
import { LogCluster, LogsAnalysisResult, RedactionPolicy, SeverityLevel } from '../../types';
import { executePanelQueries } from '../../services/datasource/datasourceService';
import { redactTelemetryText } from '../../utils/security';

export async function runLogsIntelligence(
  datasourceUid: string,
  datasourceName: string,
  logqlQuery: string,
  redactionPolicy: RedactionPolicy,
  from = 'now-1h',
  to = 'now'
): Promise<LogsAnalysisResult> {
  const safeQuery = logqlQuery.trim() || '{job=~".+"} |= "error"';
  const outcome = await executePanelQueries(
    [{ refId: 'A', datasourceUid, datasourceType: 'loki', rawExpr: safeQuery }],
    datasourceUid,
    from,
    to
  );

  if (outcome.status === 'error' && outcome.frames.length === 0) {
    throw new Error(outcome.errors.join('; ') || 'Log query execution failed');
  }

  return clusterAndMinimizeLogs(datasourceUid, datasourceName, safeQuery, outcome.frames, redactionPolicy);
}

export function clusterAndMinimizeLogs(
  datasourceUid: string,
  datasourceName: string,
  queryUsed: string,
  frames: DataFrame[],
  redactionPolicy: RedactionPolicy
): LogsAnalysisResult {
  let totalLinesAnalyzed = 0;
  let errorLineCount = 0;
  let redactedItemsCount = 0;

  const clusterMap = new Map<string, LogCluster>();

  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.name.toLowerCase().includes('time'));
    const bodyField =
      frame.fields.find((f) => f.name === 'Line' || f.name === 'line' || f.name === 'body' || f.name === 'message') ||
      frame.fields.find((f) => f.type === 'string');
    const labelsField = frame.fields.find((f) => f.name === 'labels' || f.name === 'Labels');

    if (!bodyField) {
      continue;
    }

    for (let i = 0; i < frame.length && totalLinesAnalyzed < 1500; i++) {
      const rawLine = String(bodyField.values[i] ?? '').trim();
      if (!rawLine) {
        continue;
      }
      totalLinesAnalyzed++;

      const ts = normalizeLogTimestamp(timeField?.values?.[i]);
      const redacted = redactTelemetryText(rawLine, redactionPolicy);
      redactedItemsCount += redacted.redactionCount;

      const classification = classifyLogLine(redacted.text);
      if (classification.severity === 'critical' || classification.severity === 'high' || classification.severity === 'medium') {
        errorLineCount++;
      }

      const normalizedPattern = normalizeLogPattern(redacted.text);
      const existing = clusterMap.get(normalizedPattern);

      let labelsObj: Record<string, string> = {};
      if (labelsField?.values?.[i] && typeof labelsField.values[i] === 'object') {
        labelsObj = labelsField.values[i] as Record<string, string>;
      } else if (bodyField.labels) {
        labelsObj = bodyField.labels as Record<string, string>;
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
    .slice(0, 25);

  return {
    datasourceUid,
    datasourceName,
    queryUsed,
    totalLinesAnalyzed,
    errorLineCount,
    redactedItemsCount,
    clusters,
    suggestedQueries: [
      {
        title: 'Error Rate by Service / Pod',
        query: 'sum by (app, pod) (rate({level=~"error|fatal|critical"}[5m]))',
        purpose: 'Measure error log frequency spike across workloads',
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
  if (/exception|traceback|stacktrace|error/.test(l)) {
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
