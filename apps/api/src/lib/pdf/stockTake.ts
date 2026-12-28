import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import { encodeBarcode } from '../barcodeBars.js';
import { formatPence } from '../money.js';
import type { StockTakeLine, StockTakeSection } from '../stockTake.js';

/**
 * The Stock Take sheet: A4 upright, one row per product or variation, with a barcode a scanner can
 * read off the paper and an empty box to write in. Same plain pdfkit approach as logReport.ts.
 *
 * Between rows there are only horizontal lines and nothing is drawn beside a barcode: a vertical
 * line there would sit in the blank edge a scanner needs and stop it reading.
 */

export interface StockTakeSheet {
  filename: string;
  shopName: string;
  title: string;
  /** What the sheet was narrowed to, one line each. Empty = the whole shop. */
  filters: string[];
  sections: StockTakeSection[];
}

const INK = '#141414';
const MUTED = '#6b6660';
const LINE = '#d9d4cc';
const BOX = '#8a847c';
const BAND = '#f1eee9';
const RED = '#e8250c';

const MARGIN = 28;
const PAD = 4;
/** Points; they add up to the 539 an A4 page leaves between the margins. */
const COLUMNS = [
  { header: 'Product', width: 172, align: 'left' },
  { header: 'Barcode', width: 152, align: 'center' },
  { header: 'Stock', width: 40, align: 'right' },
  { header: 'Price', width: 54, align: 'right' },
  { header: 'Remarks', width: 121, align: 'left' },
] as const;

const BAR_HEIGHT = 20;
/** One bar unit: 1pt is a shade over full size for a shop barcode. */
const UNIT = 1;
/** Bars thinner than 0.19mm read unreliably, so none are drawn (the labels use the same limit). */
const MIN_UNIT = 0.54;

/**
 * The PDF's built-in font covers Western European text. Anything else is swapped for its nearest
 * plain character, or left out, rather than printing as nonsense.
 */
function plain(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\u2032\u02BC]/g, "'")
    .replace(/[\u2033\u02BA]/g, '"')
    .replace(/[\u2010\u2011\u2212]/g, '-')
    .replace(/[\u00A0\u2000-\u200A\u202F]/g, ' ')
    .replace(
      /[^\u0020-\u007E\u00A1-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u203A\u20AC\u2122]/g,
      '',
    )
    .replace(/ {2,}/g, ' ')
    .trim();
}

export async function sendStockTake(res: Response, sheet: StockTakeSheet): Promise<void> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: plain(`${sheet.title}: ${sheet.shopName}`), Author: plain(sheet.shopName) },
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${sheet.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res);

  const usable = doc.page.width - MARGIN * 2;
  const bottom = doc.page.height - MARGIN - 14;
  const xs: number[] = [];
  COLUMNS.reduce((x, c) => (xs.push(x), x + c.width), MARGIN);

  const made = new Date().toLocaleString('en-GB', {
    timeZone: 'Europe/London',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const lineCount = sheet.sections.reduce((n, s) => n + s.lines.length, 0);
  const units = sheet.sections.reduce(
    (n, s) => n + s.lines.reduce((m, line) => m + line.stockQty, 0),
    0,
  );

  // First page only: whose stock, what it was narrowed to, and when it was true.
  let y = MARGIN;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(RED);
  doc.text(plain(sheet.shopName).toUpperCase(), MARGIN, y, { width: usable });
  y = doc.y + 3;
  doc.fontSize(18).fillColor(INK).text(plain(sheet.title), MARGIN, y, { width: usable });
  y = doc.y + 3;
  doc.font('Helvetica-Bold').fontSize(10);
  for (const filter of sheet.filters) {
    doc.text(plain(filter), MARGIN, y, { width: usable });
    y = doc.y + 2;
  }
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  const count = (n: number) => n.toLocaleString('en-GB');
  doc.text(
    `${count(lineCount)} ${lineCount === 1 ? 'line' : 'lines'}, ${count(units)} in stock. Stock and prices as at ${made}.`,
    MARGIN,
    y,
    { width: usable },
  );
  y = doc.y + 10;

  const rule = (colour: string, width: number) =>
    doc
      .moveTo(MARGIN, y)
      .lineTo(MARGIN + usable, y)
      .strokeColor(colour)
      .lineWidth(width)
      .stroke();

  const drawColumnHeads = () => {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(MUTED);
    COLUMNS.forEach((c, i) =>
      doc.text(c.header.toUpperCase(), xs[i]! + PAD, y, {
        width: c.width - PAD * 2,
        align: c.align,
        lineBreak: false,
      }),
    );
    y += 12;
    rule(INK, 0.8);
  };

  const categoryHeight = (label: string) => {
    doc.font('Helvetica-Bold').fontSize(9);
    return doc.heightOfString(label, { width: usable - PAD * 2 }) + 7;
  };
  const drawCategory = (label: string) => {
    const height = categoryHeight(label);
    doc.rect(MARGIN, y, usable, height).fillColor(BAND).fill();
    doc.fillColor(INK).text(label, MARGIN + PAD, y + 4, { width: usable - PAD * 2 });
    y += height;
  };

  const newPage = (continuing?: string) => {
    doc.addPage();
    y = MARGIN;
    drawColumnHeads();
    if (continuing) drawCategory(`${continuing} (continued)`);
  };

  const measure = (line: StockTakeLine) => {
    const name = plain(line.name) || 'Unnamed product';
    const width = COLUMNS[0].width - PAD * 2;
    doc.font('Helvetica').fontSize(9);
    const nameHeight = doc.heightOfString(name, { width });
    const imei = line.imei ? `IMEI ${plain(line.imei)}` : null;
    const code = line.barcode ? plain(line.barcode) : '';
    const bars = line.barcode ? encodeBarcode(line.barcode) : null;
    const unit = bars ? Math.min(UNIT, COLUMNS[1].width / bars.totalUnits) : 0;
    const drawn = bars && unit >= MIN_UNIT ? { bars, unit } : null;
    doc.fontSize(8);
    const codeHeight = doc.heightOfString(code || ' ', { width: COLUMNS[1].width - PAD * 2 });
    const barcodeHeight = codeHeight + (drawn ? BAR_HEIGHT + 2 : 0);
    const textHeight = nameHeight + (imei ? 10 : 0);
    return {
      name,
      nameHeight,
      imei,
      code,
      drawn,
      height: Math.max(textHeight + 10, barcodeHeight + 10, 24),
    };
  };

  const drawLine = (line: StockTakeLine, m: ReturnType<typeof measure>) => {
    const top = y + 5;
    doc.font('Helvetica').fontSize(9).fillColor(INK);
    doc.text(m.name, xs[0]! + PAD, top, { width: COLUMNS[0].width - PAD * 2 });
    if (m.imei) {
      doc.fontSize(7.5).fillColor(MUTED);
      doc.text(m.imei, xs[0]! + PAD, top + m.nameHeight + 1, { lineBreak: false });
    }

    let codeTop = top;
    if (m.drawn) {
      const { bars, unit } = m.drawn;
      const start = xs[1]! + (COLUMNS[1].width - bars.totalUnits * unit) / 2;
      for (const bar of bars.bars)
        doc.rect(start + bar.x * unit, top, bar.width * unit, BAR_HEIGHT);
      doc.fillColor('#000000').fill();
      codeTop = top + BAR_HEIGHT + 2;
    }
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(m.code ? INK : MUTED)
      .text(m.code || 'No barcode', xs[1]! + PAD, codeTop, {
        width: COLUMNS[1].width - PAD * 2,
        align: 'center',
      });

    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK);
    doc.text(String(line.stockQty), xs[2]! + PAD, top, {
      width: COLUMNS[2].width - PAD * 2,
      align: 'right',
      lineBreak: false,
    });
    doc.font('Helvetica').fontSize(9);
    doc.text(formatPence(line.pricePence), xs[3], top, {
      width: COLUMNS[3].width - PAD,
      align: 'right',
      lineBreak: false,
    });

    doc
      .rect(xs[4]! + PAD * 2, y + 3, COLUMNS[4].width - PAD * 2, m.height - 6)
      .strokeColor(BOX)
      .lineWidth(0.6)
      .stroke();
    y += m.height;
    rule(LINE, 0.4);
  };

  drawColumnHeads();
  if (lineCount === 0) {
    doc.font('Helvetica').fontSize(9).fillColor(MUTED);
    doc.text('No products match.', MARGIN + PAD, y + 8);
  }

  let done = 0;
  for (const section of sheet.sections) {
    const label = plain(section.category);
    // A heading never sits alone at the foot of a page.
    const first = measure(section.lines[0]!);
    if (y + categoryHeight(label) + first.height > bottom) newPage();
    drawCategory(label);
    for (const line of section.lines) {
      const m = measure(line);
      if (y + m.height > bottom) newPage(label);
      drawLine(line, m);
      done += 1;
      // A whole shop is thousands of lines: let the tills' requests in between batches, and stop if
      // the person has closed the page.
      if (done % 100 === 0) {
        await new Promise((resolve) => setImmediate(resolve));
        if (res.destroyed) return;
      }
    }
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // Writing inside the bottom margin would make pdfkit start a new page; lift it while we do.
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED);
    const footY = doc.page.height - MARGIN - 2;
    doc.text(plain(`${sheet.shopName}: Stock Take, ${made}`), MARGIN, footY, { lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN, footY, {
      width: usable,
      align: 'right',
      lineBreak: false,
    });
    doc.page.margins.bottom = MARGIN;
  }
  doc.end();
}
