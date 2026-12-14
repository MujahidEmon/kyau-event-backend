/**
 * Builds docs/KYAU-Event-Platform-Workflows.pdf from docs/WORKFLOW-REFERENCE.md.
 *
 * Renders the markdown to styled, print-optimised HTML and prints it to PDF with
 * headless Edge/Chrome (no extra npm dependency). Run: node scripts/build-workflow-pdf.mjs
 */
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(process.cwd());
const mdPath = join(root, 'docs', 'WORKFLOW-REFERENCE.md');
const pdfPath = join(root, 'docs', 'KYAU-Event-Platform-Workflows.pdf');

// --- minimal, dependency-free markdown → HTML ------------------------------
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inline(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  return out;
}

function mdToHtml(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let i = 0;
  let listOpen = false;

  const closeList = () => {
    if (listOpen) {
      out.push('</ul>');
      listOpen = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // fenced code
    if (/^```/.test(line)) {
      closeList();
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; // closing fence
      out.push(
        `<pre class="code${lang ? ` lang-${lang}` : ''}"><code>${escapeHtml(buf.join('\n'))}</code></pre>`,
      );
      continue;
    }

    if (/^\s*$/.test(line)) {
      closeList();
      i++;
      continue;
    }

    if (/^\s*---\s*$/.test(line)) {
      closeList();
      out.push('<hr/>');
      i++;
      continue;
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }

    // table
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      closeList();
      const header = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
        i++;
      }
      out.push('<table><thead><tr>');
      for (const th of header) out.push(`<th>${inline(th)}</th>`);
      out.push('</tr></thead><tbody>');
      for (const r of rows) {
        out.push('<tr>');
        for (let c = 0; c < header.length; c++) out.push(`<td>${inline(r[c] ?? '')}</td>`);
        out.push('</tr>');
      }
      out.push('</tbody></table>');
      continue;
    }

    // unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`);
      i++;
      continue;
    }

    // ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      if (!listOpen) {
        out.push('<ul class="ol">');
        listOpen = true;
      }
      out.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ''))}</li>`);
      i++;
      continue;
    }

    // paragraph (join wrapped lines)
    closeList();
    const para = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*\|/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^\s*---\s*$/.test(lines[i])
    ) {
      para.push(lines[i++]);
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  closeList();
  return out.join('\n');
}

// --- styling ---------------------------------------------------------------
const css = `
  @page { size: A4; margin: 18mm 16mm 16mm 16mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    color: #1f2933; font-size: 10.5pt; line-height: 1.55; margin: 0;
  }
  h1 { font-size: 22pt; color: #0b3d6b; margin: 0 0 4px; letter-spacing: -.01em; }
  h2 {
    font-size: 15pt; color: #0b3d6b; margin: 26px 0 10px; padding-bottom: 6px;
    border-bottom: 2px solid #d7e3ef; page-break-after: avoid;
  }
  h3 { font-size: 12pt; color: #14507f; margin: 18px 0 7px; page-break-after: avoid; }
  h4 { font-size: 10.5pt; color: #14507f; margin: 14px 0 5px; page-break-after: avoid; }
  p { margin: 6px 0 9px; }
  strong { color: #0b3d6b; }
  ul { margin: 6px 0 10px; padding-left: 20px; }
  li { margin: 3px 0; }
  ul.ol { list-style: decimal; }
  code {
    font-family: "Cascadia Mono", "Consolas", monospace; font-size: 9pt;
    background: #eef3f8; color: #0b3d6b; padding: 1px 5px; border-radius: 3px;
  }
  pre.code {
    background: #0d1b2a; color: #e6edf3; padding: 12px 14px; border-radius: 6px;
    font-size: 8.6pt; line-height: 1.45; overflow-x: auto; page-break-inside: avoid;
    margin: 8px 0 12px;
  }
  pre.code code { background: none; color: inherit; padding: 0; }
  table {
    width: 100%; border-collapse: collapse; margin: 8px 0 14px;
    font-size: 9.2pt; page-break-inside: avoid;
  }
  th {
    background: #0b3d6b; color: #fff; text-align: left; padding: 7px 9px;
    font-weight: 600; border: 1px solid #0b3d6b;
  }
  td { padding: 6px 9px; border: 1px solid #d7e3ef; vertical-align: top; }
  tbody tr:nth-child(even) td { background: #f5f8fb; }
  hr { border: none; border-top: 1px solid #d7e3ef; margin: 18px 0; }
  h2 + p, h2 + table { page-break-before: avoid; }
`;

const md = readFileSync(mdPath, 'utf8');

// Title page banner from the first H1.
const firstH1 = md.match(/^#\s+(.*)$/m);
const title = firstH1 ? firstH1[1] : 'KYAU Event Platform';

// The cover repeats the title, so drop the leading H1 and its metadata paragraph
// (the "**Backend:** ... **Scope:** ..." block) from the body to avoid duplication.
let bodyMd = md;
if (firstH1) {
  const lines = bodyMd.split(/\r?\n/);
  const h1Index = lines.findIndex((l) => /^#\s+/.test(l));
  if (h1Index !== -1) {
    let j = h1Index + 1;
    // Skip blank lines separating the H1 from its metadata paragraph.
    while (j < lines.length && /^\s*$/.test(lines[j])) j++;
    // Skip the metadata paragraph itself (contiguous non-blank lines).
    while (j < lines.length && !/^\s*$/.test(lines[j])) j++;
    // Skip the following blank line and any leading horizontal rule.
    while (j < lines.length && (/^\s*$/.test(lines[j]) || /^\s*---\s*$/.test(lines[j]))) j++;
    bodyMd = lines.slice(j).join('\n');
  }
}
const bodyHtml = mdToHtml(bodyMd);
const cover = `
  <div class="cover">
    <div class="brand">KHWAJA YUNUS ALI UNIVERSITY</div>
    <div class="brand-sub">Event &amp; Seminar Management Platform</div>
    <h1 class="doc-title">${inline(title)}</h1>
    <div class="meta">
      <div><strong>Backend</strong> · kyau-event-backend</div>
      <div><strong>Stack</strong> · Node.js · Express 5 · PostgreSQL · Prisma</div>
      <div><strong>Verification</strong> · 593 tests passing · 41 suites</div>
      <div><strong>Generated</strong> · ${new Date().toISOString().slice(0, 10)}</div>
    </div>
  </div>
`;
const coverCss = `
  .cover { padding: 60mm 0 0; page-break-after: always; }
  .brand { font-size: 12pt; letter-spacing: .14em; color: #14507f; font-weight: 700; }
  .brand-sub { font-size: 10pt; color: #5b7291; margin-top: 2px; letter-spacing: .04em; }
  .doc-title { font-size: 27pt; margin: 26px 0 18px; line-height: 1.15; }
  .meta { margin-top: 10mm; color: #33475b; font-size: 10.5pt; line-height: 1.9; }
  .meta strong { display: inline-block; min-width: 92px; color: #0b3d6b; }
`;

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${css}${coverCss}</style></head>
<body>${cover}${bodyHtml}</body></html>`;

const tmp = mkdtempSync(join(tmpdir(), 'kyau-pdf-'));
const htmlPath = join(tmp, 'doc.html');
writeFileSync(htmlPath, html, 'utf8');

// `--emit-html <path>` writes the styled HTML only (for visual inspection) and
// exits before invoking a browser.
const emitIdx = process.argv.indexOf('--emit-html');
if (emitIdx !== -1) {
  const target = process.argv[emitIdx + 1] ?? join(root, 'docs', '_workflow-preview.html');
  writeFileSync(target, html, 'utf8');
  console.log(`Wrote ${target}`);
  process.exit(0);
}

const candidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const browser = candidates.find((p) => existsSync(p));
if (!browser) {
  console.error('No Edge/Chrome found to print the PDF.');
  process.exit(1);
}

// A temp user-data-dir avoids clashing with a running browser and keeps this
// headless instance isolated.
const profile = join(tmp, 'profile');
const args = [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${profile}`,
  '--no-pdf-header-footer',
  `--print-to-pdf=${pdfPath}`,
  `file:///${htmlPath.replace(/\\/g, '/')}`,
];

const res = spawnSync(browser, args, { stdio: 'inherit' });
rmSync(tmp, { recursive: true, force: true });

if (res.status !== 0 || !existsSync(pdfPath)) {
  console.error('PDF generation failed.');
  process.exit(1);
}
console.log(`Wrote ${pdfPath}`);
