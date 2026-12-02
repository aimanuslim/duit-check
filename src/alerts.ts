// Parse OCR text of iPhone notification screenshots (Maybank2u push alerts) into provisional txns.
// Pure: no IndexedDB. Tolerant to OCR noise, line breaks and truncation ("…" / "...").
import type { Account } from './db';
import { toSen } from './money';
import { cleanMerchant } from './parse/util';

export interface AlertTxn {
  /** dedupe key: same notification in two screenshots -> same key */
  key: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM (24h) or ''
  amountSen: number; // negative = keluar
  merchant: string;
  kind: 'card' | 'fpx';
  /** what the alert says about the account, e.g. "Visa Ikhwan Petronas Gold" / "4664" */
  cardHint: string;
  last4: string; // may be partial ("466") when truncated, '' if unknown
  /** best guess; '' = you pick */
  accountId: string;
  raw: string;
}

export interface AlertParse {
  items: AlertTxn[];
  /** blocks that look like bank alerts but didn't match a known format */
  unknown: string[];
  /** date the screenshot was taken (from the Shortcut's "Tarikh:" line), or the fallback */
  baseDate: string;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const p2 = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const addDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoOf(new Date(y, m - 1, d + n));
};
const dow = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
};

/** "10:34 AM" -> "10:34", "5:10 PM" -> "17:10" */
function to24(h: string, m: string, ap?: string): string {
  let hh = Number(h) % 12;
  if (!ap) hh = Number(h);
  else if (/p/i.test(ap)) hh += 12;
  return `${p2(hh)}:${m}`;
}

/** Normalise OCR: unify ellipsis/quotes, collapse whitespace, fix "RM 1 35.60"-style gaps. */
export function normalise(text: string): string {
  return text
    .replace(/[‘’ʼ]/g, "'")
    .replace(/…/g, '...')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/RM\s*(\d)/gi, 'RM$1')
    .replace(/(\d)\s*,\s*(\d{3})\b/g, '$1,$2')
    .replace(/(\d)\s*\.\s*(\d{2})\b/g, '$1.$2');
}

/** The Shortcut prepends "Tarikh: 2026-11-28" (screenshot date). */
function readBaseDate(text: string, fallback: string): string {
  const m = /Tarikh\s*:?\s*(\d{4})-(\d{2})-(\d{2})/i.exec(text);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : fallback;
}

/** iOS stamps: "Sat 10:34 AM", "Yesterday 5:10 PM", "10:34 AM" (today), "21/11/2026", "2h ago", "now". */
function resolveStamp(block: string, base: string): { date: string; time: string } | null {
  let m = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\.?\s+(\d{1,2})[:.](\d{2})\s*(AM|PM)?/i.exec(block);
  if (m) {
    const want = DAYS.indexOf(m[1].slice(0, 3).toLowerCase());
    let back = (dow(base) - want + 7) % 7;
    if (back === 0) back = 7; // iOS shows only the time for today
    return { date: addDays(base, -back), time: to24(m[2], m[3], m[4]) };
  }
  m = /\bYesterday\s*,?\s*(\d{1,2})[:.](\d{2})\s*(AM|PM)?/i.exec(block);
  if (m) return { date: addDays(base, -1), time: to24(m[1], m[2], m[3]) };
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/.exec(block);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return { date: `${y}-${p2(Number(m[2]))}-${p2(Number(m[1]))}`, time: '' };
  }
  m = /\b(\d{1,2})[:.](\d{2})\s*(AM|PM)\b/i.exec(block);
  if (m) return { date: base, time: to24(m[1], m[2], m[3]) };
  if (/\b(now|\d+\s*[mh]\s*ago)\b/i.test(block)) return { date: base, time: '' };
  return null;
}

const STOP = /\s+(with your|Did not perform|View your receipt|on \d{1,2} [A-Za-z]{3} \d{4})/i;

function cutMerchant(s: string): string {
  return s.split(STOP)[0].replace(/\.{3}.*$/, '').replace(/[.\s]+$/, '').trim();
}

/** Pick the account an alert belongs to. Last digits beat product words. */
export function guessAccount(kind: AlertTxn['kind'], hint: string, last4: string, accounts: Account[]): string {
  if (kind === 'fpx') {
    const sav = accounts.filter((a) => a.bank === 'maybank' && (a.kind === 'savings' || a.kind === 'current'));
    return sav.length === 1 ? sav[0].id : '';
  }
  const cards = accounts.filter((a) => a.bank === 'maybank' && a.kind === 'credit_card');
  if (last4.length >= 3) {
    const byNum = cards.filter((a) => a.last4.endsWith(last4) || a.last4.startsWith(last4));
    if (byNum.length === 1) return byNum[0].id;
  }
  const words = hint.toUpperCase().split(/\W+/).filter((w) => w.length > 2);
  if (!words.length) return '';
  const scored = cards
    .map((a) => ({ a, n: a.product.toUpperCase().split(/\W+/).filter((w) => words.includes(w)).length }))
    .sort((x, y) => y.n - x.n);
  return scored[0] && scored[0].n >= 2 && (scored.length === 1 || scored[1].n < scored[0].n) ? scored[0].a.id : '';
}

export function parseAlerts(text: string, accounts: Account[], today = isoOf(new Date())): AlertParse {
  const norm = normalise(text);
  const baseDate = readBaseDate(norm, today);
  // One block per notification: each starts at "Maybank2u" (the title). OCR may drop the colon.
  const blocks = norm.split(/(?=Maybank\s?2u\b)/i).map((b) => b.trim()).filter((b) => /RM\d/.test(b));
  const items: AlertTxn[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const flat = block.replace(/\s*\n\s*/g, ' ');
    const card = /You'?ve just spent RM([\d,]+\.\d{2}) at (.+)/i.exec(flat);
    const fpx = /Successful payment of RM([\d,]+\.\d{2}) to (.+?) on (\d{1,2}) ([A-Za-z]{3}) (\d{4})(?: (\d{1,2}):(\d{2}))?/i.exec(flat);
    let it: Omit<AlertTxn, 'key' | 'accountId'> | null = null;

    if (fpx) {
      const mon = MONTHS.indexOf(fpx[4].toLowerCase()) + 1;
      it = {
        date: `${fpx[5]}-${p2(mon)}-${p2(Number(fpx[3]))}`,
        time: fpx[6] ? `${p2(Number(fpx[6]))}:${fpx[7]}` : '',
        amountSen: -toSen(fpx[1]),
        merchant: cleanMerchant(cutMerchant(fpx[2])),
        kind: 'fpx',
        cardHint: '',
        last4: '',
        raw: flat,
      };
    } else if (card) {
      const stamp = resolveStamp(flat, baseDate);
      const rest = card[2];
      const withYour = /with your (.+?)(?: ending (\d{1,4}))?(?:\.{3}|\.|$)/i.exec(rest);
      it = {
        date: stamp?.date ?? baseDate,
        time: stamp?.time ?? '',
        amountSen: -toSen(card[1]),
        // long addresses after the shop name: keep the part before the first comma
        merchant: cleanMerchant(cutMerchant(rest).split(',')[0]).replace(/\s+MY$/, ''),
        kind: 'card',
        cardHint: withYour ? withYour[1].replace(/\s+ending.*$/i, '').trim() : '',
        last4: withYour?.[2] ?? '',
        raw: flat,
      };
    }
    if (!it || Number.isNaN(it.amountSen)) {
      unknown.push(flat);
      continue;
    }
    const key = `${it.date}|${it.time}|${it.amountSen}|${it.merchant.slice(0, 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ ...it, key, accountId: guessAccount(it.kind, it.cardHint, it.last4, accounts) });
  }
  return { items, unknown, baseDate };
}
