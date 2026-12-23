import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Badge, Stack, useStyles2 } from '@grafana/ui';
import { DashboardHealthScore } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';

export const HealthScoreCard: React.FC<{ health: DashboardHealthScore }> = ({ health }) => {
  const s = useStyles2(getDoctorSharedStyles);
  const barStyle = useStyles2((theme) => getScoreStyles(theme, health.score));

  const gradeColor = health.grade === 'healthy' ? 'green' : health.grade === 'degraded' ? 'orange' : 'red';

  return (
    <div className={s.card} data-testid="dashboard-health-score">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Observability Health Score</h4>
          <span className={s.muted}>Explainable diagnostic index (0–100)</span>
        </div>
        <Stack direction="row" gap={1} alignItems="center">
          <span className={s.statValue}>{health.score}/100</span>
          <Badge text={health.grade.toUpperCase()} color={gradeColor} />
        </Stack>
      </div>

      <div className={barStyle.track}>
        <div className={barStyle.fill} style={{ width: `${health.score}%` }} />
      </div>

      <div className={barStyle.factorList}>
        {health.factors.map((f) => (
          <div key={f.name} className={barStyle.factorRow}>
            <div>
              <strong>{f.name}</strong> ({f.score}/{f.weight})
              <div className={s.muted}>{f.explanation}</div>
            </div>
            <span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
              <Badge
                text={f.deduction > 0 ? `-${f.deduction}` : '0 deduction'}
                color={f.deduction === 0 ? 'green' : f.deduction >= 10 ? 'red' : 'orange'}
              />
            </span>
          </div>
        ))}
      </div>

      <Alert title="Score Scope" severity="info" style={{ marginTop: 12 }}>
        {health.disclaimer}
      </Alert>
    </div>
  );
};

const getScoreStyles = (theme: GrafanaTheme2, score: number) => {
  const color =
    score >= 80
      ? theme.colors.success.main
      : score >= 55
        ? theme.colors.warning.main
        : theme.colors.error.main;

  return {
    track: css`
      height: 10px;
      background: ${theme.colors.background.primary};
      border-radius: ${theme.shape.radius.pill};
      overflow: hidden;
      margin-bottom: ${theme.spacing(1.5)};
      border: 1px solid ${theme.colors.border.weak};
    `,
    fill: css`
      height: 100%;
      background: ${color};
      transition: width 0.25s ease;
    `,
    factorList: css`
      display: flex;
      flex-direction: column;
      gap: ${theme.spacing(1)};
    `,
    factorRow: css`
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: ${theme.spacing(1)};
      padding-bottom: ${theme.spacing(0.75)};
      border-bottom: 1px solid ${theme.colors.border.weak};
    `,
  };
};
