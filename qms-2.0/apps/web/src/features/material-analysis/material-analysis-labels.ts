import type { components } from '@qms/contracts';

export const materialAnalysisStatuses = {
  PENDING: '待受理', IN_ANALYSIS: '解析中', COMPLETED: '已完成', REJECTED: '已拒绝', WITHDRAWN: '已撤回', TERMINATED: '已终止',
} satisfies Record<components['schemas']['MaterialAnalysisItemDto']['status'], string>;
