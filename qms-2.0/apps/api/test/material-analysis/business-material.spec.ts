import { personOption } from '../../src/common/security/business-person.js';
import { materialDifferences } from '../../src/common/material-sync.js';

it('combines concurrent departments without exposing accounts or separate assignments', () => {
  const assignment = (id: string, name: string) => ({ id, positionId: id, position: { department: { name } } });
  expect(personOption({ id: '1', fullName: '王明', positions: [assignment('a','工程'), assignment('b','质量'), assignment('c','质量')] }, ['b']))
    .toEqual({ userId: '1', name: '王明', departments: ['工程','质量'], assignmentId: 'b' });
});
it('preserves explicit clears and ignores unchanged or omitted fields when synchronizing', () => {
  expect(materialDifferences({ materialBatch: 'X', manufacturer: 'Y', failureQuantity: 2 }, { materialBatch: null, manufacturer: 'Y' }))
    .toEqual([{ field: 'materialBatch', before: 'X', after: null }]);
});
