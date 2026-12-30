import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { LanguageProvider } from '../src/i18n/Language';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { OrganizationWorkspace } from '../src/features/governance/OrganizationWorkspace';
import { EightDDocumentEditor } from '../src/features/process-eight-d/EightDDocumentEditor';
import { DetailUpdateHistory, DetailUpdateHistoryTable } from '../src/ui/DetailUpdateHistory';
import { AttachmentPanel } from '../src/features/attachments/AttachmentPanel';
import '../src/styles/global.css';
import '../src/features/supplier-incoming/supplier-incoming.css';
import '../src/features/process-quality/process-quality.css';

const entries = [{ id: 'save', occurredAt: '2026-12-29T03:20:10Z', actorName: '张工程师',
  content: '更改物料 · 位号从 R1 改为 R2\n' + '待核对'.repeat(100) + 'A'.repeat(100) }];
const organizations = Array.from({ length: 70 }, (_, i) => ({
  id: String(i), code: 'A' + i, name: '组织' + i, type: 'INTERNAL' as const, permissions: ['organization:read'],
}));

function Layout() {
  const [notice, setNotice] = useState(false);
  if (location.search === '?tree') return <>
    <header style={{ height: '125px' }}>组织与岗位</header>
    <OrganizationWorkspace organization={organizations[0]} organizations={organizations} onSelectOrganization={() => {}} />
  </>;
  return <main className="qms-content">
    <section className="process-quality-detail-section" aria-label="基本信息">
      <dl className="qms-detail-fields"><div><dt>项目</dt><dd>产品组件</dd></div></dl>
      {notice && <div role="alert">请核对新增附件</div>}
      <AttachmentPanel readOnly resource={{ resourceType: 'process-defect', resourceId: 'example' }} fileIds={[]} />
      <button onClick={() => setNotice(!notice)}>切换提示</button>
    </section>
    <section className="supplier-incoming-detail">
      <form className="ant-form" aria-label="来料检验">
        <section className="supplier-incoming-detail-section">
          <h4>检验照片</h4>
          <div role="alert">请刷新照片</div>
          <AttachmentPanel readOnly resource={{ resourceType: 'supplier-incoming', resourceId: 'example' }} fileIds={[]} />
        </section>
        <AttachmentPanel readOnly resource={{ resourceType: 'supplier-solderability', resourceId: 'example' }} fileIds={[]} />
        <button>保存可焊性记录</button>
      </form>
    </section>
    <DetailUpdateHistory entries={entries} />
    <section aria-label="流程日志"><DetailUpdateHistoryTable entries={entries} /></section>
    <EightDDocumentEditor problemId="example" document={{ description: '', okFileIds: [], ngFileIds: [], temporaryMeasures: [], containment: [], optionalAffectedContainment: [], analysisProcess: '', analysisFileIds: [], occurrenceCause: '', escapeCause: '', systemCause: '', correctiveActions: [], horizontalDeployment: [], standardization: [], closureSummary: '' }}
      disabled={location.search === '?readonly'} read={async () => { throw new Error('Unexpected request'); }} overview={null} chapterTarget={{ section: 'D4' }} onChange={() => {}} />
  </main>;
}

createRoot(document.getElementById('root')!).render(<MemoryRouter><LanguageProvider><ThemeProvider><Layout /></ThemeProvider></LanguageProvider></MemoryRouter>);
