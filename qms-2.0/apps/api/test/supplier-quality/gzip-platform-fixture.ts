import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { SESSION_COOKIE, type SessionService } from '../../src/modules/identity/session.service.js';

const suppliers = [
  ['锐联精密连接器', '苏宁', 'ruilian'], ['海桥橡塑', '邱岚', 'haiqiao'],
  ['北辰线束制造', '林悦', 'beichen'], ['嘉禾表面处理', '袁春', 'jiahe'],
  ['远川铝业', '曹锐', 'yuanchuan'], ['青松工业包装', '何乐', 'qingsong'],
  ['德映电子', '方洁', 'deying'], ['晨源紧固件', '吴勇', 'chenyuan'],
  ['华帆电缆材料', '蒋海', 'huafan'], ['锦程模具', '罗宁', 'jincheng'],
  ['银石陶瓷', '沈月', 'yinshi'], ['云峰工装科技', '郑彤', 'yunfeng'],
  ['鸿越磁性材料', '杜峰', 'hongyue'], ['启辰自动化', '周依', 'qichen'],
  ['和信化工材料', '黎莹', 'hexin'], ['东瑞密封科技', '贺涛', 'dongrui'],
  ['凌江热处理', '秦兰', 'lingjiang'], ['合盛冲压', '孟岩', 'hesheng'],
  ['科岳传感技术', '田澄', 'keyue'], ['汇通工业标签', '陆婉', 'huitong'],
] as const;

const defects = [
  ['插针镀层露铜', 'PN-204A', '盐雾试验后插针前端出现铜色斑点，集中在同批次边缘挂位。', 13],
  ['端子压接偏心', 'TERM-316', '截面分析发现导体偏向左翼，拉脱力低于作业指导书下限。', 7],
  ['护套装配干涉', 'HSG-42G', '与检具配合时尾部抵住限位面，卡扣无法完全闭合。', 29],
  ['连接器气密不良', 'CONN-8P', '保压五秒后压降超限，复测漏点位于锁止窗附近。', 3],
  ['接触电阻波动', 'PIN-53S', '四线法测试中读数随插拔变化，首轮与复测结果差异明显。', 11],
  ['插座极性防错缺失', 'SKT-12B', '两箱样品混入未切防错槽版本，工位反插时不能拦截。', 5],
  ['绝缘壳体翘曲', 'HSG-77K', '热循环结束后底面间隙超过装配要求，室温放置仍未恢复。', 24],
  ['锁片卡合松脱', 'LOCK-205', '运输振动复核后锁片退出定位孔，原密封袋未破损。', 36],
  ['针距超上限', 'HDR-25F', '影像测量显示第三与第四针的中心距超差，其他针距正常。', 4],
  ['电镀面出现水印', 'SHELL-9H', '清洗干燥后可见环状水印，外观抽检未达到客户限度样板。', 18],
  ['尾部密封圈切边', 'SEAL-410', '拆检可见密封圈单侧翻边，装配压力记录在控制值上沿。', 10],
  ['屏蔽片导通异常', 'SHLD-17', '总成屏蔽片到外壳的电阻偏高，压紧接点后读数恢复。', 6],
  ['端子盘料方向反转', 'TERM-650', '开卷首段的端子朝向与末段不一致，引起送料停机。', 42],
  ['塑件边缘披锋', 'BASE-80M', '模穴二出口边缘存在毛刺，刮碰相邻线材护套。', 15],
  ['电缆端连接松动', 'LEAD-19X', '温升试验后紧固扭矩下降，复查螺纹无明显变形。', 8],
  ['插拔寿命提前失效', 'JACK-61', '循环试验至第八百次出现接触不稳，标准要求一千次。', 2],
  ['定位柱断裂', 'PLUG-14A', '安装过程中出现柱根断裂，断面可见浇口侧应力白化。', 17],
  ['导电片尺寸偏小', 'BUS-21L', '检验发现搭接面短于规定尺寸，接合面积不足。', 12],
  ['端子托盘隔档破损', 'TRAY-305', '到货托盘部分隔档断裂，受损位置与外箱压痕对应。', 27],
  ['接头标签批次不符', 'CN-L230', '外箱批号与单件追溯码对应不上，来料暂存等待复核。', 31],
] as const;

const observedRoutes = [
  '/supplier-quality/profiles', '/supplier-quality/problems', '/my-inbox/tasks', '/supplier-incoming/inspections',
  '/process-quality/shipment-reports', '/problem-index', '/customer-quality/ledger', '/supplier-incoming/defects',
  '/supplier-quality/drafts', '/supplier-incoming/problems',
];

export async function seedPlatformGzip(prisma: PrismaService, organizationId: string, userId: string, sessions?: SessionService): Promise<{ name: string; path: string; rows: number; cookie?: string; peerCookie?: string }[]> {
  const suffix = randomUUID().slice(0, 8);
  const minute = 60_000;
  const cutoff = Math.floor(Date.now() / minute) * minute;
  const rows = 20;

  const portalCookies = await prisma.$transaction(async transaction => {
    const supplierOrganization = await transaction.organization.create({ data: {
      code: `SUP-${suffix}`, name: suppliers[0][0], type: 'SUPPLIER',
    } });
    const peerOrganization = sessions ? await transaction.organization.create({ data: {
      code: `SUP-PEER-${suffix}`, name: suppliers[1][0], type: 'SUPPLIER',
    } }) : undefined;
    const profiles = suppliers.map(([displayName, contactName, mailbox], index) => ({
      id: randomUUID(), ownerOrganizationId: organizationId,
      supplierOrganizationId: index === 0 ? supplierOrganization.id : index === 1 ? peerOrganization?.id ?? null : null,
      businessCode: `SQ-${suffix}-${1001 + index}`, displayName,
      ...(index % 5 !== 4 ? { contactName, contactEmail: `quality.${mailbox}@example.invalid` } : {}),
    }));
    await transaction.supplierBusinessProfile.createMany({ data: profiles });

    const definition = await transaction.workflowDefinition.create({ data: {
      organizationId, code: `SUPPLIER_REVIEW_${suffix}`, name: '供应商简报跟进', createdById: userId,
    } });
    const workflow = await transaction.workflowVersion.create({ data: {
      organizationId, workflowDefinitionId: definition.id, version: 1, status: 'PUBLISHED', publishedAt: new Date(cutoff - 30 * minute),
    } });
    const nodes = ['核对来料记录', '复核供应商措施', '确认替换物料', '确认遏制措施'].map((name, index) => ({
      id: randomUUID(), organizationId, workflowVersionId: workflow.id, nodeKey: `review-${index + 1}`,
      name, type: 'ACTION' as const, config: { assignment: { assigneeUserId: userId } },
    }));
    await transaction.workflowNode.createMany({ data: nodes });

    const problemRows = defects.map(([title, materialCode, defectDescription, defectQuantity], index) => ({
      id: randomUUID(), problemIndexId: randomUUID(), instanceId: randomUUID(), nodeId: nodes[index % nodes.length]!.id,
      reportNumber: `SQ-${suffix}-${301 + index}`, title, materialCode, defectDescription, defectQuantity,
      materialCategory: index % 3 === 1 ? 'STRUCTURE' : 'ELECTRONIC', severity: ['MEDIUM', 'LOW', 'HIGH', 'MEDIUM', 'CRITICAL'][index % 5]!,
      releasedToSupplierAt: new Date(cutoff - (index + 1) * 13 * minute),
      dueAt: index % 5 === 0 ? null : new Date(cutoff + (index - 5) * 24 * 60 * minute),
    }));
    await transaction.problemIndex.createMany({ data: problemRows.map(problem => ({
      id: problem.problemIndexId, organizationId, reportNumber: problem.reportNumber,
      domainCode: 'supplier-quality', sourceType: 'supplier-quality', sourceId: problem.id, problemType: 'BRIEF',
      severity: problem.severity, status: 'IN_PROGRESS', dueAt: problem.dueAt, createdById: userId,
    })) });
    await transaction.workflowInstance.createMany({ data: problemRows.map(problem => ({
      id: problem.instanceId, organizationId, problemIndexId: problem.problemIndexId,
      workflowDefinitionId: definition.id, workflowVersionId: workflow.id, currentNodeId: problem.nodeId,
      instanceKey: problem.reportNumber, createdById: userId,
    })) });
    for (const problem of problemRows) {
      await transaction.problemIndex.update({ where: { id: problem.problemIndexId }, data: { workflowInstanceId: problem.instanceId } });
    }
    await transaction.supplierQualityProblem.createMany({ data: problemRows.map(({ instanceId: _instanceId, nodeId: _nodeId, reportNumber: _reportNumber, dueAt: _dueAt, ...problem }) => ({
      ...problem, ownerOrganizationId: organizationId, supplierOrganizationId: supplierOrganization.id, profileId: profiles[0]!.id,
      createdById: userId, responseForm: 'BRIEF', replyMode: 'SUPPLIER', updatedAt: problem.releasedToSupplierAt,
    })) });
    await transaction.workflowTask.createMany({ data: problemRows.map((problem, index) => ({
      organizationId, workflowInstanceId: problem.instanceId, workflowVersionId: workflow.id, workflowNodeId: problem.nodeId,
      entryInstanceVersion: 1, assigneeUserId: userId, status: index % 3 ? 'IN_PROGRESS' : 'PENDING', dueAt: problem.dueAt,
    })) });

    await transaction.apiObservationBucket.createMany({ data: Array.from({ length: rows }, (_, index) => {
      const le50 = 4 + index % 11;
      const le200 = 2 + index % 7;
      const le1000 = index % 4;
      const durationMax = le1000 ? 240 + index * 17 : 115 + index;
      return {
        minute: new Date(cutoff - (index + 1) * minute), scopeKey: organizationId,
        route: `/api/v1${observedRoutes[index % observedRoutes.length]}`, method: index % 10 === 8 ? 'POST' : 'GET',
        statusClass: index % 8 === 5 ? 4 : index === 18 ? 5 : 2, count: le50 + le200 + le1000,
        le50, le200, le1000, durationMax, durationTotal: le50 * 28 + le200 * 99 + (le1000 || 1) * durationMax - (le1000 ? 0 : 99),
      };
    }) });

    const endpoints = ['来料检验回传', '供应商批次追溯', '仓库收料同步'].map((name, index) => ({
      id: randomUUID(), organizationId, code: `GZIP-${suffix}-${index + 1}`, name,
      sourceCode: ['IQC', 'SUPPLIER_TRACE', 'WAREHOUSE'][index]!, sourceName: name,
    }));
    await transaction.integrationEndpoint.createMany({ data: endpoints });
    await transaction.dataExchangeAttempt.createMany({ data: Array.from({ length: rows }, (_, index) => {
      const startedAt = new Date(cutoff - (index + 1) * 3 * minute);
      const observedAt = new Date(startedAt.getTime() + 45 + index * 19);
      const outcome = index % 11 === 7 ? 'UNKNOWN' : index % 6 === 3 ? 'FAILED' : 'SUCCEEDED';
      const correlationId = randomUUID();
      return {
        scopeKey: organizationId, sourceKey: 'QMS_API_INBOUND', attemptKey: correlationId,
        direction: 'INBOUND', objectType: 'JSON_MESSAGE', level: 'BATCH', correlationId,
        batchId: endpoints[index % endpoints.length]!.id, attemptNumber: 1, idempotencyKeyHash: '0'.repeat(64), startedAt, observedAt,
        stages: {
          transfer: { outcome, observedAt: observedAt.toISOString(), observedCount: outcome === 'SUCCEEDED' ? 1 : 0,
            ...(outcome === 'FAILED' ? { errorCode: 'TRANSFER_FAILED' } : {}) },
          validation: { outcome: 'NOT_REPORTED' }, processing: { outcome: 'NOT_REPORTED' }, reconciliation: { outcome: 'NOT_REPORTED' },
        },
      };
    }) });

    if (!sessions || !peerOrganization) return undefined;
    const permission = await transaction.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:responses:read' } });
    const createPortalCookie = async (supplierOrganizationId: string, username: string) => {
      const supplierUser = await transaction.user.create({ data: {
        organizationId: supplierOrganizationId, username, accountType: 'SUPPLIER', passwordHash: 'fixture-only',
      } });
      const role = await transaction.role.create({ data: { organizationId: supplierOrganizationId, code: 'GZIP_READER', name: '门户只读样本',
        permissions: { create: { permissionId: permission.id } },
      } });
      await transaction.userRole.create({ data: { organizationId: supplierOrganizationId, userId: supplierUser.id, roleId: role.id } });
      return `${SESSION_COOKIE}=${await sessions.create(supplierUser.id, transaction, { mfaVerified: true })}`;
    };
    return {
      cookie: await createPortalCookie(supplierOrganization.id, `gzip-reader-${suffix}`),
      peerCookie: await createPortalCookie(peerOrganization.id, `gzip-peer-${suffix}`),
    };
  }, { timeout: 20_000 });

  const to = encodeURIComponent(new Date(cutoff).toISOString());
  return [
    { name: 'supplier-profiles', path: `/api/v1/supplier-quality/profiles?pageSize=${rows}`, rows },
    { name: 'supplier-problems', path: `/api/v1/supplier-quality/problems?pageSize=${rows}`, rows },
    ...(portalCookies ? [{ name: 'supplier-portal-problems', path: `/api/v1/supplier-portal/problems?pageSize=${rows}`, rows, ...portalCookies }] : []),
    { name: 'my-inbox-tasks', path: `/api/v1/my-inbox/tasks?pageSize=${rows}`, rows },
    { name: 'api-observations', path: `/api/v1/admin/console/api-observations?limit=${rows}&to=${to}`, rows },
    { name: 'data-exchanges', path: `/api/v1/admin/console/data-exchanges?limit=${rows}&to=${to}`, rows },
  ];
}
