/**
 * Barcodes as bars we draw ourselves, for the server's PDFs (Stock Take).
 *
 * A number that is a real shop barcode (13, 12 or 8 digits with a correct check digit) is drawn as
 * the same symbol the manufacturer prints: EAN-13, UPC-A or EAN-8. Scanners read those all day.
 * Anything else is drawn as Code 39, the same as the shop's own labels
 * (apps/print-agent/src/render/barcode.ts, apps/web/src/lib/barcode.ts).
 *
 * A value that cannot be drawn faithfully returns null and is printed as text only: a barcode that
 * scans back as something else is worse than none.
 */

export interface Bars {
  /** Black bars, in units from the left edge of the symbol's quiet zone. */
  bars: { x: number; width: number }[];
  /** The whole width in units, blank quiet zones included. */
  totalUnits: number;
}

/* ---- EAN / UPC ---------------------------------------------------------- */

/** Left-hand odd-parity digit patterns, 1 = bar. The other two sets are derived from these. */
const EAN_L = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011',
];
const EAN_R = EAN_L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
const EAN_G = EAN_R.map((p) => [...p].reverse().join(''));

/** How the first digit of an EAN-13 is carried: which left-hand digits use the G set. */
const EAN_PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL',
];

/** GS1 mod-10: right for any length, because the weights are counted from the right. */
function hasValidCheckDigit(digits: string): boolean {
  let sum = 0;
  for (let i = digits.length - 2, weight = 3; i >= 0; i -= 1, weight = 4 - weight) {
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

function fromModules(modules: string, quietLeft: number, quietRight: number): Bars {
  const bars: Bars['bars'] = [];
  for (let i = 0; i < modules.length;) {
    let end = i;
    while (end < modules.length && modules[end] === modules[i]) end += 1;
    if (modules[i] === '1') bars.push({ x: quietLeft + i, width: end - i });
    i = end;
  }
  return { bars, totalUnits: quietLeft + modules.length + quietRight };
}

function encodeEan13(digits: string): Bars {
  const parity = EAN_PARITY[Number(digits[0])]!;
  const left = [...digits.slice(1, 7)]
    .map((d, i) => (parity[i] === 'L' ? EAN_L : EAN_G)[Number(d)]!)
    .join('');
  const right = [...digits.slice(7)].map((d) => EAN_R[Number(d)]!).join('');
  return fromModules(`101${left}01010${right}101`, 11, 7);
}

function encodeEan8(digits: string): Bars {
  const left = [...digits.slice(0, 4)].map((d) => EAN_L[Number(d)]!).join('');
  const right = [...digits.slice(4)].map((d) => EAN_R[Number(d)]!).join('');
  return fromModules(`101${left}01010${right}101`, 7, 7);
}

/* ---- Code 39 ------------------------------------------------------------ */

const NARROW = 1;
const WIDE = 2.6;
const CODE39_QUIET = 10;

/** 9 elements per character ('n'/'w'), alternating bar/space, starting on a bar. */
const CODE39: Record<string, string> = {
  '0': 'nnnwwnwnn',
  '1': 'wnnwnnnnw',
  '2': 'nnwwnnnnw',
  '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn',
  '6': 'nnwwwnnnn',
  '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn',
  '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw',
  B: 'nnwnnwnnw',
  C: 'wnwnnwnnn',
  D: 'nnnnwwnnw',
  E: 'wnnnwwnnn',
  F: 'nnwnwwnnn',
  G: 'nnnnnwwnw',
  H: 'wnnnnwwnn',
  I: 'nnwnnwwnn',
  J: 'nnnnwwwnn',
  K: 'wnnnnnnww',
  L: 'nnwnnnnww',
  M: 'wnwnnnnwn',
  N: 'nnnnwnnww',
  O: 'wnnnwnnwn',
  P: 'nnwnwnnwn',
  Q: 'nnnnnnwww',
  R: 'wnnnnnwwn',
  S: 'nnwnnnwwn',
  T: 'nnnnwnwwn',
  U: 'wwnnnnnnw',
  V: 'nwwnnnnnw',
  W: 'wwwnnnnnn',
  X: 'nwnnwnnnw',
  Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw',
  '.': 'wwnnnnwnn',
  ' ': 'nwwnnnwnn',
  '*': 'nwnnwnwnn',
};

function encodeCode39(value: string): Bars | null {
  const upper = value.toUpperCase();
  if (upper.length === 0) return null;
  for (const char of upper) if (char === '*' || CODE39[char] === undefined) return null;
  const bars: Bars['bars'] = [];
  let x = CODE39_QUIET;
  for (const char of `*${upper}*`) {
    [...CODE39[char]!].forEach((element, i) => {
      const width = element === 'w' ? WIDE : NARROW;
      if (i % 2 === 0) bars.push({ x, width });
      x += width;
    });
    x += NARROW; // the gap between characters
  }
  return { bars, totalUnits: x - NARROW + CODE39_QUIET };
}

/** The bars for a stored barcode, or null when it can only be printed as text. */
export function encodeBarcode(value: string): Bars | null {
  if (/^\d+$/.test(value) && hasValidCheckDigit(value)) {
    if (value.length === 13) return encodeEan13(value);
    // A UPC-A is an EAN-13 with a leading 0: exactly what is on the box.
    if (value.length === 12) return encodeEan13(`0${value}`);
    if (value.length === 8) return encodeEan8(value);
  }
  return encodeCode39(value);
}
