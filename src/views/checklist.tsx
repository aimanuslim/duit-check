import { useState } from 'preact/hooks';
import { tickItem } from '../actions';
import type { ChecklistItem } from '../cycle';
import { deleteCommitment, saveCommitment, type Commitment } from '../db';
import { parseInput, rm } from '../money';
import { Header, HelpLink, Sheet, Toast, catLabel, shortDate, type AllData } from '../ui';
import { useCycleData } from './cycle';

export function Checklist() {
  const x = useCycleData();
  const [edit, setEdit] = useState<Commitment | 'new' | null>(null);
  const [amountFor, setAmountFor] = useState<ChecklistItem | null>(null);
  const [toast, setToast] = useState('');
  if (!x.ready) return null;
  const { d, cycle, state, commitments } = x;
  const items = state?.items ?? [];
  const paid = items.filter((i) => i.tick).length;

  const toggle = async (it: ChecklistItem) => {
    if (!cycle) return;
    if (it.tick) await tickItem(cycle, it.id, null);
    else if (it.amountSen === null || it.estimated) return setAmountFor(it);
    else await tickItem(cycle, it.id, it.amountSen);
    x.reload();
  };

  return (
    <main>
      <Header
        title="Checklist"
        back="/cycle"
        action={
          <>
            <button class="btn small primary" onClick={() => setEdit('new')}>
              + Komitmen
            </button>
            <HelpLink section="checklist" />
          </>
        }
      />
      {!cycle && (
        <p class="banner soft">
          Belum ada cycle. <a href="#/cycle">Mula cycle</a> bila gaji masuk, then tick kat sini.
        </p>
      )}
      {cycle && (
        <p class="muted small">
          Cycle {shortDate(cycle.startDate)} · {paid}/{items.length} dah bayar · belum: {rm(state!.unpaidSen)}
        </p>
      )}

      <ul class="list checklist">
        {(cycle ? items : commitments.map((c) => ({ id: c.id, name: c.name, amountSen: c.amountSen, estimated: c.amountSen === null, categoryId: c.categoryId, accountId: c.accountId, fromCard: false, isBill: false, billDate: '', tick: null, matchedTxnId: null }))).map((it) => {
          const com = commitments.find((c) => c.id === it.id);
          return (
            <li key={it.id} class="row gap">
              <label class="check fill">
                <input type="checkbox" checked={!!it.tick} disabled={!cycle} onChange={() => toggle(it)} aria-label={`Dah bayar ${it.name}`} />
                <span class="grow">
                  <span class="row between">
                    <b class={it.tick ? 'done' : ''}>{it.name}</b>
                    <span class="money">{it.tick ? rm(it.tick.amountSen) : it.amountSen === null ? '—' : `${it.estimated ? '~' : ''}${rm(it.amountSen)}`}</span>
                  </span>
                  <small class="muted">
                    {it.isBill ? `Statement ${shortDate(it.billDate)}${it.amountSen === null ? ' · amaun x tahu, isi masa tick' : ''}` : `${d.accMap.get(it.accountId)?.name ?? 'akaun?'} · ${catLabel(d.catMap.get(it.categoryId))}`}
                  </small>
                  {!it.tick && it.estimated && <small class="muted">{it.amountSen === null ? 'Amaun berubah — isi masa tick' : '~ anggaran dari bayaran lepas · isi amaun sebenar masa tick'}</small>}
                  {it.tick && <small class="status">{it.matchedTxnId ? '✅ Dah bayar · nampak dlm transaksi' : `✅ Dah tick ${it.fromCard ? '(masuk bil kad)' : '(transaksi belum masuk)'}`}</small>}
                </span>
              </label>
              {com && (
                <button class="icon-btn" aria-label={`Edit ${it.name}`} onClick={() => setEdit(com)}>
                  ✎
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!items.length && !commitments.length && <p class="muted small">Tambah komitmen bulanan kau: sewa, PTPTN, ASB, takaful, duit mak ayah… Bil kad muncul auto dari statement.</p>}

      {edit && <CommitmentSheet d={d} com={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={(m) => (setEdit(null), x.reload(), setToast(m))} />}
      {amountFor && cycle && (
        <AmountSheet
          item={amountFor}
          onClose={() => setAmountFor(null)}
          onSave={async (sen) => {
            await tickItem(cycle, amountFor.id, sen);
            setAmountFor(null);
            x.reload();
          }}
        />
      )}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </main>
  );
}

const val = (e: Event) => (e.target as HTMLInputElement).value;

function CommitmentSheet(props: { d: AllData; com: Commitment | null; onClose: () => void; onDone: (m: string) => void }) {
  const c = props.com;
  const [name, setName] = useState(c?.name ?? '');
  const [amount, setAmount] = useState(c?.amountSen ? String(c.amountSen / 100) : '');
  const [cat, setCat] = useState(c?.categoryId ?? '');
  const [acc, setAcc] = useState(c?.accountId ?? props.d.accounts.find((a) => a.kind === 'savings' || a.kind === 'current')?.id ?? props.d.accounts[0]?.id ?? '');
  const sen = parseInput(amount);
  return (
    <Sheet title={c ? 'Edit komitmen' : 'Komitmen baru'} onClose={props.onClose}>
      <div class="form">
        <label class="field">
          <span>Nama</span>
          <input value={name} onInput={(e) => setName(val(e))} placeholder="cth Sewa rumah" />
        </label>
        <label class="field">
          <span>Amaun setiap cycle (RM, optional)</span>
          <input inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} placeholder="kosong = berubah2" aria-describedby="amt-help" />
          <small id="amt-help" class="muted">Kosongkan utk bil yg berubah (cth letrik, air). App guna bayaran cycle lepas sebagai anggaran, dan tanya amaun sebenar masa kau tick.</small>
        </label>
        <label class="field">
          <span>Bayar dari</span>
          <select value={acc} onChange={(e) => setAcc(val(e))}>
            {props.d.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label class="field">
          <span>Kategori</span>
          <select value={cat} onChange={(e) => setCat(val(e))}>
            <option value="">— takde —</option>
            {props.d.cats.map((k) => (
              <option key={k.id} value={k.id}>
                {catLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <button
          class="btn primary block"
          disabled={!name.trim() || (amount.trim() !== '' && !(sen > 0)) || !acc}
          onClick={async () => {
            await saveCommitment({ id: c?.id, name, amountSen: amount.trim() === '' ? null : sen, categoryId: cat, accountId: acc });
            props.onDone('Komitmen disimpan');
          }}
        >
          Simpan
        </button>
        {c && (
          <button
            class="btn danger-ghost block"
            onClick={async () => {
              if (!confirm(`Buang "${c.name}" dari checklist?`)) return;
              await deleteCommitment(c.id);
              props.onDone('Komitmen dibuang');
            }}
          >
            Buang
          </button>
        )}
      </div>
    </Sheet>
  );
}

function AmountSheet(props: { item: ChecklistItem; onClose: () => void; onSave: (sen: number) => void }) {
  const [amount, setAmount] = useState(props.item.amountSen ? String(props.item.amountSen / 100) : '');
  const sen = parseInput(amount);
  return (
    <Sheet title={props.item.name} onClose={props.onClose}>
      <div class="form">
        <label class="field">
          <span>Berapa kau bayar (RM)?</span>
          <input class="big-input" inputMode="decimal" autofocus value={amount} onInput={(e) => setAmount(val(e))} />
        </label>
        <button class="btn primary block" disabled={!(sen > 0)} onClick={() => props.onSave(sen)}>
          Tick dah bayar
        </button>
      </div>
    </Sheet>
  );
}
