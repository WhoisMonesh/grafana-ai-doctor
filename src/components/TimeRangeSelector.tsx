import React, { useState } from 'react';
import { Combobox, ComboboxOption, InlineField, Input } from '@grafana/ui';

export interface TimeRangeSelectorProps {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  label?: string;
}

export const STANDARD_TIME_PRESETS: Array<ComboboxOption<string>> = [
  { label: 'Last 5 minutes', value: 'now-5m' },
  { label: 'Last 15 minutes', value: 'now-15m' },
  { label: 'Last 30 minutes', value: 'now-30m' },
  { label: 'Last 1 hour', value: 'now-1h' },
  { label: 'Last 3 hours', value: 'now-3h' },
  { label: 'Last 6 hours', value: 'now-6h' },
  { label: 'Last 12 hours', value: 'now-12h' },
  { label: 'Last 24 hours', value: 'now-24h' },
  { label: 'Last 2 days', value: 'now-2d' },
  { label: 'Last 7 days', value: 'now-7d' },
  { label: 'Last 30 days', value: 'now-30d' },
  { label: 'Custom range...', value: '__custom__' },
];

export const TimeRangeSelector: React.FC<TimeRangeSelectorProps> = ({
  from,
  to,
  onChange,
  label = 'Time Range',
}) => {
  const isPreset = to === 'now' && STANDARD_TIME_PRESETS.some((p) => p.value !== '__custom__' && p.value === from);
  const [manualCustom, setManualCustom] = useState(false);
  const showCustom = manualCustom || !isPreset;
  const selectedValue = showCustom ? '__custom__' : from;

  return (
    <>
      <InlineField label={label}>
        <Combobox
          width={20}
          options={STANDARD_TIME_PRESETS}
          value={selectedValue}
          onChange={(opt) => {
            const val = opt?.value;
            if (!val) {
              return;
            }
            if (val === '__custom__') {
              setManualCustom(true);
            } else {
              setManualCustom(false);
              onChange(val, 'now');
            }
          }}
        />
      </InlineField>
      {showCustom && (
        <>
          <InlineField label="From">
            <Input
              width={20}
              value={from}
              onChange={(e) => onChange(e.currentTarget.value, to)}
              placeholder="now-1h or ISO timestamp"
            />
          </InlineField>
          <InlineField label="To">
            <Input
              width={18}
              value={to}
              onChange={(e) => onChange(from, e.currentTarget.value)}
              placeholder="now or ISO timestamp"
            />
          </InlineField>
        </>
      )}
    </>
  );
};
