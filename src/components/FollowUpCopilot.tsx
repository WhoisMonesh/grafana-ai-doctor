import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, InlineField, InlineFieldRow, Input, Stack, useStyles2 } from '@grafana/ui';
import { streamDiagnosticFollowUp } from '../services/llm/llmService';
import { getDoctorSharedStyles } from '../styles/theme';
import { PreferredModelTier, RedactionPolicy, StructuredDiagnosticOutput } from '../types';

interface FollowUpCopilotProps {
  diagnosis: StructuredDiagnosticOutput;
  llmAvailable: boolean;
  redactionPolicy: RedactionPolicy;
  modelTier?: PreferredModelTier;
  timeoutMs?: number;
}

const QUICK_PROMPTS = [
  'Safe diagnostic commands to verify root cause',
  'Draft a Slack / Teams incident status update',
  'What is the cascading customer/operational impact?',
  'Suggest a Grafana alert rule threshold to catch this earlier',
];

export const FollowUpCopilot: React.FC<FollowUpCopilotProps> = ({
  diagnosis,
  llmAvailable,
  redactionPolicy,
  modelTier = 'base',
  timeoutMs = 60000,
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redactedCount, setRedactedCount] = useState(0);
  const [copied, setCopied] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cancelRef.current?.();
    };
  }, []);

  const ask = (promptText: string) => {
    const q = promptText.trim();
    if (!q || !llmAvailable) {
      return;
    }
    cancelRef.current?.();
    setQuestion(q);
    setAnswer('');
    setError(null);
    setStreaming(true);

    const handle = streamDiagnosticFollowUp(q, diagnosis, redactionPolicy, modelTier, timeoutMs, {
      onChunk: (acc) => setAnswer(acc),
      onComplete: (finalText, rc) => {
        setAnswer(finalText);
        setRedactedCount(rc);
        setStreaming(false);
      },
      onError: (err) => {
        setError(err.message);
        setStreaming(false);
      },
    });
    setRedactedCount(handle.redactionCount);
    cancelRef.current = handle.cancel;
  };

  return (
    <div className={s.card} data-testid="followup-copilot">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Ask AI Doctor Follow-Up</h4>
          <span className={s.muted}>
            Ask targeted follow-up questions grounded strictly in these findings (all sensitive telemetry redacted)
          </span>
        </div>
        {answer && (
          <Button
            size="sm"
            variant="secondary"
            icon="copy"
            onClick={() => {
              void navigator.clipboard.writeText(answer);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? 'Copied' : 'Copy Answer'}
          </Button>
        )}
      </div>

      {!llmAvailable ? (
        <Alert title="Follow-Up Chat Unavailable" severity="info">
          Enable and configure Grafana LLM App (`grafana-llm-app`) to ask interactive follow-up questions about these results.
        </Alert>
      ) : (
        <>
          <div style={{ marginBottom: 10 }}>
            <Stack direction="row" gap={1} wrap="wrap">
              {QUICK_PROMPTS.map((qp) => (
                <Button key={qp} size="sm" variant="secondary" disabled={streaming} onClick={() => ask(qp)}>
                  {qp}
                </Button>
              ))}
            </Stack>
          </div>

          <InlineFieldRow>
            <InlineField label="Question" grow>
              <Input
                width={56}
                value={question}
                onChange={(e) => setQuestion(e.currentTarget.value)}
                placeholder="Ask e.g. 'Which directories fill Z: on Windows/Linux and how do I inspect safely?'"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && question.trim() && !streaming) {
                    ask(question);
                  }
                }}
              />
            </InlineField>
            <Button icon="comments-alt" disabled={!question.trim() || streaming} onClick={() => ask(question)}>
              {streaming ? 'Answering...' : 'Ask'}
            </Button>
            {streaming && (
              <Button
                variant="destructive"
                icon="times"
                onClick={() => {
                  cancelRef.current?.();
                  setStreaming(false);
                }}
              >
                Stop
              </Button>
            )}
          </InlineFieldRow>

          {error && (
            <Alert title="Follow-Up Error" severity="warning" style={{ marginTop: 8 }}>
              {error}
            </Alert>
          )}

          {answer && (
            <div style={{ marginTop: 10 }}>
              {redactedCount > 0 && (
                <div className={s.muted} style={{ marginBottom: 4, fontSize: 11 }}>
                  Redacted {redactedCount} sensitive token/email/IP pattern(s) before transmission.
                </div>
              )}
              <pre className={s.codeBox}>{answer}</pre>
            </div>
          )}
        </>
      )}
    </div>
  );
};
