// Parse OCR text of a MAE "Transaction History" screenshot (one account) into provisional txns.
// Pure: no IndexedDB. iOS OCR may order the two columns (description | amount) differently,
// so three layouts are handled: amount after its lines, amount on the first line, amounts at the end.
import type { Account, Txn } from './db';
import { toSen } from './money';
import { cleanMerchant } from './parse/util';

export interface AlertTxn {
  /** dedupe key: same row in two screenshots -> same key */
  key: string;
  date: string; // YYYY-MM-DD
  /** true when the row sat above the first date header and the date had to be inferred */
  dateGuessed: boolean;
  amountSen: number; // negative = keluar
  merchant: string;
  description: string;
}

export interface AlertParse {
  items: AlertTxn[];
  /** description lines that never got an amount (OCR missed a column) */
  unknown: string[];
  baseDate: string;
  /** best default account for this screenshot */
  accountId: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const p2 = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const addDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoOf(new Date(y, m - 1, d + n));
};

/** Normalise OCR: unify quotes/dashes, collapse spaces, fix "RM 1 ,234 . 50"-style gaps. */
export function normalise(text: string): string {
  return text
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[−–—]/g, '-')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/RM\s*(\d)/gi, 'RM$1')
    .replace(/(\d)\s*,\s*(\d{3})\b/g, '$1,$2')
    .replace(/(\d)\s*\.\s*(\d{2})\b/g, '$1.$2')
    .replace(/^0O /gm, '00 ')
    .replace(/(\S)(-RM\d)/g, '$1 $2');
}

const AMOUNT = /([+-])?\s*RM\s?([\d,]+\.\d{2})\s*$/i;
/** Status bar, screen chrome and the Shortcut's date line. */
const NOISE = /^(transactions?( x)?|tarikh\s*:.*|\d{1,2}[:.]\d{2}( ?[AP]M)?|[45]G|LTE|\d{1,3}%?|[x×]|filter|[^A-Za-z0-9]+)$/i;
const TITLE = /^transaction history\b/i;

function header(line: string, base: string): string | null {
  if (/^today$/i.test(line)) return base;
  if (/^yesterday$/i.test(line)) return addDays(base, -1);
  const m = /^(?:[A-Za-z]{3},?\s+)?(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(line);
  if (m) {
    const mon = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (mon) return `${m[3]}-${p2(mon)}-${p2(Number(m[1]))}`;
  }
  return null;
}

/** Each new MAE row starts with one of these; used when OCR puts all amounts at the end of a day. */
const ROW_START = /^(MBB CT|DUITNOW|IBG|FPX|JOMPAY|IBFT|INSTANT|TRANSFER|PAYMENT|CASH|ATM|POS|SALARY|PROFIT|00 |\d{10,}\b)/i;

/** "MBB CT ALI BIN ABU * nov26" -> "ALI BIN ABU"; "2612… P2633… * MAJLIS AMANAH" -> "MAJLIS AMANAH" */
export function merchantOf(desc: string, firstLine = desc): string {
  // OCR sometimes drops the "*" that ends the name onto its own line: then the name is the first line.
  const src = desc.includes('*') ? desc : firstLine;
  const parts = src
    .replace(/^(MBB CT|DUITNOW QR|DUITNOW|IBG|FPX|JOMPAY|IBFT)\s+/i, '')
    .split('*')
    .map((p) =>
      p
        .split(/\s+/)
        .filter((w) => !/\d{6,}/.test(w) && !/^(X{4}-?)+X*$/i.test(w) && !/^0+$/.test(w) && !/^QR\d+$/i.test(w))
        .join(' ')
        .trim(),
    )
    .filter((p) => /[A-Za-z]{3}/.test(p));
  return cleanMerchant(parts[0] ?? desc);
}

interface Row {
  lines: string[];
  amountSen: number | null;
}

/**
 * Turn one day's lines into rows, whatever order OCR gave the two columns in.
 * Every amount is one row. The amount sits around the middle of its row, so the lines between two
 * amounts are split where a new row starts (MBB CT, DUITNOW, 00, long ref…); lines before that
 * continue the previous row. Special case: all amounts after all descriptions (column-by-column OCR).
 */
function rowsOf(lines: string[]): { rows: Row[]; unknown: string[] } {
  const toks = lines.map((l) => {
    const m = AMOUNT.exec(l);
    if (!m) return { text: l, amt: null as number | null };
    return { text: l.slice(0, m.index).trim(), amt: toSen(m[2]) * (m[1] === '-' ? -1 : 1) };
  });
  const anchors = toks.map((t, i) => (t.amt !== null ? i : -1)).filter((i) => i >= 0);
  if (!anchors.length) return { rows: [], unknown: lines };

  const first = anchors[0];
  if (anchors.length > 1 && anchors.every((a, k) => a === first + k) && anchors.at(-1) === toks.length - 1 && first > 0) {
    const blocks: string[][] = [];
    for (const t of toks.slice(0, first)) {
      if (!blocks.length || ROW_START.test(t.text)) blocks.push([t.text]);
      else blocks[blocks.length - 1].push(t.text);
    }
    if (blocks.length === anchors.length) return { rows: blocks.map((b, k) => ({ lines: b, amountSen: toks[anchors[k]].amt })), unknown: [] };
    return { rows: [], unknown: lines };
  }

  const rows: Row[] = anchors.map((a) => ({ lines: toks[a].text ? [toks[a].text] : [], amountSen: toks[a].amt }));
  rows[0].lines.unshift(...toks.slice(0, first).map((t) => t.text));
  for (let k = 0; k < anchors.length; k++) {
    const gap = toks.slice(anchors[k] + 1, k + 1 < anchors.length ? anchors[k + 1] : toks.length).map((t) => t.text);
    if (k + 1 >= anchors.length) {
      rows[k].lines.push(...gap);
      continue;
    }
    const nextInline = !!toks[anchors[k + 1]].text;
    let j = gap.findIndex((l) => ROW_START.test(l));
    if (j < 0) j = nextInline ? gap.length : 0; // no marker: before an inline amount = continuation; before a bare amount = next row
    rows[k].lines.push(...gap.slice(0, j));
    rows[k + 1].lines.unshift(...gap.slice(j));
  }
  return { rows, unknown: [] };
}

const defaultAccount = (accounts: Account[]) =>
  accounts.find((a) => a.bank === 'maybank' && (a.kind === 'savings' || a.kind === 'current'))?.id ?? accounts.find((a) => a.bank === 'maybank')?.id ?? '';

export function parseAlerts(text: string, accounts: Account[], today = isoOf(new Date())): AlertParse {
  const norm = normalise(text);
  const baseDate = /Tarikh\s*:?\s*(\d{4}-\d{2}-\d{2})/i.exec(norm)?.[1] ?? today;
  const all = norm.split('\n').map((l) => l.trim()).filter(Boolean);
  // Several screenshots in one paste: each starts at the "Transaction History" title. Parse each on its
  // own, then union by key, so overlapping screenshots don't double rows.
  const sections: string[][] = [];
  for (const l of all) {
    if (TITLE.test(l)) sections.push([]);
    else if (sections.length) sections[sections.length - 1].push(l);
  }
  if (!sections.length) sections.push(all);

  const byKey = new Map<string, AlertTxn>();
  const unknown: string[] = [];
  for (const sec of sections) {
    const r = parseSection(sec.filter((l) => !NOISE.test(l)), baseDate);
    unknown.push(...r.unknown);
    for (const it of r.items) if (!byKey.has(it.key)) byKey.set(it.key, it);
  }
  // A row with a guessed date (top of a scrolled screenshot) that another screenshot shows under a real
  // header is the same row: keep the real one.
  const sure = [...byKey.values()].filter((i) => !i.dateGuessed);
  for (const [k, it] of byKey) if (it.dateGuessed && sure.some((x) => x.amountSen === it.amountSen && x.merchant === it.merchant)) byKey.delete(k);
  const items = [...byKey.values()].sort((a, b) => b.date.localeCompare(a.date));
  return { items, unknown, baseDate, accountId: defaultAccount(accounts) };
}

function parseSection(lines: string[], baseDate: string): { items: AlertTxn[]; unknown: string[] } {
  // Group by date header. Rows above the first header: "Today" if the first header is Yesterday,
  // otherwise the day after it (a guess, flagged so you can check).
  const groups: Array<{ date: string; guessed: boolean; lines: string[] }> = [];
  let pending: string[] = [];
  for (const l of lines) {
    const h = header(l, baseDate);
    if (h) {
      if (!groups.length && pending.length) groups.push({ date: h === addDays(baseDate, -1) ? baseDate : addDays(h, 1), guessed: h !== addDays(baseDate, -1), lines: pending });
      groups.push({ date: h, guessed: false, lines: [] });
      pending = [];
    } else if (groups.length) groups[groups.length - 1].lines.push(l);
    else pending.push(l);
  }
  if (!groups.length && pending.length) groups.push({ date: baseDate, guessed: true, lines: pending });

  const items: AlertTxn[] = [];
  const unknown: string[] = [];
  const seen = new Map<string, number>();
  for (const g of groups) {
    const r = rowsOf(g.lines);
    unknown.push(...r.unknown);
    for (const row of r.rows) {
      const description = row.lines.join(' ').replace(/\s+/g, ' ').trim();
      if (row.amountSen === null || !description) {
        if (description) unknown.push(description);
        continue;
      }
      const merchant = merchantOf(description, row.lines[0]);
      // identical rows on the same day (2 kopi RM5) stay separate within one screenshot
      const base = `${g.date}|${row.amountSen}|${merchant.slice(0, 12)}`;
      const k = (seen.get(base) ?? 0) + 1;
      seen.set(base, k);
      items.push({ key: `${base}|${k}`, date: g.date, dateGuessed: g.guessed, amountSen: row.amountSen, merchant, description });
    }
  }
  return { items, unknown };
}

/** Rows already covered by an imported statement (same account + amount, within a day). */
export function alreadyInStatement(a: Pick<AlertTxn, 'date' | 'amountSen'>, accountId: string, txns: Txn[]): boolean {
  const day = 86_400_000;
  return txns.some((t) => t.statementId !== 'alert' && t.accountId === accountId && t.amountSen === a.amountSen && Math.abs(Date.parse(t.date) - Date.parse(a.date)) <= day);
}
