import { LabelMappingConfig, NormalizedCorrelationDimensions } from '../../types';

export const DEFAULT_LABEL_MAPPINGS: LabelMappingConfig = {
  serviceKeys: ['service', 'service_name', 'service.name', 'resource.service.name', 'app_kubernetes_io_name', 'k8s_service', 'job'],
  appKeys: ['app', 'application', 'app_name', 'component'],
  envKeys: ['env', 'environment', 'deployment_environment', 'deployment_environment_name', 'deployment.environment', 'deployment.environment.name', 'stage'],
  clusterKeys: ['cluster', 'k8s_cluster', 'k8s.cluster.name', 'kubernetes_cluster', 'cluster_name'],
  namespaceKeys: ['namespace', 'service_namespace', 'service.namespace', 'k8s_namespace', 'k8s_namespace_name', 'k8s.namespace.name', 'kubernetes_namespace', 'exported_namespace'],
  podKeys: ['pod', 'pod_name', 'k8s_pod_name', 'k8s.pod.name', 'kubernetes_pod_name', 'exported_pod'],
  containerKeys: ['container', 'container_name', 'k8s_container_name', 'k8s.container.name', 'kubernetes_container_name'],
  nodeKeys: ['node', 'node_name', 'k8s_node_name', 'k8s.node.name', 'kubernetes_node'],
  hostKeys: ['host', 'hostname', 'host_name', 'host.name', 'host.hostname', 'nodename', 'computer', 'computername', 'agent.hostname', 'agent.name', 'resource.host.name', 'server', 'machine'],
  instanceKeys: ['instance', 'service.instance.id', 'exported_instance', 'exported_host', 'host.id', 'pod_ip'],
  regionKeys: ['region', 'cloud_region', 'cloud.region', 'aws_region'],
  zoneKeys: ['zone', 'availability_zone', 'cloud.availability_zone', 'az', 'cloud_availability_zone'],
  traceIdKeys: ['traceId', 'trace_id', 'traceID', 'tid'],
  spanIdKeys: ['spanId', 'span_id', 'spanID'],
  requestIdKeys: ['requestId', 'request_id', 'req_id', 'x_request_id'],
  correlationIdKeys: ['correlationId', 'correlation_id', 'x_correlation_id'],
  versionKeys: ['version', 'service_version', 'service.version', 'app_version', 'release', 'image_tag'],
};

function firstMatchingValue(
  rawLabels: Record<string, unknown>,
  candidateKeys: string[]
): string | undefined {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(rawLabels)) {
    if (v !== undefined && v !== null) {
      const strVal = String(v).trim();
      if (strVal && strVal !== 'unknown' && strVal !== 'undefined') {
        const lowerKey = k.toLowerCase();
        lowerMap.set(lowerKey, strVal);
        const stripped = lowerKey.replace(/^(?:attributes|resource)\./, '');
        if (stripped !== lowerKey && !lowerMap.has(stripped)) {
          lowerMap.set(stripped, strVal);
        }
      }
    }
  }
  for (const key of candidateKeys) {
    const val = lowerMap.get(key.toLowerCase());
    if (val) {
      return val;
    }
  }
  return undefined;
}

export function normalizeTelemetryLabels(
  rawLabels: Record<string, unknown> | undefined,
  mapping: LabelMappingConfig = DEFAULT_LABEL_MAPPINGS
): NormalizedCorrelationDimensions {
  const safeLabels = rawLabels ?? {};
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(safeLabels)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      attrs[k] = String(v).trim();
    }
  }

  const service = firstMatchingValue(safeLabels, mapping.serviceKeys);
  const app = firstMatchingValue(safeLabels, mapping.appKeys);
  const namespace = firstMatchingValue(safeLabels, mapping.namespaceKeys);
  const pod = firstMatchingValue(safeLabels, mapping.podKeys);
  const container = firstMatchingValue(safeLabels, mapping.containerKeys);
  const workload =
    firstMatchingValue(safeLabels, ['deployment', 'statefulset', 'daemonset', 'workload']) ||
    (pod ? pod.replace(/-[a-f0-9]{8,10}-[a-z0-9]{5}$/, '') : undefined);

  return {
    service: service || app,
    app,
    environment: firstMatchingValue(safeLabels, mapping.envKeys),
    cluster: firstMatchingValue(safeLabels, mapping.clusterKeys),
    namespace,
    workload,
    pod,
    container,
    node: firstMatchingValue(safeLabels, mapping.nodeKeys),
    hostname: firstMatchingValue(safeLabels, mapping.hostKeys),
    instance: firstMatchingValue(safeLabels, mapping.instanceKeys),
    region: firstMatchingValue(safeLabels, mapping.regionKeys),
    availabilityZone: firstMatchingValue(safeLabels, mapping.zoneKeys),
    traceId: firstMatchingValue(safeLabels, mapping.traceIdKeys),
    spanId: firstMatchingValue(safeLabels, mapping.spanIdKeys),
    requestId: firstMatchingValue(safeLabels, mapping.requestIdKeys),
    correlationId: firstMatchingValue(safeLabels, mapping.correlationIdKeys),
    deploymentVersion: firstMatchingValue(safeLabels, mapping.versionKeys),
    httpStatusCode: firstMatchingValue(safeLabels, ['http_status_code', 'status_code', 'status']),
    errorType: firstMatchingValue(safeLabels, ['error_type', 'exception', 'exception_type']),
    resourceAttributes: attrs,
  };
}
