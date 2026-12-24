import { lastValueFrom } from 'rxjs';
import { getBackendSrv, getDataSourceSrv } from '@grafana/runtime';
import { PLUGIN_ID } from '../../constants';
import {
  BackendHealthCapabilities,
  DashboardSummaryItem,
  DatasourceHealthItem,
  GrafanaAlertSnapshot,
  InvestigationReport,
} from '../../types';

export interface RawGrafanaDashboardResponse {
  meta: {
    folderTitle?: string;
    slug?: string;
    url?: string;
  };
  dashboard: {
    uid: string;
    title: string;
    tags?: string[];
    time?: { from?: string; to?: string };
    templating?: { list?: Array<Record<string, unknown>> };
    panels?: Array<Record<string, unknown>>;
  };
}

export async function listDashboards(query = '', limit = 50): Promise<DashboardSummaryItem[]> {
  const params = new URLSearchParams({
    type: 'dash-db',
    limit: String(limit),
  });
  if (query.trim()) {
    params.set('query', query.trim());
  }
  const items = await getBackendSrv().get<Array<Record<string, unknown>>>(`/api/search?${params.toString()}`);
  return (items ?? []).map((item) => ({
    uid: String(item.uid ?? ''),
    title: String(item.title ?? 'Untitled dashboard'),
    folderTitle: item.folderTitle ? String(item.folderTitle) : undefined,
    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
    url: String(item.url ?? ''),
  }));
}

export async function getDashboardByUid(uid: string): Promise<RawGrafanaDashboardResponse> {
  if (!uid || !/^[a-zA-Z0-9_-]+$/.test(uid)) {
    throw new Error('Invalid dashboard UID.');
  }
  return getBackendSrv().get<RawGrafanaDashboardResponse>(`/api/dashboards/uid/${encodeURIComponent(uid)}`);
}

export async function getDashboardAnnotations(
  dashboardUid: string,
  fromMs: number,
  toMs: number
): Promise<Array<{ time: number; text: string; tags: string[] }>> {
  try {
    const params = new URLSearchParams({
      from: String(fromMs),
      to: String(toMs),
      limit: '50',
    });
    if (dashboardUid) {
      params.set('dashboardUID', dashboardUid);
    }
    const list = await getBackendSrv().get<Array<Record<string, unknown>>>(`/api/annotations?${params.toString()}`);
    return (list ?? []).map((a) => ({
      time: Number(a.time ?? 0),
      text: String(a.text ?? ''),
      tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
    }));
  } catch {
    return [];
  }
}

export async function listDatasourcesWithHealth(checkHealth = false): Promise<DatasourceHealthItem[]> {
  let rawList: Array<{
    uid: string;
    name: string;
    type: string;
    url?: string;
    isDefault?: boolean;
    readOnly?: boolean;
  }> = [];

  try {
    rawList = await getBackendSrv().get('/api/datasources');
  } catch {
    // Non-admin users may not have access to /api/datasources; use getDataSourceSrv().getList() which respects RBAC.
    const dsList = getDataSourceSrv().getList();
    rawList = dsList.map((ds) => ({
      uid: ds.uid,
      name: ds.name,
      type: ds.type,
      isDefault: Boolean(ds.isDefault),
      readOnly: Boolean(ds.readOnly),
    }));
  }

  const now = new Date().toISOString();
  const items: DatasourceHealthItem[] = await Promise.all(
    rawList.map(async (ds) => {
      if (!checkHealth) {
        return {
          uid: ds.uid,
          name: ds.name,
          type: ds.type,
          url: ds.url,
          isDefault: Boolean(ds.isDefault),
          readOnly: Boolean(ds.readOnly),
          healthStatus: 'unknown',
          checkedAt: now,
        };
      }
      try {
        const res = await getBackendSrv().get<{ status?: string; message?: string }>(
          `/api/datasources/uid/${encodeURIComponent(ds.uid)}/health`
        );
        const ok = (res?.status || '').toUpperCase() === 'OK';
        return {
          uid: ds.uid,
          name: ds.name,
          type: ds.type,
          url: ds.url,
          isDefault: Boolean(ds.isDefault),
          readOnly: Boolean(ds.readOnly),
          healthStatus: ok ? 'ok' : 'error',
          healthMessage: res?.message,
          checkedAt: now,
        };
      } catch (err: unknown) {
        return {
          uid: ds.uid,
          name: ds.name,
          type: ds.type,
          url: ds.url,
          isDefault: Boolean(ds.isDefault),
          readOnly: Boolean(ds.readOnly),
          healthStatus: 'error',
          healthMessage: err instanceof Error ? err.message : 'Health check failed or insufficient permissions',
          checkedAt: now,
        };
      }
    })
  );

  return items;
}

export async function fetchBackendCapabilities(): Promise<BackendHealthCapabilities | null> {
  try {
    return await getBackendSrv().get<BackendHealthCapabilities>(`/api/plugins/${PLUGIN_ID}/resources/capabilities`);
  } catch {
    return null;
  }
}

export async function fetchFiringGrafanaAlerts(): Promise<GrafanaAlertSnapshot[]> {
  try {
    const raw = await getBackendSrv().get<
      Array<{
        fingerprint?: string;
        labels?: Record<string, string>;
        annotations?: Record<string, string>;
        startsAt?: string;
        status?: { state?: string };
      }>
    >('/api/alertmanager/grafana/api/v2/alerts?active=true&silenced=false&inhibited=false');

    if (!Array.isArray(raw)) {
      return [];
    }

    return raw.slice(0, 50).map((a, idx) => {
      const labels = a.labels ?? {};
      const annotations = a.annotations ?? {};
      return {
        fingerprint: a.fingerprint || `alert-${idx}`,
        name: labels.alertname || annotations.summary || 'Unnamed Alert',
        state: a.status?.state || 'active',
        severity: labels.severity || 'warning',
        summary: annotations.description || annotations.summary || annotations.message || '',
        labels,
        startsAt: a.startsAt || new Date().toISOString(),
      };
    });
  } catch {
    // User lacks alerting permission or Unified Alerting is disabled; degrade gracefully
    return [];
  }
}

export async function listInvestigationReports(): Promise<InvestigationReport[]> {
  try {
    const resp = await getBackendSrv().get<{
      reports?: Array<{ payload?: InvestigationReport }>;
    }>(`/api/plugins/${PLUGIN_ID}/resources/reports`);
    return (resp?.reports ?? [])
      .map((item) => item.payload)
      .filter((p): p is InvestigationReport => Boolean(p));
  } catch {
    return [];
  }
}

export async function saveInvestigationReport(report: InvestigationReport): Promise<boolean> {
  try {
    const req = getBackendSrv().fetch({
      url: `/api/plugins/${PLUGIN_ID}/resources/reports`,
      method: 'POST',
      data: {
        id: report.id,
        title: report.title,
        kind: report.kind,
        dashboardUid: report.dashboardUid,
        dashboardTitle: report.dashboardTitle,
        panelId: report.panelId,
        panelTitle: report.panelTitle,
        overallSeverity: report.overallSeverity,
        confidence: report.confidence,
        payload: report,
      },
    });
    await lastValueFrom(req);
    return true;
  } catch {
    return false;
  }
}

export async function validateQueryInBackend(
  dialect: string,
  query: string
): Promise<{
  valid: boolean;
  dialect: string;
  findings: Array<{ severity: string; code: string; message: string; suggestion?: string }>;
} | null> {
  try {
    const req = getBackendSrv().fetch<{
      valid: boolean;
      dialect: string;
      findings: Array<{ severity: string; code: string; message: string; suggestion?: string }>;
    }>({
      url: `/api/plugins/${PLUGIN_ID}/resources/validate-query`,
      method: 'POST',
      data: { dialect, query },
    });
    const resp = await lastValueFrom(req);
    return resp.data ?? null;
  } catch {
    return null;
  }
}

export async function deleteInvestigationReport(id: string): Promise<boolean> {
  try {
    const req = getBackendSrv().fetch({
      url: `/api/plugins/${PLUGIN_ID}/resources/reports/${encodeURIComponent(id)}`,
      method: 'DELETE',
    });
    await lastValueFrom(req);
    return true;
  } catch {
    return false;
  }
}
