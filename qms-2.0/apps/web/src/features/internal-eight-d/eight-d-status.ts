import { useEightDText } from '../process-eight-d/eight-d';

const processing = ['办理中', 'Processing', 'processing'] as const;
const inReview = ['审批中', 'In review', 'purple'] as const;
const statuses = {
  OPEN: ['待处理', 'Open', 'default'],
  IN_PROGRESS: processing,
  PENDING: inReview,
  RESOLVED: ['已解决', 'Resolved', 'success'],
  CLOSED: ['已关闭', 'Closed', 'success'],
  ARCHIVED: ['已归档', 'Archived', 'default'],
  PROCESSING: processing,
  IN_REVIEW: inReview,
} as const;

export function useEightDStatus() {
  const text = useEightDText();
  return (value: string) => {
    const status = Object.hasOwn(statuses, value) ? statuses[value as keyof typeof statuses] : undefined;
    return { label: status ? text(status[0], status[1]) : text('状态未识别', 'Unknown status'), color: status?.[2] };
  };
}
