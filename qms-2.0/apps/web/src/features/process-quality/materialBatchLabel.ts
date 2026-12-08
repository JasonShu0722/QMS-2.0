export function parseMaterialBatchLabel(value: string) {
  const fields = value.trim().split('&');
  if (fields.length !== 6) return;
  const [supplierCode, materialBatch, materialCode] = fields.slice(2, 5).map(field => field.trim());
  if (!supplierCode || !materialBatch || !materialCode || [supplierCode, materialBatch, materialCode].some(field => field.length > 100)) return;
  return { supplierCode, materialBatch, materialCode };
}
