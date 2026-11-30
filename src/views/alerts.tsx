import { useState } from 'preact/hooks';
import { saveAlerts, undoAlerts } from '../actions';
import { parseAlerts, type AlertParse, type AlertTxn } from '../alerts';
import { ALERT_STATEMENT, isPending } from '../db';
import { rm } from '../money';
import { Toast, shortDate, useData } from '../ui';

interface Row extends AlertTxn {
  on: boolean;
  dup: boolean;
}

/** Paste OCR text from the iOS Shortcut -> review -> save as provisional (⏳) txns. */
export function AlertImport() {
  const [d, reload] = useData();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [unknown, setUnknown] = useState<string[]>([]);
  const [base, setBase] = useState('');
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<{ text: string; undo?: string[] } | null>(null);
  if (!d) return null;

  const cards = d.accounts;
  const saved = new Set(d.txns.filter(isPending).map((t) => t.id));
  const pendingCount = saved.size;

  const read = (src: string) => {
    setErr('');
    const r: AlertParse = parseAlerts(src, d.accounts);
    setBase(r.baseDate);
    setUnknown(r.unknown);
    const list = r.items.map((i) => {
      const dup = saved.has(`${ALERT_STATEMENT}:${i.key}`);
      return { ...i, dup, on: !dup && !!i.accountId };
    });
    setRows(list);
    if (!list.length && !r.unknown.length) setErr('Takde alert Maybank2u dalam teks ni. Pastikan Shortcut copy teks dari screenshot notification.');
  };

  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setText(t);
      read(t);
    } catch {
      setErr('Browser x bagi baca clipboard. Tekan lama dalam kotak bawah → Paste, then tekan "Baca".');
    }
  };

  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const chosen = rows?.filter((r) => r.on && r.accountId && !r.dup) ?? [];
  const missing = rows?.filter((r) => !r.dup && !r.accountId).length ?? 0;

  const save = async () => {
    const ids = await saveAlerts(chosen);
    setRows(null);
    setText('');
    reload();
    setToast({ text: `⏳ ${ids.length} transaksi sementara disimpan`, undo: ids });
  };

  if (!cards.length)
    return (
      <div class="card">
        <p>Import sekurang-kurangnya satu statement PDF dulu (Savers + kad), supaya app kenal akaun kau sebelum baca alert.</p>
      </div>
    );

  return (
    <>
      <div class="card form">
        <p class="small muted">
          Screenshot notification Maybank2u → Share → Shortcut <b>Duit Check alert</b> → buka app → tekan butang bawah. <a href="/panduan.html#alert">Cara setup Shortcut</a>
        </p>
        <button class="btn primary block" onClick={paste}>
          📋 Tampal dari clipboard
        </button>
        <details>
          <summary class="small muted">Atau paste / edit teks sendiri</summary>
          <textarea rows={6} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} aria-label="Teks alert" />
          <button class="btn block" disabled={!text.trim()} onClick={() => read(text)}>
            Baca
          </button>
        </details>
        {err && (
          <p class="warn" role="alert">
            ⚠️ {err}
          </p>
        )}
      </div>

      {pendingCount > 0 && !rows && (
        <a class="banner soft" href="#/txns?src=pending">
          ⏳ {pendingCount} transaksi sementara menunggu statement. Tengok →
        </a>
      )}

      {rows && (
        <div class="card form">
          <div class="row between">
            <h3>{rows.length} alert jumpa</h3>
            <small class="muted">tarikh screenshot {shortDate(base)}</small>
          </div>
          {missing > 0 && (
            <label class="field">
              <span>❓ {missing} alert x nampak kad (terpotong). Set akaun utk semua yg kosong:</span>
              <select
                value=""
                onChange={(e) => {
                  const v = (e.target as HTMLSelectElement).value;
                  setRows((rs) => rs!.map((r) => (!r.dup && !r.accountId ? { ...r, accountId: v, on: true } : r)));
                }}
              >
                <option value="">— pilih —</option>
                {cards.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul class="list alerts">
            {rows.map((r, i) => (
              <li key={r.key} class={r.dup ? 'dim' : ''}>
                <label class="check">
                  <input type="checkbox" checked={r.on && !r.dup} disabled={r.dup || !r.accountId} onChange={(e) => set(i, { on: (e.target as HTMLInputElement).checked })} aria-label={`Simpan ${r.merchant}`} />
                  <span class="grow">
                    <span class="row between">
                      <b>{r.merchant || '(merchant x terbaca)'}</b>
                      <span class="money out">{rm(r.amountSen)}</span>
                    </span>
                    <small class="muted">
                      {shortDate(r.date)}
                      {r.time && ` · ${r.time}`} · {r.kind === 'fpx' ? 'FPX' : `Kad${r.cardHint ? ` ${r.cardHint}` : ''}${r.last4 ? ` ·${r.last4}` : ''}`}
                    </small>
                    <span class="status">{r.dup ? '↺ Dah disimpan sebelum ni' : r.accountId ? '✅ Sedia' : '❓ Pilih akaun'}</span>
                  </span>
                </label>
                {!r.dup && (
                  <select value={r.accountId} onChange={(e) => set(i, { accountId: (e.target as HTMLSelectElement).value, on: true })} aria-label="Akaun">
                    <option value="">❓ Pilih akaun</option>
                    {cards.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
              </li>
            ))}
          </ul>
          {unknown.length > 0 && (
            <details>
              <summary class="small warn">⚠️ {unknown.length} notification x dikenali (format baru / OCR rosak)</summary>
              {unknown.map((u, i) => (
                <p class="small muted raw" key={i}>
                  {u}
                </p>
              ))}
            </details>
          )}
          <button class="btn primary block" disabled={!chosen.length} onClick={save}>
            Simpan {chosen.length} transaksi sementara
          </button>
          <p class="small muted">⏳ Sementara = dikira dalam Overview & Zakat sekarang, dan diganti auto bila statement PDF bulan tu diimport (kategori yg kau set kekal).</p>
        </div>
      )}
      {toast && (
        <Toast
          text={toast.text}
          action={
            toast.undo
              ? {
                  label: 'Undo',
                  run: async () => {
                    await undoAlerts(toast.undo!);
                    reload();
                    setToast({ text: 'Dibatalkan' });
                  },
                }
              : undefined
          }
          onDone={() => setToast(null)}
        />
      )}
    </>
  );
}
