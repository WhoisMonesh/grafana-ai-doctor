import { DataFrame, FieldType, toDataFrame } from '@grafana/data';
import { getBackendSrv, getDataSourceSrv, getTemplateSrv } from '@grafana/runtime';
import { PanelDataSummary, PanelQueryDefinition } from '../../types';

export interface QueryExecutionOutcome {
  status: 'ok' | 'error' | 'empty';
  errors: string[];
  frames: DataFrame[];
  summary: PanelDataSummary;
}

export function resolveTimeRangeMs(from: string, to: string): { fromMs: number; toMs: number } {
  const now = Date.now();
  const parseBound = (expr: string, fallback: number): number => {
    const trimmed = (expr || '').trim();
    if (!trimmed || trimmed === 'now') {
      return now;
    }
    const asNum = Number(trimmed);
    if (!Number.isNaN(asNum) && asNum > 1e11) {
      return asNum;
    }
    const rel = trimmed.match(/^now-(\d+)([smhdw])$/);
    if (rel) {
      const amount = Number(rel[1]);
      const unit = rel[2];
      const mult: Record<string, number> = {
        s: 1000,
        m: 60_000,
        h: 3_600_000,
        d: 86_400_000,
        w: 604_800_000,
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

export function interpolateQueryVariables(raw: string, scopedVars?: Record<string, unknown>): string {
  if (!raw) {
    return raw;
  }
  try {
    return getTemplateSrv().replace(raw, scopedVars as never);
  } catch {
    return raw;
  }
}

export async function executePanelQueries(
  targets: PanelQueryDefinition[],
  defaultDatasourceUid: string | undefined,
  from: string,
  to: string,
  scopedVars?: Record<string, unknown>
): Promise<QueryExecutionOutcome> {
  const validTargets = targets.filter((t) => (t.rawExpr || '').trim().length > 0 || Boolean(t.datasourceUid || defaultDatasourceUid));
  if (validTargets.length === 0) {
    return {
      status: 'empty',
      errors: [],
      frames: [],
      summary: summarizeDataFrames([]),
    };
  }

  const { fromMs, toMs } = resolveTimeRangeMs(from, to);
  const dsSrv = getDataSourceSrv();

  const queries = await Promise.all(
    validTargets.map(async (t, idx) => {
      const targetDsUid = t.datasourceUid || defaultDatasourceUid;
      let resolvedDsUid = targetDsUid;
      let resolvedDsType = t.datasourceType;
      try {
        const settings = dsSrv.getInstanceSettings(targetDsUid);
        if (settings) {
          resolvedDsUid = settings.uid;
          resolvedDsType = settings.type;
        }
      } catch {
        // Keep original uid/type if lookup fails
      }

      const interpolatedExpr = interpolateQueryVariables(t.rawExpr, scopedVars);
      return {
        refId: t.refId || String.fromCharCode(65 + idx),
        datasource: resolvedDsUid ? { uid: resolvedDsUid, type: resolvedDsType } : undefined,
        expr: interpolatedExpr,
        rawSql: resolvedDsType?.includes('sql') || resolvedDsType?.includes('postgres') || resolvedDsType?.includes('mysql') ? interpolatedExpr : undefined,
        query: interpolatedExpr,
        maxDataPoints: 500,
        intervalMs: Math.max(15000, Math.floor((toMs - fromMs) / 300)),
      };
    })
  );

  const usableQueries = queries.filter((q) => Boolean(q.datasource?.uid));
  if (usableQueries.length === 0) {
    return {
      status: 'error',
      errors: ['No resolvable data source UID found for panel queries.'],
      frames: [],
      summary: summarizeDataFrames([]),
    };
  }

  try {
    const response = await getBackendSrv().post<{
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

    const frames: DataFrame[] = [];
    const errors: string[] = [];

    for (const [refId, res] of Object.entries(response?.results ?? {})) {
      if (res?.error) {
        errors.push(`Ref ${refId}: ${res.error}`);
      }
      for (const rawFrame of res?.frames ?? []) {
        try {
          frames.push(toDataFrame(rawFrame));
        } catch {
          // Ignore malformed frame objects
        }
      }
    }

    const summary = summarizeDataFrames(frames);
    const status: 'ok' | 'error' | 'empty' =
      errors.length > 0 && summary.totalRows === 0 ? 'error' : summary.totalRows === 0 ? 'empty' : 'ok';

    return { status, errors, frames, summary };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Query execution request failed';
    return {
      status: 'error',
      errors: [message],
      frames: [],
      summary: summarizeDataFrames([]),
    };
  }
}

export function summarizeDataFrames(frames: DataFrame[]): PanelDataSummary {
  let totalRows = 0;
  let nullValueCount = 0;
  let nanValueCount = 0;
  const fieldNameSet = new Set<string>();
  const numericStats: PanelDataSummary['numericStats'] = [];
  const sampleRows: Array<Record<string, string | number | null>> = [];

  for (const frame of frames) {
    totalRows += frame.length;
    for (const field of frame.fields) {
      fieldNameSet.add(field.name);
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
        const min = count > 0 ? Math.min(...nums) : null;
        const max = count > 0 ? Math.max(...nums) : null;
        const mean = count > 0 ? nums.reduce((a, b) => a + b, 0) / count : null;
        const latest = count > 0 ? nums[count - 1] : null;
        const variance =
          count > 1 && mean !== null ? nums.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / (count - 1) : 0;
        numericStats.push({
          fieldName: frame.name ? `${frame.name}:${field.name}` : field.name,
          min,
          max,
          mean: mean !== null ? Number(mean.toFixed(4)) : null,
          latest: latest !== null ? Number(latest.toFixed(4)) : null,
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

    const rowSampleCount = Math.min(3, frame.length);
    for (let r = 0; r < rowSampleCount && sampleRows.length < 6; r++) {
      const rowObj: Record<string, string | number | null> = {};
      for (const field of frame.fields) {
        const val = field.values[r];
        rowObj[field.name] = val === undefined ? null : typeof val === 'number' || typeof val === 'string' ? val : String(val);
      }
      sampleRows.push(rowObj);
    }
  }

  return {
    frameCount: frames.length,
    totalRows,
    nullValueCount,
    nanValueCount,
    fieldNames: Array.from(fieldNameSet),
    numericStats,
    sampleRows,
  };
}
