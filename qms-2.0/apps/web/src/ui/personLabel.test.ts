import { expect, it } from 'vitest';
import { personLabel } from './personLabel';

it('uses business names and omits masked, missing and unrequested accounts', () => {
  const person = { fullName: '张三', departmentName: '项目质量室', username: 'D1411024', positionName: '项目工程师' };
  expect(personLabel(person)).toBe('张三 / 项目质量室');
  expect(personLabel(person, true)).toBe('张三 / 项目质量室 · 项目工程师');
  expect(personLabel(person, true, 'zh-CN', true)).toBe('张三 / 项目质量室（D1411024） · 项目工程师');
  for (const username of [null, ' ', '***', 'D14***24']) {
    expect(personLabel({ ...person, username }, true, 'zh-CN', true)).toBe('张三 / 项目质量室 · 项目工程师');
  }
});

it('uses readable fallbacks when a name is missing or redacted', () => {
  expect(personLabel({ fullName: '***', username: 'D1411024' })).toBe('姓名未填写 / 部门未填写');
  expect(personLabel({ fullName: ' ', departmentName: ' ', username: null }, false, 'en-US')).toBe('Name not provided / Department not provided');
});
