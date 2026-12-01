/**
 * CSV export helpers.
 *
 * Spreadsheet formula injection is a real risk: a cell beginning with =, +, -,
 * @, tab, or CR can be interpreted as a formula by Excel/LibreOffice/Sheets.
 * Every value written to CSV is therefore neutralised by prefixing a single
 * quote, and values containing delimiters/quotes/newlines are properly quoted.
 */

// Characters that make a spreadsheet treat the cell as a formula.
const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];

/** Neutralise a single cell value against formula injection. */
export function sanitizeCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.length === 0) return '';

  if (FORMULA_TRIGGERS.some((t) => str.startsWith(t))) {
    // Prefix with a single quote so spreadsheets treat it as text.
    return `'${str}`;
  }
  return str;
}

/** Quote a cell when it contains a delimiter, quote, or newline. */
export function escapeCsvField(value, delimiter = ',') {
  const sanitized = sanitizeCell(value);
  const needsQuoting =
    sanitized.includes(delimiter) ||
    sanitized.includes('"') ||
    sanitized.includes('\n') ||
    sanitized.includes('\r');
  if (!needsQuoting) return sanitized;
  return `"${sanitized.replace(/"/g, '""')}"`;
}

/**
 * Build a CSV document from a header row and data rows.
 *
 * @param {string[]} headers
 * @param {Array<Array<unknown>>} rows
 * @param {{ delimiter?: string }} [options]
 */
export function buildCsv(headers, rows, { delimiter = ',' } = {}) {
  const lines = [];
  lines.push(headers.map((h) => escapeCsvField(h, delimiter)).join(delimiter));
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvField(cell, delimiter)).join(delimiter));
  }
  // Trailing newline is conventional and harmless.
  return `${lines.join('\n')}\n`;
}

export const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8';

/** Send a CSV response with a safe, generated filename. */
export function sendCsv(res, filename, headers, rows) {
  const csv = buildCsv(headers, rows);
  res.setHeader('Content-Type', CSV_CONTENT_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(csv);
}

/** Strip characters that could break a Content-Disposition filename. */
export function safeFilename(base) {
  return String(base)
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 100);
}
