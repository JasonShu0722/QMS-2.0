import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EightDFlowHistory } from './EightDFlowHistory';
import { LanguageProvider } from '../../i18n/Language';

vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: ({ fileIds, readOnly }: { fileIds: string[]; readOnly: boolean }) => readOnly && <div>可预览 {fileIds.join(',')}</div> }));

it('shows the full save directly, with one preview for the added file and only the removed name', async () => {
  const read = vi.fn().mockResolvedValue([{ occurredAt: '2026-12-29T03:00:00Z', person: '陈工', content: '保存 8D 报告',
    details: ['问题描述：划伤 → 裂纹'], attachments: [{ added: true, name: '新图.png', fileId: 'available', resourceType: 'supplier-quality' },
      { added: false, name: '旧图.png' }] }]);
  render(<LanguageProvider><EightDFlowHistory resourceId="report" endpoint="/flow-records" read={read} /></LanguageProvider>);
  expect(await screen.findByText('问题描述：划伤 → 裂纹')).toBeVisible();
  expect(screen.getByText('新增附件 1 个')).toBeVisible();
  expect(screen.getByText('可预览 available')).toBeVisible();
  expect(screen.getByText('移除附件 1 个')).toBeVisible();
  expect(screen.getByText('旧图.png')).toBeVisible();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
