import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { AppRootProps, PluginType } from '@grafana/data';
import { render, cleanup, waitFor } from '@testing-library/react';
import App from './App';

jest.mock('@grafana/llm', () => ({
  llm: {
    Model: { BASE: 'base', LARGE: 'large' },
    enabled: jest.fn().mockResolvedValue(false),
    health: jest.fn().mockResolvedValue({ configured: false, ok: false }),
  },
  mcp: {
    enabled: jest.fn().mockResolvedValue(false),
  },
}));

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  PluginPage: ({ children, subTitle, actions }: { children: React.ReactNode; subTitle?: React.ReactNode; actions?: React.ReactNode }) => (
    <div>
      {subTitle && <div>{subTitle}</div>}
      {actions}
      {children}
    </div>
  ),
  getBackendSrv: () => ({
    get: jest.fn().mockResolvedValue([]),
    fetch: jest.fn(),
  }),
  getDataSourceSrv: () => ({
    getList: () => [],
  }),
}));

describe('Components/App', () => {
  let props: AppRootProps;

  beforeEach(() => {
    jest.clearAllMocks();
    props = {
      basename: 'a/shortpiranha1554-aidoctor-app',
      meta: {
        id: 'shortpiranha1554-aidoctor-app',
        name: 'Grafana AI Doctor',
        type: PluginType.app,
        enabled: true,
        jsonData: {},
      },
      query: {},
      path: '',
      onNavChanged: jest.fn(),
    } as unknown as AppRootProps;
  });

  afterEach(() => {
    cleanup();
  });

  test('renders AI Overview route cleanly', async () => {
    const { getByText } = render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <App {...props} />
      </MemoryRouter>
    );

    await waitFor(
      () => expect(getByText(/Real-time diagnostic telemetry from your Grafana instance/i)).toBeInTheDocument(),
      { timeout: 3000 }
    );
  });
});
