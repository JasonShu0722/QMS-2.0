import type { components } from '@qms/contracts';
import { Empty, Spin } from 'antd';
import { useEightDText } from '../process-eight-d/eight-d';

export function EightDIssueEmpty({ loading, error, search, domain, reason }: {
  loading: boolean;
  error: unknown;
  search: string;
  domain?: 'process-quality' | 'customer-quality' | 'new-product-quality';
  reason?: components['schemas']['ProcessEightDAssignmentOptionsDto']['emptyReason'];
}) {
  const text = useEightDText();
  if (loading) return <Spin size="small" />;
  if (error) return <span role="alert">{text('候选加载失败，请重试。', 'Could not load options. Try again.')}</span>;

  function description() {
    if (!domain) return search.trim() ? text('未找到匹配的科室，请更换关键词。', 'No matching section. Try another search.') : text('无有效责任科室', 'No active responsible section');
    if (search.trim()) return text('未找到匹配的负责人，请更换关键词。', 'No matching owner. Try another search.');
    if (reason === 'NO_ACTIVE_ASSIGNMENT') return text('该科室暂无有效任职人员，请核对科室和任职状态。', 'No active appointments. Check the section and appointment status.');
    const business = domain === 'process-quality' ? text('制程', 'Process') : domain === 'customer-quality' ? text('客诉', 'Customer') : text('新品', 'New product');
    if (reason === 'MISSING_BUSINESS_PERMISSIONS') return text(`该科室暂无同时具备${business} 8D 查看和办理权限的人员。`, `No one in this section has both view and work permissions for ${business} 8D.`);
    return text(`暂无可选负责人，请核对科室任职及${business} 8D 查看和办理权限。`, `No eligible owner. Check section appointments and ${business} 8D view and work permissions.`);
  }

  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={description()} />;
}
