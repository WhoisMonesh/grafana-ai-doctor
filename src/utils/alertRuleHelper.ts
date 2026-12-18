import { SeverityLevel } from '../types';

/**
 * Generates an advisory Grafana Unified Alerting rule YAML snippet from an existing
 * diagnostic query and component label so SREs can set up proactive alerting.
 */
export function generateGrafanaAlertRuleYaml(
  title: string,
  queryExpr: string,
  severity: SeverityLevel = 'high',
  component = 'service'
): string {
  const safeName = title.replace(/[^a-zA-Z0-9 _:-]/g, '').slice(0, 70) || 'AI Doctor Guardrail Alert';
  const cleanQuery = queryExpr.trim() || 'up == 0';
  const safeSeverity = severity === 'critical' ? 'critical' : 'warning';

  return [
    'apiVersion: 1',
    'groups:',
    '  - orgId: 1',
    '    name: ai-doctor-recommended-alerts',
    '    interval: 1m',
    '    rules:',
    `      - uid: aidoctor-${Math.abs(simpleHash(safeName)).toString(36)}`,
    `        title: "${safeName}"`,
    '        condition: C',
    '        for: 5m',
    '        noDataState: Alerting',
    '        execErrState: Alerting',
    '        annotations:',
    `          summary: "Detected issue on ${component.replace(/"/g, '')}"`,
    '        labels:',
    `          severity: ${safeSeverity}`,
    '          source: grafana-ai-doctor',
    '        data:',
    '          - refId: A',
    '            relativeTimeRange: { from: 300, to: 0 }',
    '            model:',
    `              expr: "${cleanQuery.replace(/"/g, '\\"')}"`,
  ].join('\n');
}

function simpleHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}
