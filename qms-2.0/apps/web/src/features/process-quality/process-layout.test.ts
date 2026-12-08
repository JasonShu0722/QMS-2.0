import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('constrains the grid and wide table locally without hiding page overflow or changing permissions', () => {
  const css = readFileSync(`${process.cwd()}/src/features/process-quality/process-quality.css`, 'utf8');
  expect(css).toMatch(/\.process-quality-page\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(css).toMatch(/\.process-quality-card\s*\{[^}]*min-width:\s*0/);
  expect(css).toMatch(/\.process-quality-page \.ant-table-wrapper\s*\{[^}]*max-width:\s*100%/);
  expect(css).not.toMatch(/\.process-quality-page \.ant-table-wrapper\s*\{[^}]*overflow/);
  expect(css).toMatch(/\.process-quality-heading\s*\{[^}]*flex-wrap:\s*wrap/);
  expect(css).not.toMatch(/body\s*\{[^}]*overflow/);
});

it('centers every filter title independently of its full-size filter target', () => {
  const css = readFileSync(`${process.cwd()}/src/features/process-quality/process-quality.css`, 'utf8');
  const ledgerCss = readFileSync(`${process.cwd()}/src/ui/ledger/ledger.css`, 'utf8');
  expect(css).toMatch(/\.process-quality-ledger th\[data-compact-ledger-column\] > \.qms-ledger__heading\s*\{[^}]*text-align:\s*center/);
  expect(ledgerCss).toMatch(/\.process-quality-filter-title\s*\{[^}]*grid-template-columns:\s*var\(--filter-width\) max-content var\(--filter-width\)/);
  expect(ledgerCss).toMatch(/\.process-quality-filter-title > button\s*\{[^}]*width:\s*var\(--filter-width\);[^}]*height:\s*var\(--filter-height\)/);
});
