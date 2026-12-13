// CSV cells for the links export. Pure, so the browser export and its tests
// share one escaper.

// A spreadsheet reads a cell that starts with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/

/**
 * One CSV cell. A value that starts with `=`, `+`, `-`, `@`, TAB or CR gets a
 * leading single quote, so Excel and Sheets show it as text instead of
 * running it as a formula (a custom short code may start with a hyphen).
 * Then any field holding a comma, quote or newline is quoted, with embedded
 * quotes doubled.
 */
export function csvEscape(value: string): string {
  const text = FORMULA_START.test(value) ? `'${value}` : value
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}
