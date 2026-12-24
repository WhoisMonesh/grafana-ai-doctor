import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getBackendSrv, getDataSourceSrv } from '@grafana/runtime';
import { DataSourcesPage } from './DataSourcesPage';

jest.mock('@grafana/llm', () => ({
  llm: { enabled: jest.fn().mockResolvedValue(false), health: jest.fn().mockResolvedValue({ ok: false }) },
  mcp: { enabled: jest.fn().mockResolvedValue(false) },
}));

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  PluginPage: ({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
  getBackendSrv: jest.fn(),
  getDataSourceSrv: jest.fn(),
}));

describe('Pages/DataSourcesPage', () => {
  beforeEach(() => {
    const mockList = [
      {
        uid: 'os-uid',
        name: 'Production OpenSearch',
        type: 'grafana-opensearch-datasource',
        isDefault: false,
        readOnly: true,
        meta: { id: 'grafana-opensearch-datasource', name: 'OpenSearch', logs: true },
        jsonData: {},
      },
      {
        uid: 'prom-uid',
        name: 'Production Prometheus',
        type: 'prometheus',
        isDefault: true,
        readOnly: true,
        meta: { id: 'prometheus', name: 'Prometheus', metrics: true },
        jsonData: {},
      },
    ];
    (getDataSourceSrv as jest.Mock).mockReturnValue({
      getList: () => mockList,
      getInstanceSettings: (uid: string) => mockList.find((d) => d.uid === uid),
      get: jest.fn().mockResolvedValue({ uid: 'os-uid', components: {} }),
    });
    (getBackendSrv as jest.Mock).mockReturnValue({
      get: jest.fn().mockRejectedValue(new Error('non-admin')),
      fetch: jest.fn(),
    });
  });

  it('displays multi-capability OpenSearch under both Metrics and Logs filters while keeping Prometheus in Metrics only', async () => {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <DataSourcesPage />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('datasource-card-os-uid')).toBeInTheDocument());
    expect(screen.getByTestId('datasource-card-prom-uid')).toBeInTheDocument();

    // Filter to Metrics -> BOTH OpenSearch and Prometheus appear
    fireEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    expect(screen.getByTestId('datasource-card-os-uid')).toBeInTheDocument();
    expect(screen.getByTestId('datasource-card-prom-uid')).toBeInTheDocument();

    // Filter to Logs -> OpenSearch appears, Prometheus disappears
    fireEvent.click(screen.getByRole('button', { name: 'Logs' }));
    expect(screen.getByTestId('datasource-card-os-uid')).toBeInTheDocument();
    expect(screen.queryByTestId('datasource-card-prom-uid')).not.toBeInTheDocument();
  });
});
