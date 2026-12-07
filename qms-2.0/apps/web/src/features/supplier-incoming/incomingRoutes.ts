export const incomingApi = '/api/v1/supplier-incoming';
export const incomingPath = '/app/supplier-incoming';

export function incomingUrl(path: string, organizationId?: string, filters?: URLSearchParams) {
  const params = new URLSearchParams(filters);
  if (organizationId) params.set('organizationId', organizationId);
  return params.size ? `${path}?${params}` : path;
}

export function defectSourceUrl(type: 'IQC' | 'KEY_MATERIAL_CHECK', id: string, version: number, organizationId?: string) {
  return incomingUrl(`${incomingPath}/defects`, organizationId, new URLSearchParams({ sourceType: type, sourceId: id, sourceVersion: String(version) }));
}
