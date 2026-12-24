import React, { Suspense, lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { AppRootProps } from '@grafana/data';
import { LoadingPlaceholder } from '@grafana/ui';
import { ROUTES } from '../../constants';
import { AppPluginSettings } from '../../types';

const OverviewPage = lazy(() => import('../../pages/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const DataSourcesPage = lazy(() => import('../../pages/DataSourcesPage').then((m) => ({ default: m.DataSourcesPage })));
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
const LogsMetricsCorrelationPage = lazy(() =>
  import('../../pages/LogsMetricsCorrelationPage').then((m) => ({ default: m.LogsMetricsCorrelationPage }))
);
const MultiSignalCorrelationPage = lazy(() =>
  import('../../pages/MultiSignalCorrelationPage').then((m) => ({ default: m.MultiSignalCorrelationPage }))
);
const AnomalyDetectionPage = lazy(() =>
  import('../../pages/AnomalyDetectionPage').then((m) => ({ default: m.AnomalyDetectionPage }))
);
const ServiceDependencyMapPage = lazy(() =>
  import('../../pages/ServiceDependencyMapPage').then((m) => ({ default: m.ServiceDependencyMapPage }))
);
const LiveIncidentMonitorPage = lazy(() =>
  import('../../pages/LiveIncidentMonitorPage').then((m) => ({ default: m.LiveIncidentMonitorPage }))
);
const PredictiveIntelligencePage = lazy(() =>
  import('../../pages/PredictiveIntelligencePage').then((m) => ({ default: m.PredictiveIntelligencePage }))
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
        <Route path={ROUTES.DataSources} element={<DataSourcesPage settings={settings} />} />
        <Route path={ROUTES.Dashboards} element={<DashboardAnalyzerPage settings={settings} />} />
        <Route path={ROUTES.Panels} element={<PanelAnalyzerPage settings={settings} />} />
        <Route path={ROUTES.RCA} element={<RootCauseAnalysisPage settings={settings} />} />
        <Route path={ROUTES.Metrics} element={<MetricsIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Logs} element={<LogsIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Traces} element={<TracesIntelligencePage settings={settings} />} />
        <Route path={ROUTES.LogsMetricsCorrelation} element={<LogsMetricsCorrelationPage settings={settings} />} />
        <Route path={ROUTES.MultiSignalCorrelation} element={<MultiSignalCorrelationPage settings={settings} />} />
        <Route path={ROUTES.Anomalies} element={<AnomalyDetectionPage settings={settings} />} />
        <Route path={ROUTES.DependencyMap} element={<ServiceDependencyMapPage />} />
        <Route path={ROUTES.LiveMonitor} element={<LiveIncidentMonitorPage settings={settings} />} />
        <Route path={ROUTES.Predictive} element={<PredictiveIntelligencePage settings={settings} />} />
        <Route path={ROUTES.Reports} element={<IncidentReportsPage />} />
        <Route path="*" element={<OverviewPage settings={settings} />} />
      </Routes>
    </Suspense>
  );
}

export default App;
