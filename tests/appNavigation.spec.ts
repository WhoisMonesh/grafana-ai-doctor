import { test, expect } from './fixtures';
import { ROUTES } from '../src/constants';

test.describe('Grafana AI Doctor navigation', () => {
  test('AI Overview renders successfully', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Overview}`);
    await expect(page.getByTestId('ai-overview-page')).toBeVisible();
  });

  test('Dashboard Analyzer renders successfully', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Dashboards}`);
    await expect(page.getByTestId('dashboard-analyzer-page')).toBeVisible();
  });

  test('Panel Analyzer renders successfully', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Panels}`);
    await expect(page.getByTestId('panel-analyzer-page')).toBeVisible();
  });

  test('RCA, Metrics, Logs, Traces, Anomalies, and Reports render successfully', async ({ gotoPage, page }) => {
    for (const route of [ROUTES.RCA, ROUTES.Metrics, ROUTES.Logs, ROUTES.Traces, ROUTES.Anomalies, ROUTES.Reports]) {
      await gotoPage(`/${route}`);
      await expect(page.locator('h2')).toBeVisible();
    }
  });
});
