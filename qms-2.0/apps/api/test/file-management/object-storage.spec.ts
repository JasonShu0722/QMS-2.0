import { randomUUID } from 'node:crypto';
import { createObjectStorage } from '../../src/modules/file-management/object-storage.service.js';

describe('object-storage upload signing', () => {
  const environment = process.env;

  beforeEach(() => {
    process.env = { ...environment, QMS_OBJECT_STORAGE_ENDPOINT: 'https://cos.ap-shanghai.myqcloud.com',
      QMS_OBJECT_STORAGE_REGION: 'ap-shanghai', QMS_OBJECT_STORAGE_BUCKET: 'qms-test-1234567890',
      QMS_OBJECT_STORAGE_ACCESS_KEY: 'test-access', QMS_OBJECT_STORAGE_SECRET_KEY: 'test-secret' };
  });
  afterEach(() => { process.env = environment; });

  it.each([
    ['cos', 'qms-test-1234567890.cos.ap-shanghai.myqcloud.com', true],
    ['rustfs', 'cos.ap-shanghai.myqcloud.com', false],
  ])('signs %s uploads with the configured addressing and version policy', async (provider, host, requiresVersion) => {
    process.env.QMS_OBJECT_STORAGE_PROVIDER = provider;
    const storage = createObjectStorage();
    const key = randomUUID();
    const upload = await storage.createUploadUrl(key, 'text/plain');
    const url = new URL(upload.url);
    expect(url.host).toBe(host);
    expect(url.pathname).toBe(requiresVersion ? `/${key}` : `/qms-test-1234567890/${key}`);
    expect(!!Reflect.get(storage, 'requiresObjectVersionId')).toBe(requiresVersion);
    expect(upload.headers['if-none-match']).toBe('*');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('if-none-match');
  });
});
