import {
  DataQualityState,
  EvidenceRecord,
  NormalizedCorrelationDimensions,
  RedactionPolicy,
  TelemetrySignalType,
} from '../../types';
import { redactTelemetryText, settingsToRedactionPolicy } from '../../utils/security';

const PREFIX_MAP: Record<TelemetrySignalType, string> = {
  metric: 'MET',
  log: 'LOG',
  trace: 'TRC',
  anomaly: 'ANM',
  alert: 'ALT',
  correlation: 'COR',
};

export interface AddEvidenceInput {
  signalType: TelemetrySignalType;
  datasourceUid: string;
  datasourceName?: string;
  service: string;
  resourceIdentity: string;
  timestamp: string;
  timeRange: { from: string; to: string };
  queryRef: string;
  observedValue: string;
  baselineValue?: string;
  rawSummary: string;
  correlationIds?: string[];
  dimensions?: Partial<NormalizedCorrelationDimensions>;
  dataQuality: DataQualityState;
}

export class EvidenceRegistry {
  private readonly records: EvidenceRecord[] = [];
  private readonly counters: Record<TelemetrySignalType, number> = {
    metric: 0,
    log: 0,
    trace: 0,
    anomaly: 0,
    alert: 0,
    correlation: 0,
  };

  add(input: AddEvidenceInput, policy: RedactionPolicy = settingsToRedactionPolicy()): EvidenceRecord {
    this.counters[input.signalType] += 1;
    const prefix = PREFIX_MAP[input.signalType];
    const id = `${prefix}-${String(this.counters[input.signalType]).padStart(3, '0')}`;
    const sanitizedSummary = redactTelemetryText(input.rawSummary || '', policy).text;
    const sanitizedObserved = redactTelemetryText(input.observedValue || '', policy).text;
    const sanitizedBaseline = input.baselineValue ? redactTelemetryText(input.baselineValue, policy).text : undefined;

    const record: EvidenceRecord = {
      id,
      signalType: input.signalType,
      datasourceUid: input.datasourceUid || 'unknown',
      datasourceName: input.datasourceName,
      service: input.service || 'unknown-service',
      resourceIdentity: input.resourceIdentity || input.service || 'unknown-resource',
      timestamp: input.timestamp || new Date().toISOString(),
      timeRange: input.timeRange,
      queryRef: input.queryRef || '',
      observedValue: sanitizedObserved,
      baselineValue: sanitizedBaseline,
      sanitizedSummary,
      correlationIds: Array.from(new Set((input.correlationIds ?? []).filter(Boolean))).slice(0, 12),
      dimensions: input.dimensions,
      dataQuality: input.dataQuality,
      retrievedAt: new Date().toISOString(),
    };

    this.records.push(record);
    return record;
  }

  getAll(): EvidenceRecord[] {
    return [...this.records];
  }

  getById(id: string): EvidenceRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  hasId(id: string): boolean {
    return this.records.some((r) => r.id === id);
  }

  validIdsSet(): Set<string> {
    return new Set(this.records.map((r) => r.id));
  }

  filterValidIds(ids: string[]): { valid: string[]; invalid: string[] } {
    const validSet = this.validIdsSet();
    const valid: string[] = [];
    const invalid: string[] = [];
    for (const id of ids) {
      const clean = String(id || '').trim().toUpperCase();
      if (!clean) {
        continue;
      }
      if (validSet.has(clean)) {
        if (!valid.includes(clean)) {
          valid.push(clean);
        }
      } else if (!invalid.includes(id)) {
        invalid.push(id);
      }
    }
    return { valid, invalid };
  }

  summarizeCounts(): Record<TelemetrySignalType, number> {
    return { ...this.counters };
  }
}
