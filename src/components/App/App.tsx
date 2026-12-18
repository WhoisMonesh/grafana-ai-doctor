import React, { Suspense, lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppRootProps } from '@grafana/data';
import { LoadingPlaceholder } from '@grafana/ui';
import { ROUTES } from '../../constants';
import { AppPluginSettings } from '../../types';

const OverviewPage = lazy(() => import('../../pages/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const DashboardAnalyzerPage = lazy(() =>
  import('../../pages/DashboardAnalyzerPage').then((m) => ({ default: m.DashboardAnalyzerPage }))
);
const PanelAnalyzerPage = lazy(() =>
  import('../../pages/PanelAnalyzerPage').then((m) => ({ default: m.PanelAnalyzerPage }))
);
const RootCauseAnalysisPage = lazy(() =>
  import('../../pages/RootCauseAnalysisPage').then((m) => ({ default: m.RootCauseAnalysisPage }))
);
const MetricsIntelligencePage = lazy(() =>
  import('../../pages/MetricsIntelligencePage').then((m) => ({ default: m.MetricsIntelligencePage }))
);
const LogsIntelligencePage = lazy(() =>
  import('../../pages/LogsIntelligencePage').then((m) => ({ default: m.LogsIntelligencePage }))
);
const TracesIntelligencePage = lazy(() =>
  import('../../pages/TracesIntelligencePage').then((m) => ({ default: m.TracesIntelligencePage }))
);
const AnomalyDetectionPage = lazy(() =>
  import('../../pages/AnomalyDetectionPage').then((m) => ({ default: m.AnomalyDetectionPage }))
);
const IncidentReportsPage = lazy(() =>
  import('../../pages/IncidentReportsPage').then((m) => ({ default: m.IncidentReportsPage }))
);

function App(props: AppRootProps<Partial<AppPluginSettings>>) {
  const settings = props.meta?.jsonData;

  return (
    <Suspense fallback={<LoadingPlaceholder text="Loading Grafana AI Doctor..." />}>
      <Routes>
        <Route path={ROUTES.Overview} element={<OverviewPage settings={settings} />} />
        <Route path={ROUTES.Dashboards} element={<DashboardAnalyzerPage settings={settings} />} />
        <Route path={ROUTES.Panels} element={<PanelAnalyzerPage settings={settings} />} />
        <Route path={ROUTES.RCA} element={<RootCauseAnalysisPage settings={settings} />} />
        <Route path={ROUTES.Metrics} element={<MetricsIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Logs} element={<LogsIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Traces} element={<TracesIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Anomalies} element={<AnomalyDetectionPage settings={settings} />} />
        <Route path={ROUTES.Reports} element={<IncidentReportsPage />} />
        <Route path="*" element={<OverviewPage settings={settings} />} />
      </Routes>
    </Suspense>
  );
}

export default App;
