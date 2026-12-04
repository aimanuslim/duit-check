import { useState } from 'preact/hooks';
import { removeAccount } from '../actions';
import { getIgnored, setIgnored, updateAccount, type Account } from '../db';
import { Header, Sheet, Toast, useAsync, useData } from '../ui';

const KIND = { savings: 'Simpanan', current: 'Semasa', credit_card: 'Kad kredit', investment: 'Pelaburan' } as const;

/** "maybank:credit_card:4664" -> "Maybank kad kredit ·4664" */
const describeKey = (key: string) => {
  const [bank, kind, l4] = key.split(':');
  return `${bank.charAt(0).toUpperCase()}${bank.slice(1)} ${(KIND[kind as keyof typeof KIND] ?? kind).toLowerCase()} ·${l4}`;
};

export function Accounts() {
  const [d, reload] = useData();
  const [ignored, reloadIgnored] = useAsync(getIgnored);
  const [del, setDel] = useState<Account | null>(null);
  const [toast, setToast] = useState('');
  if (!d || !ignored) return null;
  const cards = d.accounts.filter((a) => a.kind === 'credit_card');
  const skipped = ignored.filter((k) => !d.accounts.some((a) => a.id === k));

  return (
    <main>
      <Header title="Akaun & kad 🏦" back="/more" />
      {!d.accounts.length && <p class="muted">Akaun muncul auto lepas import statement.</p>}
      <ul class="list">
        {d.accounts.map((a) => (
          <li key={a.id} class="form">
            <small class="muted">
              {a.bank.toUpperCase()} · {KIND[a.kind]} · ·{a.last4} · {d.txns.filter((t) => t.accountId === a.id).length} transaksi
            </small>
            <input
              value={a.name}
              aria-label="Nama akaun"
              onChange={async (e) => {
                const name = (e.target as HTMLInputElement).value.trim();
                if (name) await updateAccount(a.id, { name });
                reload();
              }}
            />
            {a.kind === 'credit_card' && (
              <label class="field">
                <span>Kad supplementary bawah</span>
                <select
                  value={a.parentId ?? ''}
                  onChange={async (e) => {
                    await updateAccount(a.id, { parentId: (e.target as HTMLSelectElement).value || null });
                    reload();
                  }}
                >
                  <option value="">— (kad utama)</option>
                  {cards
                    .filter((c) => c.id !== a.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <button class="btn small danger-ghost" onClick={() => setDel(a)}>
              Buang akaun ni…
            </button>
          </li>
        ))}
      </ul>

      {skipped.length > 0 && (
        <>
          <h2 class="section">Akaun diabaikan</h2>
          <p class="muted small">Akaun ni di-skip setiap kali import PDF. Pulihkan = dia ditick balik masa import akan datang (data lama x kembali — import semula statement kalau perlu).</p>
          <ul class="list">
            {skipped.map((k) => (
              <li key={k} class="row between">
                <span>{describeKey(k)}</span>
                <button
                  class="btn small ghost"
                  onClick={async () => {
                    await setIgnored(k, false);
                    reloadIgnored();
                    setToast('Akaun dipulihkan');
                  }}
                >
                  Pulihkan
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {del && (
        <DeleteSheet
          account={del}
          txnCount={d.txns.filter((t) => t.accountId === del.id).length}
          onClose={() => setDel(null)}
          onDone={(msg) => {
            setDel(null);
            reload();
            reloadIgnored();
            setToast(msg);
          }}
        />
      )}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </main>
  );
}

function DeleteSheet(props: { account: Account; txnCount: number; onClose: () => void; onDone: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="Buang akaun" onClose={props.onClose}>
      <div class="form">
        <p>
          <b>{props.account.name}</b>
        </p>
        <ul class="small">
          <li>{props.txnCount} transaksi akaun ni dibuang (termasuk ⏳).</li>
          <li>Statement yg cuma ada akaun ni dibuang; statement yg ada akaun lain kekal.</li>
          <li>Import PDF akan datang <b>skip</b> akaun ni (boleh pulihkan kemudian).</li>
          <li>X boleh undo — export backup dulu kalau ragu.</li>
        </ul>
        <button
          class="btn danger block"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await removeAccount(props.account.id);
            props.onDone(`Akaun dibuang · ${r.txns} transaksi, ${r.statements} statement`);
          }}
        >
          {busy ? 'Tengah buang…' : `Buang akaun & ${props.txnCount} transaksi`}
        </button>
        <button class="btn ghost block" onClick={props.onClose}>
          Batal
        </button>
      </div>
    </Sheet>
  );
}
