import { randomUUID } from 'node:crypto';
import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { normalizeComplaintFields } from '../../src/modules/customer-quality/customer-complaint-ledger.types.js';
import { emptyProcessEightDDocument } from '../../src/modules/process-quality/process-eight-d-document.js';
import type { ProcessProductionReportSnapshot } from '../../src/modules/process-quality/process-production.service.js';

const rows = 20;
const hour = 3_600_000;
const samples = [
  ['压力传感器', '气密测试', '保压十秒后压力降超限，复测发现密封圈局部压伤。', '客户装配后发现接口渗漏，拆解确认密封圈受损。'],
  ['车灯控制器', '回流焊', '外观复检发现端子虚焊，补焊后导通恢复。', '低温点亮时右侧车灯间歇熄灭，返件复测复现。'],
  ['座椅电机', '终检', '空载电流高于上限，检查发现轴承压入深度偏大。', '座椅前移时出现周期性异响，调换电机后消失。'],
  ['门锁执行器', '扭矩检测', '锁止扭矩偏低，拆检发现齿轮座定位销未完全入位。', '整车下线检查发现左后门偶发无法锁止。'],
  ['电池采样线束', '线束测试', '振动条件下针位偶发断路，端子二次锁未扣到底。', '车辆驶过减速带后记录到采样电压跳变。'],
  ['冷却液阀', '装配', '阀芯回位时间延长，阀体内孔有残余切屑。', '客户来料抽检发现阀门关闭时间超出验收限值。'],
  ['制动踏板开关', '行程测试', '切换点向下偏移，调整检测治具后异常仍存在。', '装车后制动灯点亮过早，复检开关行程偏小。'],
  ['仪表连接器', '插拔力检测', '插入力过大，来料端子镀层厚度达到上限。', '客户装配工位发现连接器卡滞，拆除后观察到擦痕。'],
  ['风机调速模块', '老化测试', '高负载运行后输出波动，散热垫一角偏移。', '连续运行后空调风量不稳定，车辆记录过温故障。'],
  ['转向角传感器', '零点校准', '校准后残差偏大，机械定位面存在毛刺。', '车辆四轮定位后仍有转向角偏置告警。'],
] as const;

export async function seedQualityGzip(prisma: PrismaService, organizationId: string, userId: string): Promise<{ name: string; path: string; rows: number }[]> {
  const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
  if (!url || process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port === '55440' || url.search || url.hash) {
    throw new Error('Quality gzip fixtures require disposable loopback PostgreSQL, never preview 55440.');
  }

  const tag = `GQ-${randomUUID().slice(0, 8).toUpperCase()}`;
  await prisma.$transaction(async tx => {
    const owner = await tx.user.findFirst({ where: { id: userId, organizationId, accountType: 'INTERNAL', status: 'ACTIVE' }, select: { id: true } });
    if (!owner) throw new Error('Quality gzip fixtures require an active internal user in the fixture organization.');
    const attribution = { organizationId, createdById: userId, updatedById: userId };
    const customers = await Promise.all(['华东整车装配厂', '华南汽车电子厂', '华北售后服务中心'].map((name, index) =>
      tx.customerQualityCustomer.create({ data: { ...attribution, code: `${tag}-C${index + 1}`, name } })));
    const sections = await Promise.all(['制程质量科', '客户质量科'].map((name, index) =>
      tx.department.create({ data: { organizationId, code: `${tag}-D${index + 1}`, name } })));
    const definition = await tx.workflowDefinition.create({ data: { organizationId, code: tag, name: '质量问题跟进' } });
    const version = await tx.workflowVersion.create({ data: { organizationId, workflowDefinitionId: definition.id, version: 1, status: 'PUBLISHED' } });
    const node = await tx.workflowNode.create({ data: { organizationId, workflowVersionId: version.id, nodeKey: 'owner', name: '责任科室处理', type: 'ACTION',
      config: { isStart: true, assignment: { permission: 'workflow:act' }, processEightD: { schemaVersion: 1, extensionPolicy: 'LEADER_THEN_PROFESSIONAL', reminderEveryHours: null } } } });

    async function seedFollowup(domain: 'process' | 'customer', sourceId: string, sequence: number, title: string, description: string, openedAt: Date) {
      const process = domain === 'process';
      const domainCode = process ? 'process-quality' : 'customer-quality';
      const sourceType = process ? 'process-defect' : 'customer-complaint';
      const reportNumber = `${tag}-${process ? 'PQ' : 'CQ'}-${sequence}`;
      const daysAfter = (days: number) => new Date(openedAt.getTime() + days * 24 * hour);
      const problem = await tx.problemIndex.create({ data: { ...attribution, reportNumber, domainCode, sourceType, sourceId, problemType: 'EIGHT_D',
        ownerId: userId, severity: ['LOW', 'MEDIUM', 'HIGH'][sequence % 3]!, status: 'IN_PROGRESS', dueAt: daysAfter(15), createdAt: openedAt } });
      const instance = await tx.workflowInstance.create({ data: { organizationId, problemIndexId: problem.id, workflowDefinitionId: definition.id,
        workflowVersionId: version.id, currentNodeId: node.id, instanceKey: reportNumber, status: 'RUNNING' } });
      await tx.problemIndex.update({ where: { id: problem.id }, data: { workflowInstanceId: instance.id } });
      const reportTable = process ? Prisma.sql`process_eight_d_reports` : Prisma.sql`customer_eight_d_reports`;
      const document = { ...emptyProcessEightDDocument(), title, description };
      await tx.$executeRaw`INSERT INTO ${reportTable}
        (organization_id, problem_id, responsible_section_department_id, professional_user_id, document, issue_title, analysis_due_at, submission_due_at, closure_due_at,
         analysis_completed_at, submitted_at, created_by, updated_by)
        VALUES (${organizationId}::uuid, ${problem.id}::uuid, ${sections[process ? 0 : 1]!.id}::uuid, ${userId}::uuid, ${JSON.stringify(document)}::jsonb,
         ${title}, ${daysAfter(3)}, ${daysAfter(8)}, ${daysAfter(15)}, ${sequence % 3 !== 0 ? daysAfter(2) : null}::timestamptz,
         ${sequence % 3 === 2 ? daysAfter(6) : null}::timestamptz, ${userId}::uuid, ${userId}::uuid)`;
    }

    for (let index = 0; index < rows; index += 1) {
      const sequence = index + 1;
      const [product, operation, defectDescription, complaintDescription] = samples[index % samples.length]!;
      const customer = customers[index % customers.length]!;
      const periodStart = new Date(Date.UTC(2026, 10, sequence, 0));
      const periodEnd = new Date(periodStart.getTime() + 16 * hour);
      const productCode = `${tag}-CP${index % samples.length + 1}`;
      const operationCode = `OP-${(index % samples.length + 1) * 10}`;
      const defectQuantity = 1 + (index * 7) % 11;
      const batches: ProcessProductionReportSnapshot['batches'] = [];
      for (let batchIndex = 0; batchIndex < 1 + index % 3; batchIndex += 1) {
        const start = new Date(periodStart.getTime() + batchIndex * 4 * hour);
        const end = new Date(start.getTime() + 4 * hour);
        const batchCode = `${tag}-B${sequence}-${batchIndex + 1}`;
        const workOrderCode = `${tag}-WO${sequence}-${batchIndex + 1}`;
        const lineCode = `L${1 + (index + batchIndex) % 4}`;
        const totalQuantity = 180 + index * 13 + batchIndex * 27;
        const batchDefects = batchIndex === 0 ? defectQuantity : batchIndex % 2;
        const goodQuantity = totalQuantity - batchDefects;
        const firstPassQuantity = goodQuantity - (index + batchIndex) % 6;
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO process_production_batches
          (id, organization_id, batch_code, work_order_code, operation_code, product_code, line_code, period_start, period_end,
           total_quantity, good_quantity, first_pass_quantity, created_by_id, updated_by_id, created_at, updated_at)
          VALUES (${id}::uuid, ${organizationId}::uuid, ${batchCode}, ${workOrderCode}, ${operationCode}, ${productCode}, ${lineCode}, ${start}, ${end},
           ${totalQuantity}, ${goodQuantity}, ${firstPassQuantity}, ${userId}::uuid, ${userId}::uuid, ${end}, ${end})`;
        batches.push({ id, organizationId, batchCode, workOrderCode, operationCode, productCode, lineCode, periodStart: start, periodEnd: end,
          totalQuantity, goodQuantity, firstPassQuantity, defectQuantity: batchDefects, sourceKind: 'MANUAL', version: 1, createdAt: end, updatedAt: end,
          yieldRate: goodQuantity / totalQuantity, firstPassRate: firstPassQuantity / totalQuantity });
        if (batchDefects > 0) {
          const occurredAt = new Date(start.getTime() + hour);
          const defect = await tx.processDefect.create({ data: { ...attribution, occurredAt, batchCode, workOrderCode, operationCode, operationName: operation,
            productCode, lineCode, factoryCode: index % 2 === 0 ? 'FACTORY_1' : 'FACTORY_2', description: defectDescription, defectQuantity: batchDefects } });
          if (batchIndex === 0) await seedFollowup('process', defect.id, sequence, `${product}：${operation}异常`, defectDescription, occurredAt);
        }
      }
      const totals = batches.reduce((sum, batch) => ({ totalQuantity: sum.totalQuantity + batch.totalQuantity, goodQuantity: sum.goodQuantity + batch.goodQuantity,
        firstPassQuantity: sum.firstPassQuantity + batch.firstPassQuantity, defectQuantity: sum.defectQuantity + batch.defectQuantity }),
      { totalQuantity: 0, goodQuantity: 0, firstPassQuantity: 0, defectQuantity: 0 });
      const snapshot = { ...totals, periodStart, periodEnd, productCode, batches, batchCount: batches.length,
        yieldRate: totals.goodQuantity / totals.totalQuantity, firstPassRate: totals.firstPassQuantity / totals.totalQuantity };
      const shipmentId = randomUUID();
      await tx.$executeRaw`INSERT INTO process_shipment_reports
        (id, organization_id, report_number, period_start, period_end, product_code, batch_count, total_quantity, good_quantity, first_pass_quantity,
         defect_quantity, snapshot, created_by_id, updated_by_id, created_at, updated_at)
        VALUES (${shipmentId}::uuid, ${organizationId}::uuid, ${`${tag}-SHIP-${sequence}`}, ${periodStart}, ${periodEnd}, ${productCode}, ${batches.length},
         ${totals.totalQuantity}, ${totals.goodQuantity}, ${totals.firstPassQuantity}, ${totals.defectQuantity}, ${JSON.stringify(snapshot)}::jsonb,
         ${userId}::uuid, ${userId}::uuid, ${periodEnd}, ${periodEnd})`;
      if (index % 4 !== 0) await tx.$executeRaw`INSERT INTO process_shipment_report_customers
        (id, organization_id, report_id, customer_id, customer_version, customer_code, customer_name, created_by_id)
        VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${shipmentId}::uuid, ${customer.id}::uuid, ${customer.version},
         ${customer.code}, ${customer.name}, ${userId}::uuid)`;

      const afterSales = index % 4 === 0;
      const complaintType = afterSales ? 'AFTER_SALES' : 'ZERO_KM';
      const occurredOn = periodStart.toISOString().slice(0, 10);
      const severity = ['LOW', 'MEDIUM', 'HIGH'][index % 3]!;
      const vin = afterSales ? `TESTVIN${String(sequence).padStart(10, '0')}` : null;
      const mileage = afterSales ? 600 + index * 235 : 0;
      const purchaseOn = afterSales ? '2026-06-15' : null;
      const { raw, normalized } = normalizeComplaintFields({ complaintType, customerName: customer.name, componentCode: productCode, productModel: product,
        defectDescription: complaintDescription, occurredOn, quantity: afterSales ? 1 : 2 + index % 6, barcodes: [`${tag}-SN${sequence}`],
        vin, mileage, purchaseOn, batch: batches[0]!.batchCode });
      const complaint = await tx.customerQualityComplaint.create({ data: { ...attribution, customerId: customer.id, complaintNumber: `${tag}-CC-${sequence}`,
        complaintType, productCode, productModel: product, defectDescription: complaintDescription, severity, ledgerStatus: 'FOLLOWING',
        ledgerRaw: raw as Prisma.InputJsonObject, ledgerNormalized: normalized, createdAt: periodEnd, vin, mileage, purchaseDate: purchaseOn ? new Date(purchaseOn) : null,
        returnRequired: afterSales, physicalAnalysisRequired: afterSales } });
      await seedFollowup('customer', complaint.id, sequence, `${product}：客户反馈`, complaintDescription, periodEnd);
    }
  }, { timeout: 30_000 });

  const page = `organizationId=${encodeURIComponent(organizationId)}&page=1&pageSize=${rows}`;
  const problems = '/api/v1/problem-index';
  return [
    { name: 'shipment-reports', path: `/api/v1/process-quality/shipment-reports?${page}`, rows },
    { name: 'customer-ledger', path: `/api/v1/customer-quality/ledger?${page}&search=${tag}`, rows },
    { name: 'process-followup', path: `${problems}/process-followup?${page}&search=${tag}`, rows },
    { name: 'customer-followup', path: `${problems}/customer-followup?${page}&search=${tag}`, rows },
    { name: 'problem-index', path: `${problems}?${page}&search=${tag}`, rows },
  ];
}
