/**
 * Escapes a single CSV cell value per RFC 4180:
 *  - If the value contains a comma, double-quote, newline or carriage-return,
 *    it is wrapped in double-quotes and any embedded double-quotes are doubled.
 *  - Empty/null values are emitted as an empty unquoted field.
 */
/** Characters that make a spreadsheet read a cell as a formula (#253). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** Plain signed numbers such as amounts; these are never formulas and stay unchanged. */
const NUMERIC = /^-?\d+(\.\d+)?$/;

export function csvCell(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  let s = String(value);
  // A leading apostrophe makes spreadsheets show the text instead of running it.
  if (FORMULA_START.test(s) && !NUMERIC.test(s)) s = `'${s}`;
  if (/[,"\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function csvRow(cells: (string | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

/** Joins a header and rows into a CRLF-terminated CSV document. */
export function csvDocument(header: string, rows: string[]): string {
  return [header, ...rows].join('\r\n') + '\r\n';
}
