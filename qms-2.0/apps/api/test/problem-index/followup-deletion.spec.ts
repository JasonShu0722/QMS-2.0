import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FollowupDeletionCommandDto, FollowupDeletionSelectionDto } from '../../src/modules/problem-index/followup-deletion.dto.js';

const organizationId = '10000000-0000-4000-8000-000000000001';
const item = { id: '20000000-0000-4000-8000-000000000001', expectedVersion: 3 };
const input = { organizationId, items: [item] };
const validate = (dto: FollowupDeletionSelectionDto) => validateSync(dto, { whitelist: true, forbidNonWhitelisted: true });

it('requires a bounded non-empty batch of unique, versioned problem IDs', () => {
  expect(validate(plainToInstance(FollowupDeletionSelectionDto, input))).toEqual([]);
  for (const items of [[], [item, { ...item, expectedVersion: 4 }], [{ ...item, expectedVersion: 0 }], [{ ...item, id: 'invalid' }]]) {
    expect(validate(plainToInstance(FollowupDeletionSelectionDto, { ...input, items }))).not.toEqual([]);
  }
});

it('requires an audited reason for committing the deletion', () => {
  expect(validate(plainToInstance(FollowupDeletionCommandDto, { ...input, reason: '关联错单' }))).toEqual([]);
  for (const reason of [undefined, '   ', 'x'.repeat(301)]) {
    expect(validate(plainToInstance(FollowupDeletionCommandDto, { ...input, reason }))).not.toEqual([]);
  }
});
