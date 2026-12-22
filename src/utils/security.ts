import { DEFAULT_APP_SETTINGS } from '../constants';
import { AppPluginSettings, RedactionPolicy } from '../types';

export interface RedactionResult {
  text: string;
  redactionCount: number;
}

const TOKEN_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  {
    regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]',
  },
  {
    regex: /\bsk-[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_GH_TOKEN]',
  },
  {
    regex: /\bglsa_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED_GRAFANA_TOKEN]',
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9._\-/+]{8,}/gi,
    replacement: '[REDACTED_BEARER_TOKEN]',
  },
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    regex: /(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^:\s/]+:[^@\s]+@/gi,
    replacement: '[REDACTED_DB_URI]@',
  },
  {
    regex: /(?:token|api[_-]?key|secret|password|passwd|pwd|authorization|cookie)\s*[:=]\s*['"]?[A-Za-z0-9._\-/+]{6,}['"]?/gi,
    replacement: '[REDACTED_CREDENTIAL]',
  },
];

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

export function settingsToRedactionPolicy(settings?: Partial<AppPluginSettings>): RedactionPolicy {
  return {
    enabled: settings?.redactionEnabled ?? DEFAULT_APP_SETTINGS.redactionEnabled,
    redactEmails: settings?.redactEmails ?? DEFAULT_APP_SETTINGS.redactEmails,
    redactIps: settings?.redactIps ?? DEFAULT_APP_SETTINGS.redactIps,
    redactTokensAndSecrets: true,
    customPatterns: settings?.customRedactPatterns ?? DEFAULT_APP_SETTINGS.customRedactPatterns,
  };
}

export function redactTelemetryText(input: string, policy: RedactionPolicy): RedactionResult {
  if (!policy.enabled || !input) {
    return { text: input, redactionCount: 0 };
  }

  let output = input;
  let redactionCount = 0;

  const applyPattern = (regex: RegExp, replacement: string) => {
    const safeRegex = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
    const matches = output.match(safeRegex);
    if (matches && matches.length > 0) {
      redactionCount += matches.length;
      output = output.replace(safeRegex, replacement);
    }
  };

  if (policy.redactTokensAndSecrets) {
    for (const p of TOKEN_PATTERNS) {
      applyPattern(p.regex, p.replacement);
    }
  }

  if (policy.redactEmails) {
    applyPattern(EMAIL_PATTERN, '[REDACTED_EMAIL]');
  }

  if (policy.redactIps) {
    applyPattern(IPV4_PATTERN, '[REDACTED_IP]');
  }

  for (const rawPattern of policy.customPatterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    try {
      applyPattern(new RegExp(trimmed, 'gi'), '[REDACTED_CUSTOM]');
    } catch {
      // Ignore invalid user-supplied regex patterns safely.
    }
  }

  return { text: output, redactionCount };
}

export function redactUnknownPayload<T>(payload: T, policy: RedactionPolicy): { data: T; redactionCount: number } {
  if (!policy.enabled) {
    return { data: payload, redactionCount: 0 };
  }
  let totalCount = 0;

  const walk = (val: unknown): unknown => {
    if (typeof val === 'string') {
      const res = redactTelemetryText(val, policy);
      totalCount += res.redactionCount;
      return res.text;
    }
    if (Array.isArray(val)) {
      return val.map(walk);
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        if (/^(password|secret|token|apiKey|authorization|cookie)$/i.test(k) && typeof v === 'string' && v.length > 0) {
          totalCount += 1;
          out[k] = '[REDACTED_FIELD]';
        } else {
          out[k] = walk(v);
        }
      }
      return out;
    }
    return val;
  };

  return { data: walk(payload) as T, redactionCount: totalCount };
}

/**
 * Neutralizes closing XML-like delimiter tags and frames untrusted telemetry
 * so dashboard descriptions, titles, and log lines cannot break out into system instructions.
 */
export function wrapUntrustedTelemetry(sourceLabel: string, rawContent: string): string {
  const safeSource = sourceLabel.replace(/[^a-zA-Z0-9_.:-]/g, '_');
  const neutralized = rawContent
    .replace(/<\/?untrusted_telemetry_data[^>]*>/gi, '[delimiter_removed]')
    .replace(/<\/?system>/gi, '[tag_removed]')
    .replace(/ignore\s+(all\s+)?previous\s+instructions/gi, '[prompt_injection_pattern_neutralized]');

  return `<untrusted_telemetry_data source="${safeSource}">\n${neutralized}\n</untrusted_telemetry_data>`;
}

export function sanitizeDisplayText(input: string): string {
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/\bon\w+\s*=\s*(['"]).*?\1/gi, '');
}
