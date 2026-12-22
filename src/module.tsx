import React, { Suspense, lazy } from 'react';
import {
  AppPlugin,
  PluginExtensionDataSourceConfigActionsContext,
  PluginExtensionPanelContext,
  PluginExtensionPoints,
} from '@grafana/data';
import { locationService } from '@grafana/runtime';
import { LoadingPlaceholder } from '@grafana/ui';
import type { AppConfigProps } from './components/AppConfig/AppConfig';
import { DashboardSidebarExtension } from './components/DashboardSidebarExtension';
import { PLUGIN_BASE_URL, ROUTES } from './constants';
import { setActivePanelExtensionContext } from './services/dashboard/extensionBridge';
import { AppPluginSettings } from './types';

const App = lazy(() => import('./components/App/App'));
const LazyAppConfig = lazy(() => import('./components/AppConfig/AppConfig'));

const AppConfig = (props: AppConfigProps) => (
  <Suspense fallback={<LoadingPlaceholder text="Loading configuration..." />}>
    <LazyAppConfig {...props} />
  </Suspense>
);

export const plugin = new AppPlugin<AppPluginSettings>()
  .setRootPage(App)
  .addConfigPage({
    title: 'Configuration',
    icon: 'cog',
    body: AppConfig,
    id: 'configuration',
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Analyze with AI Doctor',
    description: 'Diagnose panel queries, returned frames, thresholds, and root causes with Grafana AI Doctor',
    icon: 'heart',
    targets: [PluginExtensionPoints.DashboardPanelMenu],
    path: `${PLUGIN_BASE_URL}/${ROUTES.Panels}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const panelId = context?.id;
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.Panels}?dashboardUid=${encodeURIComponent(uid)}&panelId=${panelId ?? ''}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.Panels}`;
      return {
        path,
        onClick: () => {
          setActivePanelExtensionContext(context);
          locationService.push(path);
        },
      };
    },
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Correlate Logs + Metrics',
    description: 'Correlate panel metrics directly with application logs and error signatures in Grafana AI Doctor',
    icon: 'link',
    targets: [PluginExtensionPoints.DashboardPanelMenu, PluginExtensionPoints.CommandPalette],
    path: `${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const panelId = context?.id;
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}?dashboardUid=${encodeURIComponent(uid)}&panelId=${panelId ?? ''}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.LogsMetricsCorrelation}`;
      return { path };
    },
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Analyze Related Traces',
    description: 'Inspect distributed Tempo/Jaeger spans and critical paths for this time window',
    icon: 'sitemap',
    targets: [PluginExtensionPoints.DashboardPanelMenu],
    path: `${PLUGIN_BASE_URL}/${ROUTES.Traces}`,
    configure: (context) => {
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      return {
        path: `${PLUGIN_BASE_URL}/${ROUTES.Traces}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      };
    },
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Detect Anomalies',
    description: 'Run statistical MAD, Z-score, EWMA, and change-point anomaly scans on this panel',
    icon: 'exclamation-triangle',
    targets: [PluginExtensionPoints.DashboardPanelMenu],
    path: `${PLUGIN_BASE_URL}/${ROUTES.Anomalies}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const panelId = context?.id;
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.Anomalies}?dashboardUid=${encodeURIComponent(uid)}&panelId=${panelId ?? ''}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.Anomalies}`;
      return { path };
    },
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Investigate Root Cause',
    description: 'Launch 10-step structured root cause analysis inheriting dashboard, panel, and time range',
    icon: 'search',
    targets: [PluginExtensionPoints.DashboardPanelMenu],
    path: `${PLUGIN_BASE_URL}/${ROUTES.RCA}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const panelId = context?.id;
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.RCA}?dashboardUid=${encodeURIComponent(uid)}&panelId=${panelId ?? ''}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.RCA}`;
      return { path };
    },
  })
  .addLink<PluginExtensionPanelContext>({
    title: 'Open Incident Workspace',
    description: 'Open Multi-Signal Correlation & Incident Investigation Workspace in Grafana AI Doctor',
    icon: 'link',
    targets: [PluginExtensionPoints.DashboardPanelMenu, PluginExtensionPoints.CommandPalette],
    path: `${PLUGIN_BASE_URL}/${ROUTES.MultiSignalCorrelation}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const rawFrom = context?.timeRange?.from;
      const rawTo = context?.timeRange?.to;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const to = typeof rawTo === 'string' ? rawTo : rawTo?.toISOString?.() || 'now';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.MultiSignalCorrelation}?dashboardUid=${encodeURIComponent(uid)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.MultiSignalCorrelation}`;
      return { path };
    },
  })
  .addLink<PluginExtensionDataSourceConfigActionsContext>({
    title: 'AI Doctor: Diagnose Data Source',
    description: 'Investigate data-source health and query errors in Grafana AI Doctor',
    icon: 'search',
    targets: [PluginExtensionPoints.DataSourceConfigActions],
    path: `${PLUGIN_BASE_URL}/${ROUTES.Metrics}`,
  })
  .addComponent({
    title: 'AI Doctor Dashboard Assistant',
    description: 'Launch dashboard-level AI health scoring and evidence-backed diagnostics from the dashboard sidebar',
    targets: [PluginExtensionPoints.DashboardSidebar],
    component: DashboardSidebarExtension,
  });
