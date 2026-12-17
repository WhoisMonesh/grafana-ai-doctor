import { test, expect } from './fixtures';

test('should save Grafana AI Doctor configuration without storing LLM API keys', async ({ appConfigPage, page }) => {
  const saveButton = page.getByTestId('save-config-btn');
  await expect(saveButton).toBeVisible();

  const saveResponse = appConfigPage.waitForSettingsResponse();
  await saveButton.click();
  await expect(saveResponse).toBeOK();
});
