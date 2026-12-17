import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { PluginType } from '@grafana/data';
import AppConfig, { AppConfigProps } from './AppConfig';

jest.mock('@grafana/llm', () => ({
  llm: {
    enabled: jest.fn().mockResolvedValue(true),
    health: jest.fn().mockResolvedValue({ configured: true, ok: true }),
  },
  mcp: {
    enabled: jest.fn().mockResolvedValue(false),
  },
}));

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: () => ({
    get: jest.fn().mockResolvedValue({ status: 'ok' }),
    fetch: jest.fn(),
  }),
}));

describe('Components/AppConfig', () => {
  it('renders centralized LLM notice, redaction settings, and save button without API key inputs', async () => {
    const props = {
      plugin: {
        meta: {
          id: 'shortpiranha1554-aidoctor-app',
          name: 'Grafana AI Doctor',
          type: PluginType.app,
          enabled: true,
          jsonData: {},
        },
      },
      query: {},
    } as unknown as AppConfigProps;

    render(<AppConfig plugin={props.plugin} query={props.query} />);

    await waitFor(() => expect(screen.getByTestId('ai-doctor-config-form')).toBeInTheDocument());
    expect(screen.getByText(/Centralized LLM Authentication via Grafana LLM App/i)).toBeInTheDocument();
    expect(screen.getByTestId('save-config-btn')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/secret api key/i)).not.toBeInTheDocument();
  });
});
