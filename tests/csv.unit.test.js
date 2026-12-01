import { describe, it, expect } from 'vitest';
import { sanitizeCell, escapeCsvField, buildCsv, safeFilename } from '../src/utils/csv.js';

describe('spreadsheet formula injection', () => {
  it('prefixes every dangerous leading character with a quote', () => {
    expect(sanitizeCell('=1+1')).toBe("'=1+1");
    expect(sanitizeCell('+1')).toBe("'+1");
    expect(sanitizeCell('-1')).toBe("'-1");
    expect(sanitizeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeCell('\t=cmd')).toBe("'\t=cmd");
    expect(sanitizeCell('\r=cmd')).toBe("'\r=cmd");
  });

  it('blocks the classic command-injection payloads', () => {
    const payloads = [
      '=HYPERLINK("http://evil","click")',
      '=cmd|\' /C calc\'!A0',
      '@SUM(1+1)*cmd|\' /C calc\'!A0',
      '+1+1',
      '-2+3',
    ];
    for (const p of payloads) {
      const out = sanitizeCell(p);
      expect(out.startsWith("'")).toBe(true);
      // A leading quote prevents formula evaluation.
      expect(out[0]).toBe("'");
    }
  });

  it('leaves normal values untouched', () => {
    expect(sanitizeCell('Ali Rahman')).toBe('Ali Rahman');
    expect(sanitizeCell('S12345')).toBe('S12345');
    expect(sanitizeCell(100)).toBe('100');
    expect(sanitizeCell('')).toBe('');
    expect(sanitizeCell(null)).toBe('');
    expect(sanitizeCell(undefined)).toBe('');
  });

  it('does not mangle values where the character is not leading', () => {
    expect(sanitizeCell('a=b')).toBe('a=b');
    expect(sanitizeCell('cost - 5')).toBe('cost - 5');
  });
});

describe('CSV field escaping', () => {
  it('quotes fields containing delimiters or newlines', () => {
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
  });

  it('doubles embedded quotes', () => {
    expect(escapeCsvField('He said "hi"')).toBe('"He said ""hi"""');
  });

  it('combines sanitisation and quoting', () => {
    expect(escapeCsvField('=cmd,calc')).toBe('"\'=cmd,calc"');
  });
});

describe('buildCsv', () => {
  it('emits a header row and data rows', () => {
    const csv = buildCsv(['Name', 'ID'], [['Ali', 'S1'], ['Rana', 'S2']]);
    expect(csv).toBe('Name,ID\nAli,S1\nRana,S2\n');
  });

  it('sanitises every cell including headers', () => {
    const csv = buildCsv(['=Header'], [['=payload']]);
    expect(csv.split('\n')[0]).toBe("'=Header");
    expect(csv.split('\n')[1]).toBe("'=payload");
  });

  it('never emits a cell starting with a formula character unquoted', () => {
    const csv = buildCsv(['A'], [['=1'], ['+2'], ['-3'], ['@4']]);
    for (const line of csv.trim().split('\n').slice(1)) {
      expect(line.startsWith("'")).toBe(true);
    }
  });
});

describe('safeFilename', () => {
  it('strips path and header-dangerous characters', () => {
    expect(safeFilename('participants-abc.csv')).toBe('participants-abc.csv');
    const traversal = safeFilename('../../etc/passwd');
    expect(traversal).not.toContain('/');
    expect(traversal).not.toContain('\\');
    expect(traversal).toContain('etc-passwd');
    expect(safeFilename('a"b\nc;d')).not.toMatch(/["\n;]/);
  });

  it('caps length', () => {
    expect(safeFilename('x'.repeat(500)).length).toBeLessThanOrEqual(100);
  });
});
