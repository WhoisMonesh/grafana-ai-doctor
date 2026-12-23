import { DataFrame, dateTime, Field, FieldType, toDataFrame } from '@grafana/data';
import { getBackendSrv, getDataSourceSrv, getTemplateSrv } from '@grafana/runtime';
import { isObservable, lastValueFrom } from 'rxjs';
import { PanelDataSummary, PanelNumericSeriesStat, PanelQueryDefinition } from '../../types';

export interface QueryExecutionOutcome {
  status: 'ok' | 'error' | 'empty';
  errors: string[];
  partialWarnings: string[];
  frames: DataFrame[];
  summary: PanelDataSummary;
  queryDurationMs?: number;
  latestSampleTimestamp?: number | null;
}

export interface ExecutePanelQueryOptions {
  maxDataPoints?: number;
  maxLines?: number;
  signal?: AbortSignal;
}

export function resolveTimeRangeMs(from: string, to: string): { fromMs: number; toMs: number } {
  const now = Date.now();
  const parseBound = (expr: string, fallback: number): number => {
    const trimmed = (expr || '').trim();
    if (!trimmed || trimmed === 'now') {
      return now;
    }
    if (trimmed === 'now/d') {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    if (trimmed === 'now/h') {
      const d = new Date(now);
      d.setMinutes(0, 0, 0);
      return d.getTime();
    }
    if (trimmed === 'now/w') {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - d.getDay());
      return d.getTime();
    }
    const asNum = Number(trimmed);
    if (!Number.isNaN(asNum) && asNum > 1e11) {
      return asNum;
    }
    const rel = trimmed.match(/^now-(\d+)([smhdwMy])$/);
    if (rel) {
      const amount = Number(rel[1]);
      const unit = rel[2];
      const mult: Record<string, number> = {
        s: 1000,
        m: 60_000,
        h: 3_600_000,
        d: 86_400_000,
        w: 604_800_000,
        M: 2_592_000_000,
        y: 31_536_000_000,
      };
      return now - amount * (mult[unit] ?? 60_000);
    }
    const parsedDate = Date.parse(trimmed);
    return Number.isNaN(parsedDate) ? fallback : parsedDate;
  };

  const toMs = parseBound(to, now);
  const fromMs = parseBound(from, toMs - 3_600_000);
  return { fromMs: Math.min(fromMs, toMs - 1000), toMs };
}

function buildBuiltinScopedVars(
  fromMs: number,
  toMs: number,
  scopedVars?: Record<string, unknown>
): Record<string, { text: string; value: string | number }> {
  const rangeMs = Math.max(1000, toMs - fromMs);
  const rangeSec = Math.max(1, Math.floor(rangeMs / 1000));
  const intervalSec = Math.max(15, Math.floor(rangeSec / 300));
  const rateIntervalSec = Math.max(60, intervalSec * 4);
  const intervalStr = intervalSec >= 60 ? `${Math.max(1, Math.round(intervalSec / 60))}m` : `${intervalSec}s`;
  const rateIntervalStr = rateIntervalSec >= 60 ? `${Math.max(1, Math.round(rateIntervalSec / 60))}m` : `${rateIntervalSec}s`;

  const merged: Record<string, { text: string; value: string | number }> = {
    __interval: { text: intervalStr, value: intervalStr },
    __interval_ms: { text: String(intervalSec * 1000), value: intervalSec * 1000 },
    __rate_interval: { text: rateIntervalStr, value: rateIntervalStr },
    __range: { text: `${rangeSec}s`, value: `${rangeSec}s` },
    __range_s: { text: String(rangeSec), value: rangeSec },
    __range_ms: { text: String(rangeMs), value: rangeMs },
    __from: { text: String(fromMs), value: fromMs },
    __to: { text: String(toMs), value: toMs },
  };

  if (scopedVars) {
    for (const [k, v] of Object.entries(scopedVars)) {
      if (v && typeof v === 'object' && 'value' in (v as Record<string, unknown>)) {
        merged[k] = v as { text: string; value: string | number };
      } else if (v !== undefined && v !== null) {
        merged[k] = { text: String(v), value: String(v) };
      }
    }
  }
  return merged;
}

export function interpolateQueryVariables(raw: string, scopedVars?: Record<string, unknown>): string {
  if (!raw) {
    return raw;
  }
  let result = raw;
  try {
    result = getTemplateSrv().replace(raw, scopedVars as never);
  } catch {
    result = raw;
  }

  // Fallback interpolation when invoked outside an active dashboard scene
  if (scopedVars && result.includes('$')) {
    for (const [name, entry] of Object.entries(scopedVars)) {
      const val =
        entry && typeof entry === 'object' && 'value' in (entry as Record<string, unknown>)
          ? String((entry as { value?: unknown }).value ?? '')
          : String(entry ?? '');
      if (!val || val === '$__all') {
        continue;
      }
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result
        .replace(new RegExp(`\\$\\{${escapedName}(?::[^}]*)?\\}`, 'g'), val)
        .replace(new RegExp(`\\$${escapedName}(?![a-zA-Z0-9_])`, 'g'), val);
    }
  }
  return result;
}

function resolveDefaultDatasourceRef(): { uid?: string; type?: string } {
  try {
    const dsSrv = getDataSourceSrv();
    const def = dsSrv.getInstanceSettings(undefined);
    if (def?.uid) {
      return { uid: def.uid, type: def.type };
    }
    const list = dsSrv.getList();
    const fallback = list.find((d) => d.isDefault) ?? list.find((d) => d.uid && !d.uid.startsWith('--'));
    if (fallback) {
      return { uid: fallback.uid, type: fallback.type };
    }
  } catch {
    // Ignore in unit tests without full runtime
  }
  return {};
}

export async function executePanelQueries(
  targets: PanelQueryDefinition[],
  defaultDatasourceUid: string | undefined,
  from: string,
  to: string,
  scopedVars?: Record<string, unknown>,
  options: ExecutePanelQueryOptions = {}
): Promise<QueryExecutionOutcome> {
  const startedAt = Date.now();
  if (options.signal?.aborted) {
    return {
      status: 'error',
      errors: ['Query cancelled by user or newer refresh request.'],
      partialWarnings: [],
      frames: [],
      summary: summarizeDataFrames([]),
      queryDurationMs: 0,
      latestSampleTimestamp: null,
    };
  }
  const activeTargets = targets.filter((t) => !t.hidden);
  const validTargets = activeTargets.filter(
    (t) =>
      (t.rawExpr || '').trim().length > 0 ||
      Boolean(t.rawTarget && Object.keys(t.rawTarget).length > 1) ||
      Boolean(t.datasourceUid || defaultDatasourceUid)
  );

  if (validTargets.length === 0) {
    return {
      status: 'empty',
      errors: [],
      partialWarnings: [],
      frames: [],
      summary: summarizeDataFrames([]),
      queryDurationMs: Date.now() - startedAt,
      latestSampleTimestamp: null,
    };
  }

  const { fromMs, toMs } = resolveTimeRangeMs(from, to);
  const fullScopedVars = buildBuiltinScopedVars(fromMs, toMs, scopedVars);
  const dsSrv = getDataSourceSrv();
  const maxDataPoints = Math.max(300, options.maxDataPoints ?? 1200);
  const maxLines = Math.max(200, options.maxLines ?? 1000);
  const intervalMs = Math.max(1000, Math.floor((toMs - fromMs) / Math.min(maxDataPoints, 600)));

  const queries = validTargets.map((t, idx) => {
    const rawDsUid = t.datasourceUid || defaultDatasourceUid;
    let resolvedDsUid = rawDsUid;
    let resolvedDsType = t.datasourceType;

    if (resolvedDsUid && resolvedDsUid.startsWith('$')) {
      resolvedDsUid = interpolateQueryVariables(resolvedDsUid, fullScopedVars);
    }
    if (!resolvedDsUid || resolvedDsUid === '-- Mixed --' || resolvedDsUid === 'default') {
      const def = resolveDefaultDatasourceRef();
      resolvedDsUid = def.uid;
      resolvedDsType = resolvedDsType || def.type;
    }

    if (resolvedDsUid && resolvedDsUid !== '__expr__') {
      try {
        const settings = dsSrv.getInstanceSettings(resolvedDsUid);
        if (settings) {
          resolvedDsUid = settings.uid;
          resolvedDsType = settings.type;
        }
      } catch {
        // Preserve original ref
      }
    }

    const interpolatedExpr = interpolateQueryVariables(t.rawExpr, fullScopedVars);
    const baseTarget: Record<string, unknown> = t.rawTarget ? { ...t.rawTarget } : {};

    // Interpolate string query fields inside rawTarget without breaking non-string structures
    for (const key of ['expr', 'query', 'rawSql', 'sql', 'queryText', 'expression', 'legendFormat', 'measurement']) {
      if (typeof baseTarget[key] === 'string') {
        baseTarget[key] = interpolateQueryVariables(String(baseTarget[key]), fullScopedVars);
      }
    }

    const refId = t.refId || String.fromCharCode(65 + idx);
    const isSql = Boolean(
      resolvedDsType && /sql|postgres|mysql|mssql|clickhouse|sqlite|snowflake|bigquery/i.test(resolvedDsType)
    );
    const isLoki = Boolean(resolvedDsType && resolvedDsType.toLowerCase().includes('loki'));
    const isOpenSearch = Boolean(resolvedDsType && /opensearch|elastic/i.test(resolvedDsType));
    const isExpr = resolvedDsUid === '__expr__' || resolvedDsType === '__expr__';

    const payload: Record<string, unknown> = {
      ...baseTarget,
      refId,
      datasource: isExpr
        ? { uid: '__expr__', type: '__expr__' }
        : resolvedDsUid
          ? { uid: resolvedDsUid, type: resolvedDsType }
          : undefined,
      maxDataPoints,
      intervalMs,
    };

    if (!isExpr) {
      if (interpolatedExpr && payload.expr === undefined && !isSql && !isOpenSearch) {
        payload.expr = interpolatedExpr;
      }
      if (interpolatedExpr && payload.query === undefined && !resolvedDsType?.toLowerCase().includes('prom')) {
        payload.query = interpolatedExpr;
      }
      if (isSql && interpolatedExpr && payload.rawSql === undefined) {
        payload.rawSql = interpolatedExpr;
      }
      if (isLoki) {
        payload.queryType = payload.queryType || 'range';
        payload.maxLines = payload.maxLines || maxLines;
        payload.direction = payload.direction || 'backward';
      }
      if (isOpenSearch) {
        delete payload.expr;
        payload.queryType = payload.queryType || 'lucene';
        payload.timeField = payload.timeField || '@timestamp';
        if (payload.query === undefined) {
          payload.query = interpolatedExpr || '*';
        }
        if (!Array.isArray(payload.metrics) || payload.metrics.length === 0) {
          payload.metrics = [{ id: '1', type: 'logs', settings: { limit: String(maxLines) } }];
        }
      }
      if (payload.scenarioId === 'csv_metric_values' && payload.csvValues && !payload.stringInput) {
        payload.stringInput = payload.csvValues;
      }
    }

    return payload;
  });

  const usableQueries = queries.filter((q) => Boolean((q.datasource as { uid?: string } | undefined)?.uid));
  if (usableQueries.length === 0) {
    return {
      status: 'empty',
      errors: [],
      partialWarnings: ['Panel has no resolvable data source UID for standalone query re-execution.'],
      frames: [],
      summary: summarizeDataFrames([]),
    };
  }

  try {
    const queryPromise = getBackendSrv().post<{
      results?: Record<
        string,
        {
          error?: string;
          status?: number;
          frames?: unknown[];
        }
      >;
    }>('/api/ds/query', {
      from: String(fromMs),
      to: String(toMs),
      queries: usableQueries,
    });

    const response = options.signal
      ? await Promise.race([
          queryPromise,
          new Promise<never>((_, reject) => {
            if (options.signal?.aborted) {
              reject(new Error('Query cancelled.'));
              return;
            }
            options.signal?.addEventListener('abort', () => reject(new Error('Query cancelled.')), { once: true });
          }),
        ])
      : await queryPromise;

    const frames: DataFrame[] = [];
    const targetErrors: string[] = [];

    for (const [refId, res] of Object.entries(response?.results ?? {})) {
      if (res?.error) {
        targetErrors.push(`Ref ${refId}: ${res.error}`);
      }
      for (const rawFrame of res?.frames ?? []) {
        try {
          frames.push(toDataFrame(rawFrame));
        } catch {
          // Ignore malformed frame objects
        }
      }
    }

    // If /api/ds/query returned no frames or errored, try native DataSourceSrv plugin `.query()` (covers frontend-only / custom plugins)
    if (frames.length === 0) {
      const firstDsUid = (usableQueries[0].datasource as { uid?: string } | undefined)?.uid;
      if (firstDsUid && firstDsUid !== '__expr__' && typeof dsSrv.get === 'function') {
        try {
          const dsInstance = await dsSrv.get(firstDsUid);
          if (dsInstance && typeof dsInstance.query === 'function') {
            const dsResult = dsInstance.query({
              app: 'dashboard',
              requestId: `ai-doctor-${Date.now()}`,
              timezone: 'browser',
              panelId: 0,
              range: {
                from: dateTime(fromMs),
                to: dateTime(toMs),
                raw: { from, to },
              },
              interval: String(fullScopedVars.__interval.value),
              intervalMs,
              targets: usableQueries as never[],
              maxDataPoints,
              scopedVars: fullScopedVars as never,
              startTime: Date.now(),
            });
            const resolved = isObservable(dsResult) ? await lastValueFrom(dsResult) : await dsResult;
            const nativeFrames = (resolved?.data ?? []).map((f) => toDataFrame(f));
            if (nativeFrames.length > 0) {
              frames.push(...nativeFrames);
            }
          }
        } catch {
          // Native fallback optional
        }
      }
    }

    const summary = summarizeDataFrames(frames);
    const latestSampleTimestamp = extractLatestTimestampFromFrames(frames);
    // If ANY data frame returned rows, the panel is producing telemetry; do NOT mark it critical query failure.
    const hasData = frames.length > 0 && (summary.totalRows > 0 || summary.frameCount > 0);
    const status: 'ok' | 'error' | 'empty' = hasData
      ? 'ok'
      : targetErrors.length > 0
        ? 'error'
        : 'empty';

    return {
      status,
      errors: hasData ? [] : targetErrors,
      partialWarnings: hasData ? targetErrors : [],
      frames,
      summary,
      queryDurationMs: Date.now() - startedAt,
      latestSampleTimestamp,
    };
  } catch (err: unknown) {
    // Attempt native DataSourceSrv `.query()` fallback before declaring execution error
    const firstDsUid = (usableQueries[0].datasource as { uid?: string } | undefined)?.uid;
    if (firstDsUid && firstDsUid !== '__expr__' && typeof dsSrv.get === 'function') {
      try {
        const dsInstance = await dsSrv.get(firstDsUid);
        if (dsInstance && typeof dsInstance.query === 'function') {
          const dsResult = dsInstance.query({
            app: 'dashboard',
            requestId: `ai-doctor-fallback-${Date.now()}`,
            timezone: 'browser',
            panelId: 0,
            range: {
              from: dateTime(fromMs),
              to: dateTime(toMs),
              raw: { from, to },
            },
            interval: String(fullScopedVars.__interval.value),
            intervalMs,
            targets: usableQueries as never[],
            maxDataPoints,
            scopedVars: fullScopedVars as never,
            startTime: Date.now(),
          });
          const resolved = isObservable(dsResult) ? await lastValueFrom(dsResult) : await dsResult;
          const nativeFrames = (resolved?.data ?? []).map((f) => toDataFrame(f));
          const summary = summarizeDataFrames(nativeFrames);
          return {
            status: nativeFrames.length > 0 ? 'ok' : 'empty',
            errors: [],
            partialWarnings: [],
            frames: nativeFrames,
            summary,
            queryDurationMs: Date.now() - startedAt,
            latestSampleTimestamp: extractLatestTimestampFromFrames(nativeFrames),
          };
        }
      } catch {
        // Proceed to error outcome
      }
    }

    const message = err instanceof Error ? err.message : 'Query execution request failed';
    return {
      status: 'error',
      errors: [message],
      partialWarnings: [],
      frames: [],
      summary: summarizeDataFrames([]),
      queryDurationMs: Date.now() - startedAt,
      latestSampleTimestamp: null,
    };
  }
}

export function extractLatestTimestampFromFrames(frames: DataFrame[]): number | null {
  let latest: number | null = null;
  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    if (!timeField || !timeField.values || timeField.values.length === 0) {
      continue;
    }
    for (let i = timeField.values.length - 1; i >= 0; i--) {
      const v = timeField.values[i];
      const ms =
        typeof v === 'number'
          ? v > 1e14
            ? Math.floor(v / 1e6)
            : v < 1e11
              ? v * 1000
              : v
          : Date.parse(String(v));
      if (Number.isFinite(ms) && ms > 0) {
        if (latest === null || ms > latest) {
          latest = ms;
        }
        break;
      }
    }
  }
  return latest;
}

export function formatFieldIdentity(frame: DataFrame, field: Field): {
  fieldName: string;
  displayLabel: string;
  labels: Record<string, string>;
} {
  const labels: Record<string, string> = {};
  if (field.labels && typeof field.labels === 'object') {
    for (const [k, v] of Object.entries(field.labels)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        labels[k] = String(v);
      }
    }
  }

  const labelEntries = Object.entries(labels)
    .slice(0, 8)
    .map(([k, v]) => `${k}="${v}"`);
  const labelStr = labelEntries.length > 0 ? `{${labelEntries.join(', ')}}` : '';
  const displayFromConfig = field.config?.displayNameFromDS || field.config?.displayName;
  const baseName = displayFromConfig || (frame.name ? `${frame.name}:${field.name}` : field.name);
  const fullName = labelStr && !baseName.includes('{') ? `${baseName} ${labelStr}` : baseName;

  return {
    fieldName: fullName,
    displayLabel: displayFromConfig || frame.name || field.name,
    labels,
  };
}

export function summarizeDataFrames(frames: DataFrame[]): PanelDataSummary {
  let totalRows = 0;
  let nullValueCount = 0;
  let nanValueCount = 0;
  const fieldNameSet = new Set<string>();
  const numericStats: PanelNumericSeriesStat[] = [];
  const sampleRows: Array<Record<string, string | number | null>> = [];

  for (const frame of frames) {
    totalRows += frame.length;
    for (const field of frame.fields) {
      const identity = formatFieldIdentity(frame, field);
      fieldNameSet.add(identity.fieldName);
      const values = field.values ?? [];

      if (field.type === FieldType.number) {
        const nums: number[] = [];
        for (let i = 0; i < values.length; i++) {
          const v = values[i];
          if (v === null || v === undefined) {
            nullValueCount++;
          } else if (typeof v === 'number' && Number.isNaN(v)) {
            nanValueCount++;
          } else if (typeof v === 'number' && Number.isFinite(v)) {
            nums.push(v);
          }
        }
        const count = nums.length;
        const sorted = [...nums].sort((a, b) => a - b);
        const min = count > 0 ? sorted[0] : null;
        const max = count > 0 ? sorted[count - 1] : null;
        const p95 = count > 0 ? sorted[Math.min(count - 1, Math.floor(count * 0.95))] : null;
        const mean = count > 0 ? nums.reduce((a, b) => a + b, 0) / count : null;
        const latest = count > 0 ? nums[count - 1] : null;
        const variance =
          count > 1 && mean !== null ? nums.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / (count - 1) : 0;

        numericStats.push({
          fieldName: identity.fieldName,
          displayLabel: identity.displayLabel,
          labels: Object.keys(identity.labels).length > 0 ? identity.labels : undefined,
          min,
          max,
          mean: mean !== null ? Number(mean.toFixed(4)) : null,
          latest: latest !== null ? Number(latest.toFixed(4)) : null,
          p95: p95 !== null ? Number(p95.toFixed(4)) : null,
          stdDev: count > 1 ? Number(Math.sqrt(variance).toFixed(4)) : null,
          count,
        });
      } else {
        for (let i = 0; i < values.length; i++) {
          if (values[i] === null || values[i] === undefined) {
            nullValueCount++;
          }
        }
      }
    }

    // Include latest and first rows for context instead of only earliest rows
    const rowIndices = frame.length > 3 ? [0, frame.length - 2, frame.length - 1] : [0, 1, 2];
    for (const r of rowIndices) {
      if (r < 0 || r >= frame.length || sampleRows.length >= 12) {
        continue;
      }
      const rowObj: Record<string, string | number | null> = {};
      for (const field of frame.fields) {
        const val = field.values[r];
        const colName = field.labels && Object.keys(field.labels).length > 0 ? formatFieldIdentity(frame, field).fieldName : field.name;
        rowObj[colName] = val === undefined ? null : typeof val === 'number' || typeof val === 'string' ? val : String(val);
      }
      sampleRows.push(rowObj);
    }
  }

  // Rank highest latest/max values first so saturated drives/services (e.g. Z: 100%) are never buried
  numericStats.sort((a, b) => (b.latest ?? b.max ?? -Infinity) - (a.latest ?? a.max ?? -Infinity));

  return {
    frameCount: frames.length,
    totalRows,
    nullValueCount,
    nanValueCount,
    fieldNames: Array.from(fieldNameSet).slice(0, 80),
    numericStats: numericStats.slice(0, 60),
    sampleRows,
  };
}
