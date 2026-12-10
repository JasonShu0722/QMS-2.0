import { apiRequest } from '../api/client';
import type { WorkbenchGraphDto } from './workbench-graph';

export async function loadWorkbenchGraph(signal: AbortSignal) {
  const graph = await apiRequest<WorkbenchGraphDto>('/api/v1/workbench/graph', { signal });
  if (!graph || typeof graph.version !== 'string' || !Array.isArray(graph.nodes) || !Array.isArray(graph.relations)) {
    throw new Error('Invalid workbench graph response');
  }
  return graph;
}
