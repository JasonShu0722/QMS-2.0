export function personLabel(person: { fullName?: string | null; username?: string | null; departmentName?: string | null; positionName?: string | null }, includePosition = false, locale = 'zh-CN', includeAccount = false) {
  const english = locale === 'en-US';
  const readable = (value?: string | null) => value?.trim().replace(/^[*＊•]+$/, '');
  const name = readable(person.fullName) || (english ? 'Name not provided' : '姓名未填写');
  const department = readable(person.departmentName) || (english ? 'Department not provided' : '部门未填写');
  const position = includePosition && readable(person.positionName);
  const account = includeAccount && person.username?.trim();
  const suffix = account && !/[*＊•]/.test(account) ? (english ? ` (${account})` : `（${account}）`) : '';
  return `${name} / ${department}${suffix}${position ? ` · ${position}` : ''}`;
}
