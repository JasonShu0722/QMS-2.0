import { Button, Descriptions, Input, Pagination, Space, Switch, Tag } from 'antd';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider, LanguageSwitcher, useLanguage } from '../src/i18n/Language';
import { ConsoleTheme, useConsoleAppearance } from '../src/console/ConsoleTheme';
import { AppearanceButton } from '../src/theme/AppearanceButton';
import { ThemeProvider } from '../src/theme/ThemeProvider';
import { LedgerImportAction, LedgerRefreshAction, LedgerScopeProvider, LedgerTable, useLedgerPageSize } from '../src/ui/ledger';
import { FeedbackButton } from '../src/features/feedback/FeedbackButton';
import { Filter } from 'lucide-react';
import '../src/layouts/shell.css';
import '../src/features/process-quality/process-quality.css';
import '../src/features/customer-quality/customer-quality.css';
import '../src/features/customer-quality/customer-ledger-detail.css';
import { useWorkTabsStore } from '../src/work-tabs/workTabsStore';
import '../src/styles/global.css';
import { ListToolbar } from '../src/ui/list/ListToolbar';

const rows = Array.from({ length: 12 }, (_, index) => ({
  id: String(index + 1), number: `SAMPLE-${String(index + 1).padStart(3, '0')}`,
  title: `模拟问题 ${index + 1}：核对列宽、排列及本地配置`, status: '处理中',
}));
useWorkTabsStore.getState().bindSession('INTERNAL:fixture-home:fixture-user');

function FixtureTable() {
  const [pageSize, setPageSize] = useLedgerPageSize('browser-verification');
  const [draft, setDraft] = useState('未保存的模拟草稿');
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(20);
  return <Space orientation="vertical" style={{ width: '100%' }}>
    <Input aria-label="模拟草稿" value={draft} onChange={event => setDraft(event.target.value)} />
    <LedgerTable ledgerId="browser-verification" rowKey="id" requiredColumnKeys={['number']} dataSource={rows}
      pagination={{ pageSize, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], onChange: (_page, size) => setPageSize(size) }}
      columns={[
        { title: '编号', key: 'number', dataIndex: 'number', width: 180, minWidth: 120 },
        { title: '问题说明', key: 'title', dataIndex: 'title', width: 320, minWidth: 160 },
        { title: '状态', key: 'status', dataIndex: 'status', width: 140, minWidth: 100 },
      ]} />
    <section aria-label="独立列表分页模拟">
      <strong>独立列表分页 · 120条模拟数据</strong>
      <Pagination total={120} current={listPage} pageSize={listPageSize} showSizeChanger pageSizeOptions={[10, 20, 50, 100]}
        onChange={(page, size) => { setListPage(size === listPageSize ? page : 1); setListPageSize(size); }} />
    </section>
  </Space>;
}
function BoundaryFixture() {
  const [mode, setMode] = useState('none');
  const [draft, setDraft] = useState('保留草稿');
  const data = mode === 'empty' ? [] : rows.slice(0, 2).map((row, index) => ({ ...row, detail: mode === 'mixed' && index === 0 }));
  return <Space orientation="vertical" style={{ width: '100%' }}>
    <Input aria-label="边界模拟草稿" value={draft} onChange={event => setDraft(event.target.value)} />
    <Space><Button onClick={() => setMode('none')}>无可展开记录</Button><Button onClick={() => setMode('mixed')}>混合明细记录</Button><Button onClick={() => setMode('empty')}>空数据记录</Button></Space>
    <LedgerTable ledgerId="browser-boundaries-fix4" rowKey="id" requiredColumnKeys={['number']} dataSource={data} pagination={false}
      scroll={{ x: 1200 }} rowSelection={{}}
      expandable={{ rowExpandable: row => row.detail, expandedRowRender: row => <span>明细内容 {row.number}</span> }}
      columns={[
        { title: '编号', key: 'number', dataIndex: 'number', width: 180, fixed: 'left', sorter: (left, right) => left.number.localeCompare(right.number) },
        { title: '问题说明', key: 'title', dataIndex: 'title', width: 460, ellipsis: true },
        { title: '状态', key: 'status', dataIndex: 'status', width: 220, filters: [{ text: '处理中', value: '处理中' }], onFilter: (value, row) => row.status === value },
        { title: '操作', key: 'actions', width: 150, fixed: 'right', render: () => <Button>查看</Button> },
      ]} />
  </Space>;
}
function ToolbarFixture() {
  const [mode, setMode] = useState('many');
  const [loading, setLoading] = useState(false);
  const data = mode === 'empty' ? [] : mode === 'single' ? rows.slice(0, 2) : rows;
  return <section aria-label="共享工具栏组件验证">
    <Space wrap style={{ marginBottom: 8 }}>
      <Button onClick={() => setMode('many')}>多页数据</Button><Button onClick={() => setMode('single')}>单页数据</Button><Button onClick={() => setMode('empty')}>空数据</Button>
      <Button onClick={() => setLoading(value => !value)}>{loading ? '结束加载' : '开始加载'}</Button>
    </Space>
    <LedgerTable ledgerId="browser-toolbar-compact" rowKey="id" requiredColumnKeys={['number']} dataSource={data} loading={loading} scroll={{ x: 900 }}
      pagination={{ pageSize: 10, showSizeChanger: true, pageSizeOptions: [10, 20], hideOnSinglePage: mode !== 'empty', showTotal: total => `总数：${total}` }}
      columns={[
        { title: '编号', key: 'number', dataIndex: 'number', width: 180 },
        { title: '问题说明', key: 'title', dataIndex: 'title', width: 460 },
        { title: '状态', key: 'status', dataIndex: 'status', width: 220 },
      ]} />
  </section>;
}
const stickyRows = Array.from({ length: 100 }, (_, index) => ({
  id: index + 1, title: `模拟问题 ${index + 1}`, status: '处理中', notes: '模拟核对记录',
}));
function StickyFixture({ short = false, pinned = false }: { short?: boolean; pinned?: boolean }) {
  return <section aria-label="共享台账吸顶验证">
    <LedgerTable ledgerId="browser-sticky" rowKey="id" requiredColumnKeys={['number']} dataSource={stickyRows}
      actionBar={<label>查询说明 <input aria-label="查询说明" /></label>}
      pinnedHorizontalScroll={pinned} rowSelection={short ? { fixed: true } : undefined}
      onRow={short ? () => ({ style: { height: 60 } }) : undefined}
      scroll={{ x: 1660 }} pagination={{ pageSize: short ? 10 : 50, showSizeChanger: false, showQuickJumper: false }}
      columns={[
        { title: '编号', key: 'number', dataIndex: 'id', width: 120, fixed: 'left', sorter: (left, right) => left.id - right.id, render: id => <button type="button">查看 {id}</button> },
        { title: '问题说明', key: 'title', dataIndex: 'title', width: 500 },
        { title: '状态', key: 'status', dataIndex: 'status', width: 300 },
        { title: '备注', key: 'notes', dataIndex: 'notes', width: 740 },
      ]} />
  </section>;
}
function CardListFixture() {
  return <section aria-label="卡片清单吸顶验证">
    <ListToolbar><button type="button">刷新卡片</button><Pagination total={120} /></ListToolbar>
    <ul>{stickyRows.slice(0, 20).map(row => <li key={row.id} style={{ minHeight: 100 }}><button type="button">查看版本 {row.id}</button></li>)}</ul>
  </section>;
}
function PhoneLedgerFixture() {
  const [selected, setSelected] = useState(false);
  return <div className="qms-shell"><main className="qms-content"><div className="process-quality-page">
    <section className="process-quality-card process-quality-compact-ledger">
      {selected && <div className="qms-ledger__floating-actions" role="toolbar"><span>已选择 1 条来源</span><Button onClick={() => setSelected(false)}>取消选择</Button><Button>关联已有问题</Button><Button>批量维护</Button><Button danger>删除所选</Button></div>}
      <LedgerTable ledgerId="phone-test" compactHeaders compactLayout pinnedHorizontalScroll rowKey="id" dataSource={stickyRows.slice(0, 20)}
        actionBar={<div className="process-quality-toolbar-main">
          <div className="customer-ledger-views"><Button type="primary">全部</Button><Button>零公里</Button><Button>售后</Button></div>
          <Input.Search placeholder="客户、描述或原填写" />
          <Button type="primary">人工登记客诉</Button><LedgerImportAction onClick={() => {}} />
          <Button icon={<Filter size={14} />}>筛选条件 1</Button><Button className={selected ? 'qms-ledger-issue' : 'qms-ledger-issue--empty'}>发起客户8D</Button>
          <LedgerRefreshAction onClick={() => {}} loading={false} />
        </div>}
        pagination={{ total: 3041, pageSize: 20, showSizeChanger: true }}
        columns={[
          { key: 'select', title: '选择', width: 64, fixed: 'left', render: () => <button onClick={() => setSelected(true)}>勾选</button> },
          { key: 'title', title: '问题描述', width: 180, dataIndex: 'title' },
          { key: 'status', title: '状态', width: 150, dataIndex: 'status' },
          { key: 'notes', title: '备注', width: 320, dataIndex: 'notes' },
        ]} />
    </section>
  </div></main><FeedbackButton /></div>;
}
function DetailFixture() {
  const [showField, setShowField] = useState(true);
  return <main className="qms-content" style={{ padding: 12 }}>
    <Button onClick={() => setShowField(current => !current)}>切换可选字段</Button>
    <section className="customer-ledger-detail process-quality-detail-section process-quality-registration" aria-label="复合详情">
      <dl className="process-quality-registration-fields">
        <div><dt>客诉编码</dt><dd>ZX-RMA-20260005</dd></div>
        <div><dt>是否启动客诉解析</dt><dd><Switch aria-label="是否启动客诉解析" /></dd></div>
        {showField ? <div><dt>项目状态</dt><dd><Tag>量产</Tag></dd></div> : null}
        <div className="customer-ledger-detail-wide"><dt>调查说明</dt><dd>{'长字段需要自然换行，内容和行线无需裁剪。'.repeat(14)}</dd></div>
        <div className="customer-ledger-detail-wide"><dt>故障说明</dt><dd>已确认输入和样品</dd></div>
        <div><dt>跟进工程师</dt><dd><Space wrap><span>质量工程师</span><Button size="small">编辑</Button></Space></dd></div>
      </dl>
    </section>
    <section className="process-quality-detail-section" aria-label="边框描述">
      <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: 'status', label: '解析状态', children: <Tag>解析中</Tag> },
        { key: 'description', label: '情况说明', children: '待补充' },
        { key: 'notes', label: '进行事项', span: 'filled', children: '查看附件' },
      ]} />
    </section>
    <section className="process-quality-detail-section" aria-label="更新记录">
      <table className="process-quality-update-records">
        <thead><tr><th scope="col">操作</th><th scope="col">说明</th><th scope="col">人员</th></tr></thead>
        <tbody>{showField ? <tr><td>修改</td><td>{'长文本换行并应当保留内线。'.repeat(8)}</td><td><Tag>工程师</Tag></td></tr>
          : <tr><td colSpan={3}>暂无更新</td></tr>}</tbody>
      </table>
    </section>
  </main>;
}

function Fixture() {
  const [organization, setOrganization] = useState('fixture-target-a');
  const params = new URLSearchParams(window.location.search);
  const [consoleHost, setConsoleHost] = useState(params.has('console'));
  if (params.has('detail')) return <LanguageProvider><ThemeProvider><DetailFixture /></ThemeProvider></LanguageProvider>;
  if (params.has('phone')) return <LanguageProvider><ThemeProvider><PhoneLedgerFixture /></ThemeProvider></LanguageProvider>;
  const content = <main className={consoleHost ? 'qms-console-content' : 'qms-content'} style={{ padding: 8, color: 'var(--qms-text)', background: 'var(--qms-background)' }}>
    <Space wrap style={{ marginBottom: 8 }}><strong>正式组件验证 · 仅模拟数据</strong><span>{organization}</span>
      <Button onClick={() => setOrganization(current => current === 'fixture-target-a' ? 'fixture-target-b' : 'fixture-target-a')}>切换演示目标组织</Button>
      <Button onClick={() => setConsoleHost(current => !current)}>切换演示宿主（当前{consoleHost ? '控制台' : '业务'}）</Button>
      <LanguageSwitcher />
      {consoleHost ? <ConsoleAppearanceControls /> : <AppearanceButton />}
    </Space>
    <p>宿主切换会重建模拟页，不验证业务草稿保持。</p>
    <LedgerScopeProvider organizationId={organization} portal={consoleHost ? 'console' : 'business'}>{params.has('cards') ? <CardListFixture /> : params.has('sticky') ? <StickyFixture short={params.has('short')} pinned={params.has('pinned')} /> : params.has('toolbar') ? <ToolbarFixture /> : params.has('boundaries') ? <BoundaryFixture /> : <FixtureTable />}</LedgerScopeProvider>
  </main>;
  return <LanguageProvider><ThemeProvider>{consoleHost ? <ConsoleTheme>{content}</ConsoleTheme> : content}</ThemeProvider></LanguageProvider>;
}
function ConsoleAppearanceControls() {
  const { t } = useLanguage();
  const { mode, setMode } = useConsoleAppearance();
  return <Space wrap role="group" aria-label={t('显示模式')}>
    {([{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }] as const).map(option => <Button key={option.value} aria-pressed={mode === option.value} onClick={() => setMode(option.value)}>{t(option.label)}</Button>)}
  </Space>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
