import PDFDocument from 'pdfkit';
import { BANGLA_FONT_FILES, BANGLA_RUN, loadLogo } from '../../utils/pdf-text.js';

// Drawn directly with pdfkit rather than @react-pdf: a report can list thousands
// of people, and laying those out as components takes seconds and ~500 MB.

const NAVY = '#0b2a5b';
const INK = '#0f172a';
const MUTED = '#64748b';
const MARGIN = 30;
const CELL_PADDING = 4;
const FOOTER_SPACE = 34;

const FONTS = {
  regular: { latin: 'Helvetica', bangla: 'Bangla' },
  bold: { latin: 'Helvetica-Bold', bangla: 'Bangla-Bold' },
};

/** Split a string into runs of one font each: Helvetica has no Bangla letters. */
function toRuns(text, weight) {
  return text
    .split(BANGLA_RUN)
    .filter(Boolean)
    .map((part) => ({ text: part, font: FONTS[weight][BANGLA_RUN.test(part) ? 'bangla' : 'latin'] }));
}

function widthOf(doc, text, { size, weight }) {
  return toRuns(text, weight).reduce(
    (sum, run) => sum + doc.font(run.font).fontSize(size).widthOfString(run.text),
    0,
  );
}

/** Break text into lines that fit; a word longer than the line is cut. */
function wrap(doc, value, width, style) {
  const lines = [];
  let line = '';
  const push = () => {
    if (line) lines.push(line);
    line = '';
  };
  for (const word of String(value).split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (widthOf(doc, joined, style) <= width) {
      line = joined;
      continue;
    }
    push();
    for (const letter of word) {
      if (line && widthOf(doc, line + letter, style) > width) push();
      line += letter;
    }
  }
  push();
  return lines.length ? lines : ['-'];
}

function drawLine(doc, text, x, y, { size, weight, color }) {
  let left = x;
  for (const run of toRuns(text, weight)) {
    doc.font(run.font).fontSize(size).fillColor(color);
    // Both fonts sit on one baseline, whatever their own line heights are.
    doc.text(run.text, left, y + size * 0.8, { lineBreak: false, baseline: 'alphabetic' });
    left += doc.widthOfString(run.text);
  }
}

/** Draw wrapped text and return the y below it. */
function drawBlock(doc, text, x, y, width, style) {
  const step = style.size * 1.35;
  const lines = wrap(doc, text, width, style);
  lines.forEach((line, index) => drawLine(doc, line, x, y + index * step, style));
  return y + lines.length * step;
}

function drawTable(doc, { columns, rows }, top) {
  const full = doc.page.width - MARGIN * 2;
  const total = columns.reduce((sum, column) => sum + column.width, 0);
  let x = MARGIN;
  const cells = columns.map((column) => {
    const width = (column.width / total) * full;
    const cell = { label: column.label, x: x + CELL_PADDING, width: width - CELL_PADDING * 2 };
    x += width;
    return cell;
  });
  const bottom = doc.page.height - FOOTER_SPACE;
  const body = { size: 8.5, weight: 'regular', color: INK };
  const head = { size: 7.5, weight: 'bold', color: '#ffffff' };

  const drawHead = (y) => {
    doc.rect(MARGIN, y, full, 18).fill(NAVY);
    for (const cell of cells) drawLine(doc, cell.label, cell.x, y + 5, head);
    return y + 18;
  };

  // Never leave a header alone at the foot of a page.
  let y = top;
  if (y + 40 > bottom) {
    doc.addPage();
    y = MARGIN;
  }
  y = drawHead(y);
  rows.forEach((row, index) => {
    const lines = cells.map((cell, i) => wrap(doc, row[i] ?? '-', cell.width, body));
    const height = Math.max(...lines.map((cell) => cell.length)) * 11.5 + 7;
    if (y + height > bottom) {
      doc.addPage();
      y = drawHead(MARGIN);
    }
    if (index % 2) doc.rect(MARGIN, y, full, height).fill('#f8fafc');
    lines.forEach((cell, i) =>
      cell.forEach((line, n) => drawLine(doc, line, cells[i].x, y + 4 + n * 11.5, body)));
    y += height;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + full, y).lineWidth(0.5).stroke('#e2e8f0');
  });
  return y;
}

function drawIntro(doc, report) {
  const full = doc.page.width - MARGIN * 2;
  const logo = loadLogo();
  if (logo) doc.image(logo, MARGIN, 26, { width: 36, height: 36 });
  const left = MARGIN + (logo ? 46 : 0);
  drawLine(doc, 'Khwaja Yunus Ali University', left, 30, { size: 13, weight: 'bold', color: NAVY });
  drawLine(doc, report.title, left, 48, { size: 9.5, weight: 'regular', color: MUTED });
  doc.moveTo(MARGIN, 70).lineTo(MARGIN + full, 70).lineWidth(1.5).stroke(NAVY);

  let y = drawBlock(doc, report.eventTitle, MARGIN, 82, full, { size: 13, weight: 'bold', color: INK });
  for (const line of report.details) {
    y = drawBlock(doc, line, MARGIN, y + 2, full, { size: 8.5, weight: 'regular', color: MUTED });
  }

  if (report.stats?.length) {
    y += 10;
    const gap = 6;
    const width = (full - gap * (report.stats.length - 1)) / report.stats.length;
    report.stats.forEach(([label, value], index) => {
      const x = MARGIN + index * (width + gap);
      doc.roundedRect(x, y, width, 36, 3).lineWidth(0.7).stroke('#cbd5e1');
      drawLine(doc, String(value), x + 8, y + 7, { size: 12, weight: 'bold', color: NAVY });
      drawLine(doc, label, x + 8, y + 23, { size: 7, weight: 'regular', color: MUTED });
    });
    y += 36;
  }
  return y;
}

/**
 * Render an A4 report.
 *
 * @param {object} report
 * @param {string} report.title       e.g. "Attendance report"
 * @param {string} report.eventTitle
 * @param {string[]} report.details   lines under the event title
 * @param {Array<[string, string|number]>} [report.stats]
 * @param {{ heading?: string, columns: {label:string,width:number}[], rows: unknown[][], empty?: string }[]} report.tables
 * @param {string} report.generated   footer line
 * @returns {Promise<Buffer>}
 */
export function renderReportPdf(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      bufferPages: true,
      info: { Title: `${report.title} - ${report.eventTitle}`, Author: 'Khwaja Yunus Ali University' },
    });
    const parts = [];
    doc.on('data', (part) => parts.push(part));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
    doc.registerFont('Bangla', BANGLA_FONT_FILES.regular);
    doc.registerFont('Bangla-Bold', BANGLA_FONT_FILES.bold);

    let y = drawIntro(doc, report);
    for (const table of report.tables) {
      y += 14;
      if (table.heading) {
        if (y + 60 > doc.page.height - FOOTER_SPACE) {
          doc.addPage();
          y = MARGIN;
        }
        drawLine(doc, table.heading, MARGIN, y, { size: 10.5, weight: 'bold', color: NAVY });
        y += 18;
      }
      y = table.rows.length
        ? drawTable(doc, table, y)
        : drawBlock(doc, table.empty, MARGIN, y, doc.page.width - MARGIN * 2, { size: 8.5, weight: 'regular', color: MUTED });
    }

    const { count } = doc.bufferedPageRange();
    const foot = { size: 7, weight: 'regular', color: '#94a3b8' };
    for (let page = 0; page < count; page += 1) {
      doc.switchToPage(page);
      const label = `Page ${page + 1} of ${count}`;
      const footY = doc.page.height - 22;
      drawLine(doc, report.generated, MARGIN, footY, foot);
      drawLine(doc, label, doc.page.width - MARGIN - widthOf(doc, label, foot), footY, foot);
    }
    doc.end();
  });
}
