import { PluginExtensionPanelContext } from '@grafana/data';

let latestPanelContext: PluginExtensionPanelContext | null = null;

export function setActivePanelExtensionContext(ctx: PluginExtensionPanelContext | undefined): void {
  latestPanelContext = ctx ?? null;
}

export function getActivePanelExtensionContext(
  dashboardUid?: string,
  panelId?: number
): PluginExtensionPanelContext | null {
  if (!latestPanelContext) {
    return null;
  }
  if (dashboardUid && latestPanelContext.dashboard?.uid !== dashboardUid) {
    return null;
  }
  if (panelId !== undefined && latestPanelContext.id !== panelId) {
    return null;
  }
  return latestPanelContext;
}
