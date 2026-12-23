import React from 'react';
import { css } from '@emotion/css';
import { Badge, BadgeColor } from '@grafana/ui';
import { ActionCategory, ConfidenceLevel, SeverityLevel } from '../types';

const badgeWrapperClass = css`
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  white-space: nowrap;
  word-break: normal;
  min-width: max-content;
  & * {
    white-space: nowrap !important;
    word-break: normal !important;
  }
`;

export const SeverityBadge: React.FC<{ severity: SeverityLevel }> = ({ severity }) => {
  const colorMap: Record<SeverityLevel, BadgeColor> = {
    critical: 'red',
    high: 'orange',
    medium: 'purple',
    low: 'blue',
    info: 'green',
  };
  return (
    <span className={badgeWrapperClass}>
      <Badge text={severity.toUpperCase()} color={colorMap[severity]} />
    </span>
  );
};

export const ConfidenceBadge: React.FC<{ confidence: ConfidenceLevel }> = ({ confidence }) => {
  const colorMap: Record<ConfidenceLevel, BadgeColor> = {
    confirmed: 'green',
    high: 'blue',
    medium: 'purple',
    low: 'orange',
    unknown: 'red',
  };
  return (
    <span className={badgeWrapperClass}>
      <Badge text={`confidence: ${confidence}`} color={colorMap[confidence]} />
    </span>
  );
};

export const ActionCategoryBadge: React.FC<{ category: ActionCategory }> = ({ category }) => {
  const labelMap: Record<ActionCategory, { text: string; color: BadgeColor }> = {
    informational: { text: 'Informational', color: 'blue' },
    recommended: { text: 'Recommended', color: 'green' },
    requires_admin_approval: { text: 'Requires Admin Approval', color: 'orange' },
    potentially_destructive: { text: 'Potentially Destructive (Advisory Only)', color: 'red' },
  };
  const cfg = labelMap[category];
  return <Badge text={cfg.text} color={cfg.color} />;
};
