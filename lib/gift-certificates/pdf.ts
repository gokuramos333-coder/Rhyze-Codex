import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import {
  clip,
  endPath,
  PDFDocument,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  StandardFonts,
} from 'pdf-lib';
import { giftDateLabel } from './dates';

const hex = (color: string) =>
  rgb(
    ...([0, 2, 4].map(
      (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
    ) as [number, number, number]),
  );
const gold = hex('ffd360');
const cream = hex('fff7e8');
const ink = hex('2b201e');
const assets = () =>
  Promise.all([
    readFile(join(process.cwd(), 'public/brand/rhyze-logo-header.png')),
    readFile(
      join(
        process.cwd(),
        'components/holiday-offers/fonts/cormorant-garamond-italic-500.ttf',
      ),
    ),
    readFile(
      join(process.cwd(), 'lib/gift-certificates/assets/DejaVuSans.ttf'),
    ),
  ]);
let artwork: ReturnType<typeof assets> | undefined;

type Certificate = {
  packageName: string;
  recipientName: string;
  classCount: number;
  eventCount: number;
  months: number;
  paidAt: Date;
  claimBy: Date;
  code: string;
  claimUrl: string;
};

export async function createGiftPdf(order: Certificate) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Rhyze Fitness Gift Certificate');
  pdf.setAuthor('Rhyze Fitness');
  pdf.setCreationDate(order.paidAt);
  pdf.registerFontkit(fontkit);
  const [logoBytes, titleBytes, nameBytes] = await (artwork ??= assets().catch(
    (error) => {
      artwork = undefined;
      throw error;
    },
  ));
  const [logo, title, names, body, bold] = await Promise.all([
    pdf.embedPng(logoBytes),
    pdf.embedFont(titleBytes, { subset: true }),
    pdf.embedFont(nameBytes, { subset: true }),
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
  ]);
  const page = pdf.addPage([792, 612]);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 792,
    height: 612,
    color: rgb(1, 1, 1),
  });
  const left = 72;
  const right = 720;
  page.drawRectangle({ x: 34, y: 139, width: 724, height: 440, color: ink });
  page.pushOperators(
    pushGraphicsState(),
    rectangle(34, 139, 724, 440),
    clip(),
    endPath(),
  );
  page.drawCircle({ x: 818, y: 632, size: 238, color: hex('6b371f') });
  for (const radius of [44, 89, 135, 181, 227]) {
    page.drawCircle({
      x: 818,
      y: 632,
      size: radius,
      borderColor: hex('c5894e'),
      borderWidth: 1.3,
    });
  }
  page.pushOperators(popGraphicsState());
  page.drawRectangle({ x: 34, y: 139, width: 724, height: 3, color: gold });
  page.drawImage(logo, {
    x: left,
    y: 501,
    width: 93,
    height: (93 * logo.height) / logo.width,
  });
  const rightLabel = (text: string, y: number, size: number, color = cream) =>
    page.drawText(text, {
      x: right - body.widthOfTextAtSize(text, size),
      y,
      font: body,
      size,
      color,
    });
  rightLabel('Purchased', 545, 11, gold);
  rightLabel(giftDateLabel(order.paidAt), 526, 15);
  page.drawText('Gift Certificate', {
    x: left,
    y: 434,
    font: title,
    size: 77,
    color: gold,
  });
  // Wrap unusually long names at word or grapheme boundaries before underlining each line.
  const nameLines: string[] = [];
  let line = '';
  let size = 25;
  if (
    names.widthOfTextAtSize(order.recipientName, size) >
    2 * (right - left - 48)
  )
    size = 18;
  for (const { segment } of new Intl.Segmenter(undefined, {
    granularity: 'grapheme',
  }).segment(order.recipientName)) {
    if (
      line &&
      names.widthOfTextAtSize(line + segment, size) > right - left - 48
    ) {
      nameLines.push(line.trim());
      line = '';
    }
    line += segment;
  }
  if (line) nameLines.push(line.trim());
  page.drawText('For', { x: left, y: 390, font: body, size: 19, color: cream });
  for (const [index, text] of nameLines.entries()) {
    const y = 390 - index * (size + 3);
    page.drawText(text, { x: left + 42, y, font: names, size, color: cream });
    page.drawLine({
      start: { x: left + 42, y: y - 3 },
      end: { x: left + 42 + names.widthOfTextAtSize(text, size), y: y - 3 },
      thickness: 0.8,
      color: gold,
    });
  }
  page.drawText(order.packageName, {
    x: left,
    y: 312,
    font: bold,
    size: 20,
    color: cream,
  });
  const includes = [
    order.classCount && order.classCount + ' standard classes',
    order.eventCount + ' studio events',
  ]
    .filter(Boolean)
    .join(' + ');
  page.drawText(includes, {
    x: left,
    y: 289,
    font: body,
    size: 15,
    color: cream,
  });
  page.drawText('In Rhythm, We Rise!', {
    x: left,
    y: 244,
    font: title,
    size: 31,
    color: gold,
  });
  page.drawLine({
    start: { x: left, y: 224 },
    end: { x: right, y: 224 },
    thickness: 0.7,
    color: hex('b79054'),
  });
  page.drawText(
    'Claim this package by ' +
      giftDateLabel(order.claimBy) +
      ', one year from purchase.',
    { x: left, y: 203, font: bold, size: 12, color: gold },
  );
  page.drawText(
    'Use your visits within ' +
      order.months +
      ' months after claiming. If unclaimed by the deadline,',
    { x: left, y: 183, font: body, size: 12, color: cream },
  );
  page.drawText('the amount paid remains available as studio credit.', {
    x: left,
    y: 166,
    font: body,
    size: 12,
    color: cream,
  });
  page.drawText('Redeem your gift', {
    x: 48,
    y: 103,
    font: bold,
    size: 19,
    color: ink,
  });
  page.drawText(order.code, { x: 48, y: 76, font: bold, size: 17, color: ink });
  page.drawText(
    'Visit ' + order.claimUrl + ' and sign in or create your account.',
    { x: 48, y: 52, font: body, size: 11, color: ink },
  );
  page.drawText(
    'Use the cell number associated with your gift, or ask us at the studio for help.',
    { x: 48, y: 34, font: body, size: 11, color: ink },
  );
  return Buffer.from(await pdf.save());
}
