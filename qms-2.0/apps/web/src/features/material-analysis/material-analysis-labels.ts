import type { components } from '@qms/contracts';

export const materialAnalysisStatuses = {
  PENDING: '待解析', IN_ANALYSIS: '解析中', COMPLETED: '已完成', REJECTED: '已拒绝', WITHDRAWN: '已撤回', TERMINATED: '已终止',
} satisfies Record<components['schemas']['MaterialAnalysisItemDto']['status'], string>;

const eventLabels: Record<string, string> = {
  CREATE: '创建解析单', ASSIGN: '配置责任 SQE', SOURCE_SYNC: '原单同步更新', START: '开始解析', SUPPLEMENT: '补充资料', UPDATE: '保存解析进度',
  CLAIM: '认领解析单', ACCEPT: '受理解析单', REJECT: '拒绝解析单', WITHDRAW: '撤回解析单', COMPLETE: '完成解析', TERMINATE: '终止解析', REOPEN: '重新打开解析单', DELETE: '删除解析单',
};

export function materialAnalysisEventLabel(action: string) {
  return Object.hasOwn(eventLabels, action) ? eventLabels[action] : '未知操作';
}

export function materialAnalysisStatusLabel(status: string) {
  return Object.hasOwn(materialAnalysisStatuses, status) ? materialAnalysisStatuses[status as keyof typeof materialAnalysisStatuses] : '未知进度';
}
