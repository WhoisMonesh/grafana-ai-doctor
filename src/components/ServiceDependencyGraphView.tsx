import React, { useState } from 'react';
import { Badge, Stack, useStyles2 } from '@grafana/ui';
import { EvidenceRecord, ServiceDependencyGraph, ServiceDependencyNode } from '../types';
import { getDoctorSharedStyles } from '../styles/theme';

interface ServiceDependencyGraphViewProps {
  graph: ServiceDependencyGraph;
  evidenceRecords?: EvidenceRecord[];
}

export const ServiceDependencyGraphView: React.FC<ServiceDependencyGraphViewProps> = ({
  graph,
  evidenceRecords = [],
}) => {
  const s = useStyles2(getDoctorSharedStyles);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    graph.suspectedOriginService || graph.nodes[0]?.id || null
  );

  if (graph.nodes.length === 0) {
    return (
      <div className={s.card} data-testid="dependency-graph-empty">
        <h4 style={{ marginTop: 0 }}>Service Dependency & Failure Propagation</h4>
        <p className={s.muted}>
          No service topology observed in collected traces or service-labeled telemetry. Connect a Tempo/Jaeger data source or service-labeled Prometheus/Loki telemetry to populate real dependencies.
        </p>
      </div>
    );
  }

  const selectedNode: ServiceDependencyNode | undefined =
    graph.nodes.find((n) => n.id === selectedNodeId) ?? graph.nodes[0];
  const nodeEvidence = selectedNode
    ? evidenceRecords.filter((e) => selectedNode.evidenceIds.includes(e.id))
    : [];

  return (
    <div className={s.card} data-testid="dependency-graph-view">
      <div className={s.cardHeader}>
        <div>
          <h4 style={{ margin: 0 }}>Service Dependency & Failure Propagation Graph</h4>
          <span className={s.muted}>
            {graph.observedCount} directly observed element(s) · {graph.inferredCount} cross-signal inferred node(s)
          </span>
        </div>
        {graph.propagationPath.length > 0 && (
          <Badge text={`Propagation: ${graph.propagationPath.join(' → ')}`} color="orange" />
        )}
      </div>

      <div className={s.grid2}>
        <div>
          <h5 style={{ marginTop: 0 }}>Discovered Topology Nodes</h5>
          <Stack direction="column" gap={1}>
            {graph.nodes.map((node) => {
              const isSelected = selectedNode?.id === node.id;
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: isSelected ? 'rgba(50, 116, 217, 0.14)' : 'transparent',
                    border: node.suspectedOrigin
                      ? '1px solid #e02f44'
                      : isSelected
                        ? '1px solid #5794f2'
                        : '1px solid rgba(128, 128, 128, 0.35)',
                    color: 'inherit',
                  }}
                >
                  <Stack direction="row" gap={1} alignItems="center" justifyContent="space-between" wrap>
                    <div>
                      <strong>{node.label}</strong>{' '}
                      <Badge text={node.kind} color="purple" />{' '}
                      <Badge text={node.observed ? 'Observed' : 'Inferred'} color={node.observed ? 'blue' : 'orange'} />
                    </div>
                    <Stack direction="row" gap={1}>
                      {node.suspectedOrigin && <Badge text="Suspected Origin" color="red" />}
                      {node.affectedUpstream && <Badge text="Upstream Impacted" color="orange" />}
                      {node.errorCount > 0 && <Badge text={`${node.errorRatePercent}% err`} color="red" />}
                      {node.p95LatencyMs !== null && <Badge text={`p95: ${node.p95LatencyMs}ms`} color="blue" />}
                    </Stack>
                  </Stack>
                </button>
              );
            })}
          </Stack>

          {graph.edges.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <h5 style={{ marginTop: 0 }}>Observed Service Call Edges</h5>
              <ul className={s.listReset}>
                {graph.edges.map((edge) => (
                  <li key={edge.id}>
                    <code>
                      {edge.source} → {edge.target}
                    </code>{' '}
                    · {edge.callCount} calls ·{' '}
                    <strong style={{ color: edge.errorCount > 0 ? '#e02f44' : 'inherit' }}>
                      {edge.errorCount} err ({edge.errorRatePercent}%)
                    </strong>
                    {edge.p95LatencyMs !== null ? ` · p95=${edge.p95LatencyMs}ms` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className={s.codeBox} style={{ padding: 14 }}>
          {selectedNode ? (
            <>
              <div style={{ marginBottom: 8 }}>
                <strong>Node Inspector: {selectedNode.label}</strong>
              </div>
              <div className={s.muted} style={{ marginBottom: 8 }}>
                Kind: {selectedNode.kind} · Origin Candidate: {selectedNode.suspectedOrigin ? 'Yes' : 'No'} ·
                Coverage: {selectedNode.telemetryCoverage.join(', ') || 'None'}
              </div>
              <div style={{ marginBottom: 10 }}>
                Requests/Spans: {selectedNode.requestCount} · Errors: {selectedNode.errorCount} (
                {selectedNode.errorRatePercent}%) · P95 Latency:{' '}
                {selectedNode.p95LatencyMs !== null ? `${selectedNode.p95LatencyMs}ms` : 'N/A'}
              </div>
              <strong>Linked Evidence ({nodeEvidence.length}):</strong>
              {nodeEvidence.length === 0 ? (
                <div className={s.muted}>No direct evidence items linked to this node.</div>
              ) : (
                <ul className={s.listReset} style={{ marginTop: 6 }}>
                  {nodeEvidence.slice(0, 8).map((ev) => (
                    <li key={ev.id}>
                      <strong>[{ev.id}]</strong> ({ev.signalType}) {ev.sanitizedSummary.slice(0, 140)}
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
