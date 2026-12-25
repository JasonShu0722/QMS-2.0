import { Space, Tag } from 'antd';
import { isRegistrationFieldVisible } from './customer-ledger-editor';
import { ledgerFields, rawText } from './customer-ledger-import';
import { LedgerWarnings, ledgerBarcodes, ledgerProjectLabel, stageLabel, typeLabel, type LedgerDetail } from './customer-ledger-ui';

export function CustomerComplaintFacts({ record, analysis }: { record: LedgerDetail; analysis?: boolean }) {
  const complaintType = record.normalized.complaintType;
  const barcodes = ledgerBarcodes(record);
  const description = record.normalized.defectDescription;
  return <>
    <div className={analysis ? 'customer-ledger-detail-wide' : undefined}>
      <dt>{analysis ? '详细故障描述' : '问题描述'}</dt>
      <dd className="process-quality-description">{description || '待补正'} <LedgerWarnings warnings={record.warnings} raw={record.raw} label={description || '登记记录'} /></dd>
    </div>
    <div><dt>客诉类型</dt><dd><Tag>{typeLabel(complaintType)}</Tag></dd></div>
    <div><dt>项目号</dt><dd>{ledgerProjectLabel(record)}</dd></div>
    <div><dt>项目状态</dt><dd><Tag>{stageLabel(record.stage)}</Tag></dd></div>
    <div><dt>产品大类 / 细分</dt><dd>{record.mapping?.mapping?.productCategory ?? '—'} / {record.mapping?.mapping?.productSubcategory ?? '—'}</dd></div>
    {ledgerFields.filter(([key]) => !['complaintType', 'projectCode', 'defectDescription'].includes(key) && (key === 'barcode' || isRegistrationFieldVisible(key, complaintType))).map(([key, label]) => <div key={key}>
      <dt>{key === 'customerName' ? '客户名称' : label}</dt><dd>{key === 'barcode' ? (barcodes.length ? <Space size={[8, 4]} wrap>{barcodes.map(code => <span key={code}>{code}</span>)}</Space> : '—') : rawText(record.normalized[key]) || '—'}</dd>
    </div>)}
    {complaintType === 'AFTER_SALES' ? <>
      <div><dt>故障里程分档</dt><dd>{record.mileageBand ?? '未计算'}</dd></div>
      <div><dt>服务月数</dt><dd>{record.serviceMonths ?? '未计算'}</dd></div>
      <div><dt>MIS</dt><dd>{record.misTag === 'OTHER' ? '其他' : record.misTag ?? '未计算'}</dd></div>
    </> : null}
  </>;
}
