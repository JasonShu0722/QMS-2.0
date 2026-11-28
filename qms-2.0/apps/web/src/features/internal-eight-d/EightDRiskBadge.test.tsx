import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LanguageProvider } from '../../i18n/Language';
import { EightDRiskBadge } from './EightDRiskBadge';

it.each([
  ['LOW', '低风险', 'ant-tag-success', 'var(--qms-success-soft)'],
  ['MEDIUM', '中风险', 'ant-tag-gold', ''],
])('uses the shared green or gold palette for %s', (severity, label, colorClass, background) => {
  render(<LanguageProvider><EightDRiskBadge severity={severity} /></LanguageProvider>);
  const badge = screen.getByText(label);
  expect(badge).toHaveClass(colorClass);
  expect(badge.style.backgroundColor).toBe(background);
  expect(badge).toHaveStyle({ verticalAlign: 'middle' });
});
