import React from 'react';
import { Badge, BadgeColor } from '@grafana/ui';
import { ActionCategory, ConfidenceLevel, SeverityLevel } from '../types';

export const SeverityBadge: React.FC<{ severity: SeverityLevel }> = ({ severity }) => {
  const colorMap: Record<SeverityLevel, BadgeColor> = {
    critical: 'red',
    high: 'orange',
    medium: 'purple',
    low: 'blue',
    info: 'green',
  };
  return <Badge text={severity.toUpperCase()} color={colorMap[severity]} />;
};

export const ConfidenceBadge: React.FC<{ confidence: ConfidenceLevel }> = ({ confidence }) => {
  const colorMap: Record<ConfidenceLevel, BadgeColor> = {
    confirmed: 'green',
    high: 'blue',
    medium: 'purple',
    low: 'orange',
    unknown: 'red',
  };
  return <Badge text={`confidence: ${confidence}`} color={colorMap[confidence]} />;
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
