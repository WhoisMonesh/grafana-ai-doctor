import { generateGrafanaAlertRuleYaml } from './alertRuleHelper';

describe('utils/alertRuleHelper', () => {
  it('generates valid Grafana Unified Alerting YAML snippet with clean escaping', () => {
    const yaml = generateGrafanaAlertRuleYaml(
      'Disk Saturation Z:',
      'windows_logical_disk_free_bytes{volume="Z:"} < 10',
      'critical',
      'credit-cards'
    );
    expect(yaml).toContain('apiVersion: 1');
    expect(yaml).toContain('title: "Disk Saturation Z:"');
    expect(yaml).toContain('severity: critical');
    expect(yaml).toContain('source: grafana-ai-doctor');
    expect(yaml).toContain('windows_logical_disk_free_bytes{volume=\\"Z:\\"} < 10');
  });
});
