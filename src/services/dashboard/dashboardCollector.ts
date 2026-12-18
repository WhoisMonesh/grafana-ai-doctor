import { getDataSourceSrv } from '@grafana/runtime';
import {
  DashboardSnapshot,
  DashboardVariableSnapshot,
  PanelQueryDefinition,
  PanelSnapshot,
} from '../../types';
import { executePanelQueries, resolveTimeRangeMs } from '../datasource/datasourceService';
import { getDashboardAnnotations, getDashboardByUid } from '../grafana/grafanaApi';

export interface CollectDashboardOptions {
  executeQueries?: boolean;
  fromOverride?: string;
  toOverride?: string;
}

export async function collectDashboardSnapshot(
  uid: string,
  options: CollectDashboardOptions = {}
): Promise<DashboardSnapshot> {
  const { executeQueries = true, fromOverride, toOverride } = options;
  const resp = await getDashboardByUid(uid);
  const dash = resp.dashboard;
  const from = fromOverride || dash.time?.from || 'now-1h';
  const to = toOverride || dash.time?.to || 'now';
  const { fromMs, toMs } = resolveTimeRangeMs(from, to);

  const variables = extractDashboardVariables(dash.templating?.list ?? []);
  const annotations = await getDashboardAnnotations(dash.uid, fromMs, toMs);
  const rawPanels = flattenPanels(dash.panels ?? []);

  const scopedVars: Record<string, { text: string; value: string }> = {};
  for (const v of variables) {
    scopedVars[v.name] = { text: v.currentText, value: v.currentValue };
  }

  const panels: PanelSnapshot[] = await Promise.all(
    rawPanels.map(async (rawPanel) => {
      const id = Number(rawPanel.id ?? 0);
      const title = String(rawPanel.title ?? `Panel ${id}`);
      const description = rawPanel.description ? String(rawPanel.description) : undefined;
      const type = String(rawPanel.type ?? 'unknown');
      const datasourceRef = normalizeDatasourceRef(rawPanel.datasource, scopedVars);
      const targets = extractPanelTargets(rawPanel.targets, datasourceRef?.uid, datasourceRef?.type, scopedVars);
      const transformations = Array.isArray(rawPanel.transformations) ? rawPanel.transformations : [];
      const fieldConfig = (rawPanel.fieldConfig as { defaults?: Record<string, unknown> } | undefined)?.defaults;
      const unit = fieldConfig?.unit ? String(fieldConfig.unit) : undefined;
      const thresholdsSummary = summarizeThresholds(fieldConfig?.thresholds as Record<string, unknown> | undefined);

      if (!executeQueries) {
        return {
          id,
          title,
          description,
          type,
          datasourceRef,
          targets,
          transformationsCount: transformations.length,
          unit,
          thresholdsSummary,
          timeRange: { from, to },
          executionStatus: 'not_executed',
          queryErrors: [],
          partialQueryWarnings: [],
          frames: [],
          dataSummary: {
            frameCount: 0,
            totalRows: 0,
            nullValueCount: 0,
            nanValueCount: 0,
            fieldNames: [],
            numericStats: [],
            sampleRows: [],
          },
        };
      }

      const outcome = await executePanelQueries(targets, datasourceRef?.uid, from, to, scopedVars);
      return {
        id,
        title,
        description,
        type,
        datasourceRef,
        targets,
        transformationsCount: transformations.length,
        unit,
        thresholdsSummary,
        timeRange: { from, to },
        executionStatus: outcome.status,
        queryErrors: outcome.errors,
        partialQueryWarnings: outcome.partialWarnings,
        frames: outcome.frames,
        dataSummary: outcome.summary,
      };
    })
  );

  return {
    uid: dash.uid,
    title: dash.title || 'Untitled Dashboard',
    tags: Array.isArray(dash.tags) ? dash.tags.map(String) : [],
    folderTitle: resp.meta?.folderTitle,
    timeRange: { from, to },
    variables,
    annotations,
    panels,
    collectedAt: new Date().toISOString(),
  };
}

function flattenPanels(panels: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const flat: Array<Record<string, unknown>> = [];
  for (const p of panels) {
    if (p.type === 'row') {
      if (Array.isArray(p.panels)) {
        flat.push(...flattenPanels(p.panels as Array<Record<string, unknown>>));
      }
      continue;
    }
    flat.push(p);
  }
  return flat;
}

export function extractDashboardVariables(list: Array<Record<string, unknown>>): DashboardVariableSnapshot[] {
  return list.map((v) => {
    const name = String(v.name ?? 'unnamed');
    const type = String(v.type ?? 'query');
    const current = (v.current ?? {}) as { text?: unknown; value?: unknown };
    const options = Array.isArray(v.options) ? v.options : [];
    const currentText = Array.isArray(current.text) ? current.text.join(', ') : String(current.text ?? '');
    const currentValue = Array.isArray(current.value) ? current.value.join(',') : String(current.value ?? '');

    let isBroken = false;
    let issueReason: string | undefined;

    if (Boolean((v as { error?: unknown }).error)) {
      isBroken = true;
      issueReason = 'Variable query returned an error in dashboard definition.';
    } else if ((type === 'query' || type === 'custom') && options.length === 0 && !currentValue) {
      isBroken = true;
      issueReason = 'Variable has zero resolved options and no active selection.';
    } else if (/^\$\{?__.*error/i.test(currentValue) || currentText === 'None' || currentText === 'undefined') {
      isBroken = true;
      issueReason = `Variable current selection looks unresolved ("${currentText || currentValue}").`;
    }

    return {
      name,
      label: v.label ? String(v.label) : undefined,
      type,
      currentText,
      currentValue,
      optionCount: options.length,
      isBroken,
      issueReason,
    };
  });
}

function normalizeDatasourceRef(
  ds: unknown,
  scopedVars?: Record<string, { text: string; value: string }>
): { uid?: string; type?: string; name?: string } | undefined {
  let uid: string | undefined;
  let type: string | undefined;
  let name: string | undefined;

  if (typeof ds === 'string') {
    uid = ds;
  } else if (ds && typeof ds === 'object') {
    const obj = ds as Record<string, unknown>;
    uid = obj.uid ? String(obj.uid) : undefined;
    type = obj.type ? String(obj.type) : undefined;
    name = obj.name ? String(obj.name) : undefined;
  }

  if (uid && uid.startsWith('$') && scopedVars) {
    const varName = uid.replace(/^\$\{?|\}?$/g, '');
    if (scopedVars[varName]?.value) {
      uid = scopedVars[varName].value;
    }
  }

  if (uid === '-- Mixed --' || type === 'datasource') {
    return { uid: '-- Mixed --', type: 'datasource', name: 'Mixed' };
  }

  if (uid && !uid.startsWith('$') && uid !== '__expr__') {
    try {
      const settings = getDataSourceSrv().getInstanceSettings(uid);
      if (settings) {
        uid = settings.uid;
        type = type || settings.type;
        name = name || settings.name;
      }
    } catch {
      // Preserve raw ref if datasource is missing or inaccessible
    }
  } else if (!uid) {
    try {
      const def = getDataSourceSrv().getInstanceSettings(undefined);
      if (def) {
        uid = def.uid;
        type = type || def.type;
        name = name || def.name;
      }
    } catch {
      // Ignore in test environment
    }
  }

  return uid || type || name ? { uid, type, name } : undefined;
}

function extractPanelTargets(
  rawTargets: unknown,
  defaultUid?: string,
  defaultType?: string,
  scopedVars?: Record<string, { text: string; value: string }>
): PanelQueryDefinition[] {
  if (!Array.isArray(rawTargets)) {
    return [];
  }
  return rawTargets.map((t, idx) => {
    const obj = (t ?? {}) as Record<string, unknown>;
    const ref = normalizeDatasourceRef(obj.datasource, scopedVars);
    const expr =
      (typeof obj.expr === 'string' && obj.expr) ||
      (typeof obj.query === 'string' && obj.query) ||
      (typeof obj.rawSql === 'string' && obj.rawSql) ||
      (typeof obj.sql === 'string' && obj.sql) ||
      (typeof obj.queryText === 'string' && obj.queryText) ||
      (typeof obj.expression === 'string' && obj.expression) ||
      (typeof obj.scenarioId === 'string' && `scenario:${obj.scenarioId}`) ||
      (typeof obj.metricName === 'string' && obj.metricName) ||
      '';
    return {
      refId: obj.refId ? String(obj.refId) : String.fromCharCode(65 + idx),
      datasourceUid: ref?.uid ?? (defaultUid === '-- Mixed --' ? undefined : defaultUid),
      datasourceType: ref?.type ?? (defaultType === 'datasource' ? undefined : defaultType),
      rawExpr: expr,
      format: obj.format ? String(obj.format) : undefined,
      hidden: Boolean(obj.hide),
      rawTarget: obj,
    };
  });
}

function summarizeThresholds(thresholds?: Record<string, unknown>): string | undefined {
  if (!thresholds) {
    return undefined;
  }
  const steps = Array.isArray(thresholds.steps) ? thresholds.steps : [];
  if (steps.length === 0) {
    return undefined;
  }
  return steps
    .map((s) => {
      const step = s as { value?: unknown; color?: string };
      return `${step.value === null || step.value === undefined ? 'base' : step.value}:${step.color ?? 'default'}`;
    })
    .join(', ');
}
