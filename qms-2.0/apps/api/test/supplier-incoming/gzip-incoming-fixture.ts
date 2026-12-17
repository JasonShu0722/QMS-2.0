import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/database/prisma.service.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';

const parts = [
  { code: 'MLCC', name: '片式陶瓷电容', item: '端头外观', pass: '两端镀层连续', fail: '端头露铜，镀层在边角缺失', spec: '10 倍放大检查端头，无露底和裂纹' },
  { code: 'CONN', name: '板端连接器', item: '插拔配合', pass: '插头锁止正常', fail: '端子后退，配对插头不能锁止', spec: '与对插件试插 3 次，锁扣完全到位' },
  { code: 'FILM', name: '直流薄膜电容', item: '引脚间距', pass: '27.48 mm', fail: '引脚间距超上限，插针偏向壳体内侧', spec: '引脚间距 27.50 ± 0.30 mm，核对检具装配' },
  { code: 'FPC', name: '柔性线路板', item: '补强面润湿张力', pass: '40 mN/m', fail: '补强区达因笔液膜收缩，疑有离型剂残留', spec: '38 mN/m 达因笔划线，连续液膜保持 2 秒' },
  { code: 'SHLD', name: '镀锡屏蔽罩', item: '接地脚平面度', pass: '0.08 mm', fail: '短边接地脚翘曲，回流时不能贴合焊盘', spec: '平面度 ≤ 0.15 mm，无凹痕与毛刺' },
  { code: 'IND', name: '一体成型电感', item: '本体外观', pass: '线圈无外露', fail: '磁粉本体裂纹延伸到绕线区', spec: '斜光检查磁芯与端面，不得有崩角露线' },
  { code: 'BUS', name: '镀锡铜排', item: '焊接面粗糙度', pass: 'Ra 1.34 μm', fail: '焊接面粗糙度超限且局部镀层起皮', spec: '两端焊接面各测 3 点，Ra ≤ 1.6 μm' },
  { code: 'NTC', name: '引线热敏电阻', item: '引线镀层外观', pass: '引线无明显氧化', fail: '引线末端暗斑，复测锡层覆盖不连续', spec: '引线有效焊接区应无暗斑和露底' },
] as const;

const pageSize = 20;

export async function seedIncomingGzip(prisma: PrismaService, organizationId: string, userId: string): Promise<{ name: string; path: string; rows: number }[]> {
  if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
    throw new Error('Incoming gzip fixture requires disposable loopback PostgreSQL; port 55440 is forbidden.');
  }
  const prefix = `IQG-${randomUUID().slice(0, 8)}`;
  const clock = Date.now();
  const day = 86_400_000;
  const dateOnly = (date: Date) => date.toISOString().slice(0, 10);

  await prisma.$transaction(async tx => {
    await tx.user.findFirstOrThrow({ where: { id: userId, organizationId, accountType: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false,
      organization: { type: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false } }, select: { id: true } });
    const department = await tx.department.create({ data: { organizationId, code: `${prefix}-QA`, name: '供应商质量科' } });
    const position = await tx.position.create({ data: { organizationId, departmentId: department.id, code: `${prefix}-SQE`, name: '来料质量工程师' } });
    const sqe = await tx.user.create({ data: { organizationId, username: `${prefix}-sqe`, fullName: '测试 SQE 陈工', accountType: 'INTERNAL', passwordHash: 'unused-test-only' } });
    const professional = await tx.user.create({ data: { organizationId, username: `${prefix}-reviewer`, fullName: '测试材料审核 林工', accountType: 'INTERNAL', passwordHash: 'unused-test-only' } });
    const assignment = await tx.userPosition.create({ data: { organizationId, userId: sqe.id, positionId: position.id } });
    const definition = await tx.workflowDefinition.create({ data: { organizationId, code: `${prefix}-8D`, name: '来料不良 8D 跟进' } });
    const version = await tx.workflowVersion.create({ data: { organizationId, workflowDefinitionId: definition.id, version: 1, status: 'PUBLISHED', publishedAt: new Date(clock - 40 * day), publishedById: userId } });
    const analysis = await tx.workflowNode.create({ data: { organizationId, workflowVersionId: version.id, nodeKey: 'analysis', name: '原因分析', type: 'ACTION' } });
    const submission = await tx.workflowNode.create({ data: { organizationId, workflowVersionId: version.id, nodeKey: 'submission', name: '措施验证与提交', type: 'ACTION' } });
    const profiles = [];
    for (const [index, name] of ['澄川电子', '远岑精密', '青石元件', '启衡连接技术'].entries()) {
      profiles.push(await tx.supplierBusinessProfile.create({ data: { ownerOrganizationId: organizationId, businessCode: `${prefix}-S${index + 1}`, displayName: name } }));
    }

    for (let index = 0; index < 40; index++) {
      const part = parts[index % parts.length];
      const serial = String(index + 1).padStart(3, '0');
      const materialCode = `${prefix}-${part.code}-${serial}`;
      const materialName = `${part.name} ${['标准型', '耐温型', '车规型'][index % 3]}`;
      const profile = profiles[index % profiles.length];
      const createdAt = new Date(clock - (40 - index) * day);
      const inspectedAt = new Date(createdAt.getTime() + (45 + index % 6 * 15) * 60_000);
      const status = index % 5 < 3 ? 'NG' : index % 5 === 3 ? 'PASS' : 'PENDING';
      const inspectionStatus = status === 'PENDING' ? 'DRAFT' : 'COMPLETED';
      const received = [240, 600, 960, 1500, 2400, 4800][index % 6];
      const sampled = [20, 32, 50, 80, 125][index % 5];
      const incomingBatch = `${part.code}-${dateOnly(createdAt).replaceAll('-', '')}-${serial}`;
      const inspectionId = randomUUID();
      const sourceSnapshot = { source: 'MANUAL', materialName };
      await tx.materialMaster.create({ data: { organizationId, materialCode, materialName, createdById: userId, updatedById: userId } });
      await tx.$executeRaw`INSERT INTO supplier_incoming_inspections (id, owner_organization_id, profile_id, supplier_business_code, supplier_name,
        material_code, incoming_batch, received_quantity, sampled_quantity, conclusion, status, inspector_id, inspected_at, source_snapshot, version,
        created_by_id, created_at, updated_at)
        VALUES (${inspectionId}::uuid, ${organizationId}::uuid, ${profile.id}::uuid, ${profile.businessCode}, ${profile.displayName},
          ${materialCode}, ${incomingBatch}, ${received}, ${sampled}, ${status}, ${inspectionStatus}, ${userId}::uuid,
          ${status === 'PENDING' ? null : inspectedAt}, ${JSON.stringify(sourceSnapshot)}::jsonb, ${status === 'PENDING' ? 1 : 2},
          ${userId}::uuid, ${createdAt}, ${status === 'PENDING' ? createdAt : inspectedAt})`;
      if (status !== 'PENDING') {
        await tx.$executeRaw`INSERT INTO supplier_incoming_items (id, inspection_id, item_order, item_name, measured_value, result) VALUES
          (${randomUUID()}::uuid, ${inspectionId}::uuid, 1, ${part.item}, ${status === 'NG' ? part.fail : part.pass}, ${status}),
          (${randomUUID()}::uuid, ${inspectionId}::uuid, 2, '包装与批次标识', '送货标签、合格证与实物批号一致', 'PASS')`;
      }

      if (index >= 20) {
        const requirementId = randomUUID();
        const kind = part.code === 'CONN' ? 'MATING_FIT' : part.code === 'FILM' ? 'FILM_CAPACITOR_FIT' : part.code === 'FPC' ? 'DYNE' : part.code === 'BUS' ? 'ROUGHNESS' : 'APPEARANCE';
        const requirements = [{ kind, parameters: part.spec, guidanceFileIds: [] }];
        const requirement = { materialName, requirements, responsibleSqeId: index % 4 ? sqe.id : null };
        const barcode = `${materialCode}/${incomingBatch}`;
        const check = { ...requirement, profileId: profile.id, inspectedOn: status === 'PENDING' ? null : dateOnly(inspectedAt),
          mesInspectionCode: null, barcode: status === 'PENDING' ? null : barcode, expectedBarcode: barcode,
          conclusion: status === 'PENDING' ? null : status, evidence: status === 'PENDING' ? [] : [{ kind, observation: status === 'NG' ? part.fail : part.pass, fileIds: [] }], reviewNote: null };
        const solderPass = index % 7 !== 0;
        const solder = { materialName, profileId: profile.id, testedOn: dateOnly(inspectedAt), batch: incomingBatch, conclusion: solderPass ? 'PASS' : 'NG',
          observation: solderPass ? `锡槽 245 °C，浸锡 ${3 + index % 3} 秒；${96 + index % 4}% 焊接面连续润湿。` : '焊接面局部拒锡，复检覆盖率约 82%；待供应商确认镀层和储存条件。', evidenceFileIds: [] };
        await tx.$executeRaw`INSERT INTO supplier_key_material_requirements (id, owner_organization_id, material_code, facts, created_by_id, created_at, updated_at)
          VALUES (${requirementId}::uuid, ${organizationId}::uuid, ${materialCode}, ${JSON.stringify(requirement)}::jsonb, ${userId}::uuid, ${createdAt}, ${createdAt})`;
        await tx.$executeRaw`INSERT INTO supplier_key_material_checks (id, owner_organization_id, material_code, inspection_id, requirement_id, requirement_version,
          facts, created_by_id, created_at, updated_at)
          VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${materialCode}, ${inspectionId}::uuid, ${requirementId}::uuid, 1,
          ${JSON.stringify(check)}::jsonb, ${userId}::uuid, ${inspectedAt}, ${inspectedAt})`;
        await tx.$executeRaw`INSERT INTO supplier_solderability_records (id, owner_organization_id, material_code, facts, created_by_id, created_at, updated_at)
          VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${materialCode}, ${JSON.stringify(solder)}::jsonb, ${userId}::uuid, ${inspectedAt}, ${inspectedAt})`;
      }

      if (status !== 'NG') continue;
      const defectId = randomUUID();
      const issued = index < 32;
      const due = new Date(inspectedAt.getTime() + (5 + index % 9) * day);
      const severity = index % 3 === 0 ? 'HIGH' : index % 3 === 1 ? 'MEDIUM' : 'LOW';
      const defectQuantity = 1 + index % 8;
      const defectDescription = `${part.fail}。抽检 ${sampled} 件发现 ${defectQuantity} 件，${['已隔离待复检', '待核对同批库存', '已通知供应商排查'][index % 3]}。`;
      const facts = { profileId: profile.id, oaNumber: `OA-${prefix}-${serial}`, materialCode, materialName, incomingBatch, reelCode: index % 2 ? `${incomingBatch}-R02` : null,
        arrivalCategory: index % 4 ? 'MASS_PRODUCTION' : 'NEW_PRODUCT', materialCategory: 'ELECTRONIC', defectDescription, severity, responsibleSqeId: sqe.id,
        reportReplyDueOn: dateOnly(due), receivedQuantity: received, sampledQuantity: sampled, defectQuantity, disposition: index % 3 === 0 ? 'RETURN' : index % 3 === 1 ? 'SORT' : 'OPEN',
        supplierName: profile.displayName, supplierBusinessCode: profile.businessCode, evidenceFileIds: [] };
      await tx.$executeRaw`INSERT INTO supplier_incoming_defects (id, owner_organization_id, source_type, source_id, source_version, facts, status, version,
        created_by_id, created_at, updated_at, submitted_at)
        SELECT ${defectId}::uuid, ${organizationId}::uuid, 'IQC', inspection.id, inspection.version,
          ${JSON.stringify(facts)}::jsonb || jsonb_build_object('source', jsonb_build_object('type', 'IQC', 'id', inspection.id,
            'version', inspection.version, 'organizationId', inspection.owner_organization_id, 'evidenceFileIds', '[]'::jsonb,
            'snapshot', (to_jsonb(inspection) - 'deleted_at') || jsonb_build_object('items', (
              SELECT jsonb_agg(jsonb_build_object('item_order', item.item_order, 'item_name', item.item_name,
                'measured_value', item.measured_value, 'result', item.result) ORDER BY item.item_order)
              FROM supplier_incoming_items item WHERE item.inspection_id = inspection.id)))),
          ${issued ? 'SUBMITTED' : 'DRAFT'}, ${issued ? 2 : 1}, ${userId}::uuid, ${inspectedAt}, ${inspectedAt}, ${issued ? inspectedAt : null}
        FROM supplier_incoming_inspections inspection WHERE inspection.id = ${inspectionId}::uuid`;
      if (!issued) continue;

      const supplierProblemId = randomUUID();
      const completedAnalysis = index % 3 === 1 ? new Date(inspectedAt.getTime() + day) : null;
      const submissionDue = completedAnalysis ? new Date(due.getTime() + 7 * day) : null;
      const problem = await tx.problemIndex.create({ data: { organizationId, reportNumber: `${prefix}-8D-${serial}`, domainCode: 'supplier-quality', problemType: 'EIGHT_D',
        sourceType: 'supplier-quality', sourceId: supplierProblemId, status: 'IN_PROGRESS', severity, ownerId: sqe.id,
        dueAt: submissionDue ?? due, createdById: userId, createdAt: inspectedAt } });
      await tx.supplierQualityProblem.create({ data: { id: supplierProblemId, ownerOrganizationId: organizationId, profileId: profile.id,
        title: `${part.name}：${part.item}不合格（${incomingBatch}）`, materialCode, materialCategory: facts.materialCategory, defectDescription,
        defectQuantity, severity, responseForm: 'EIGHT_D', replyMode: 'INTERNAL', internalResponderId: sqe.id, problemIndexId: problem.id, createdById: userId, createdAt: inspectedAt } });
      const instance = await tx.workflowInstance.create({ data: { organizationId, problemIndexId: problem.id, workflowDefinitionId: definition.id,
        workflowVersionId: version.id, instanceKey: `${prefix}-${serial}`, currentNodeId: completedAnalysis ? submission.id : analysis.id, createdById: userId, createdAt: inspectedAt } });
      await tx.problemIndex.update({ where: { id: problem.id }, data: { workflowInstanceId: instance.id } });
      await tx.$executeRaw`INSERT INTO supplier_eight_d_controls (supplier_problem_id, organization_id, problem_index_id, sqe_user_id, sqe_assignment_id,
        responsible_section_department_id, analysis_due_at, analysis_completed_at, submission_due_at, incoming_source_id, incoming_source_version,
        professional_user_id, updated_by, created_at, updated_at)
        VALUES (${supplierProblemId}::uuid, ${organizationId}::uuid, ${problem.id}::uuid, ${sqe.id}::uuid, ${assignment.id}::uuid,
          ${department.id}::uuid, ${due}, ${completedAnalysis}, ${submissionDue}, ${defectId}::uuid, 2,
          ${professional.id}::uuid, ${userId}::uuid, ${inspectedAt}, ${completedAnalysis ?? inspectedAt})`;
      await tx.$executeRaw`UPDATE supplier_incoming_defects SET problem_id = ${supplierProblemId}::uuid WHERE id = ${defectId}::uuid`;
    }
  }, { timeout: 30_000 });

  const query = new URLSearchParams({ organizationId, page: '1', pageSize: String(pageSize) });
  return ['inspections', 'defects', 'problems', 'key-material-requirements', 'key-material-checks', 'solderability-records']
    .map(name => ({ name, path: `/api/v1/supplier-incoming/${name}?${query}`, rows: pageSize }));
}
