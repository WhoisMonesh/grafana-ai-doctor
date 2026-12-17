import React from 'react';
import { LinkButton, Stack, Text } from '@grafana/ui';
import { PLUGIN_BASE_URL, ROUTES } from '../constants';

interface DashboardSidebarExtensionProps {
  dashboard?: {
    uid?: string;
    title?: string;
  };
}

export const DashboardSidebarExtension: React.FC<DashboardSidebarExtensionProps> = ({ dashboard }) => {
  const uid = dashboard?.uid;
  const analyzerUrl = uid
    ? `${PLUGIN_BASE_URL}/${ROUTES.Dashboards}?dashboardUid=${encodeURIComponent(uid)}`
    : `${PLUGIN_BASE_URL}/${ROUTES.Dashboards}`;
  const rcaUrl = uid
    ? `${PLUGIN_BASE_URL}/${ROUTES.RCA}?dashboardUid=${encodeURIComponent(uid)}`
    : `${PLUGIN_BASE_URL}/${ROUTES.RCA}`;

  return (
    <Stack direction="column" gap={1.5} data-testid="ai-doctor-dashboard-sidebar">
      <Text element="h5">Grafana AI Doctor</Text>
      <Text color="secondary">
        Run evidence-backed health scoring, query diagnostics, and root cause analysis for{' '}
        {dashboard?.title ? `"${dashboard.title}"` : 'this dashboard'}.
      </Text>
      <LinkButton icon="heart" href={analyzerUrl} fullWidth>
        AI Analyze Dashboard
      </LinkButton>
      <LinkButton icon="search" variant="secondary" href={rcaUrl} fullWidth>
        Run 10-Step RCA
      </LinkButton>
    </Stack>
  );
};
