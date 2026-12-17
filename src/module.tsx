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
    title: 'AI Doctor: Analyze Panel',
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
    title: 'AI Doctor: Analyze Dashboard',
    description: 'Run full dashboard health scoring and cross-panel diagnostics in Grafana AI Doctor',
    icon: 'apps',
    targets: [PluginExtensionPoints.DashboardPanelMenu, PluginExtensionPoints.CommandPalette],
    path: `${PLUGIN_BASE_URL}/${ROUTES.Dashboards}`,
    configure: (context) => {
      const uid = context?.dashboard?.uid;
      const rawFrom = context?.timeRange?.from;
      const from = typeof rawFrom === 'string' ? rawFrom : rawFrom?.toISOString?.() || 'now-1h';
      const path = uid
        ? `${PLUGIN_BASE_URL}/${ROUTES.Dashboards}?dashboardUid=${encodeURIComponent(uid)}&from=${encodeURIComponent(from)}`
        : `${PLUGIN_BASE_URL}/${ROUTES.Dashboards}`;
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
