export function parseTsv(text: string) {
  if (new TextEncoder().encode(text).length > 6 * 1024 * 1024) throw new Error('粘贴内容过大，请分批处理。');
  const sheet: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false; let closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === '\t' || char === '\n' || char === '\r') {
      row.push(cell); cell = ''; closed = false;
      if (char !== '\t') { sheet.push(row); row = []; if (char === '\r' && text[i + 1] === '\n') i++; }
    } else if (closed) throw new Error('粘贴内容引号结构无效，请直接复制 Excel 单元格。');
    else if (char === '"' && cell === '') quoted = true;
    else cell += char;
  }
  if (quoted) throw new Error('粘贴内容引号未闭合。');
  row.push(cell); sheet.push(row);
  return sheet;
}

export async function templateBytes(name: string, headers: readonly string[], notes: string[]) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow([...headers]);
  sheet.columns.forEach(column => { column.width = 24; column.numFmt = '@'; });
  sheet.getRow(1).height = 24;
  sheet.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF205B97' } };
  });
  const guide = workbook.addWorksheet('填写说明');
  guide.getColumn(1).width = 110;
  for (const note of ['请在首张工作表中填写，保留中文表头和文本格式，每次最多 100 条。', ...notes]) guide.addRow([note]);
  return workbook.xlsx.writeBuffer();
}
