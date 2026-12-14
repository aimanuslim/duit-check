import { useState } from 'preact/hooks';
import { quickAdd, setCash, setEnvelope, startCycle, todayIso } from '../actions';
import { cycleState, estimateCash, salaryHint } from '../cycle';
import { listCommitments, listCycles, listStatements, type Cycle } from '../db';
import { fmt, parseInput, rm } from '../money';
import { CategoryPicker, Empty, Header, HelpLink, Money, Sheet, Toast, catLabel, shortDate, useAsync, useData, usePref, type AllData } from '../ui';
import { Icon } from '../icons';

export function useCycleData() {
  const [d, reloadD] = useData();
  const [extra, reloadE] = useAsync(async () => {
    const [statements, commitments, cycles] = await Promise.all([listStatements(), listCommitments(), listCycles()]);
    return { statements, commitments, cycles };
  });
  const reload = () => (reloadD(), reloadE());
  if (!d || !extra) return { ready: false as const, reload };
  const cycle = extra.cycles.at(-1) ?? null;
  const state = cycle ? cycleState(cycle, d.txns, d.accounts, extra.statements, extra.commitments, d.catMap, extra.cycles) : null;
  return { ready: true as const, d, ...extra, cycle, state, reload };
}

type SheetKind = null | 'spend' | 'income' | 'cash' | 'start' | { envelope: string };

export function CyclePage() {
  const x = useCycleData();
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [toast, setToast] = useState('');
  if (!x.ready) return null;
  const { d, cycle, state } = x;
  const hint = salaryHint(d.txns, d.catMap, todayIso());
  const newSalary = hint && (!cycle || hint.date > cycle.startDate) ? hint : null;
  const done = (msg: string) => {
    setSheet(null);
    x.reload();
    if (msg) setToast(msg);
  };

  return (
    <main>
      <Header title="Cycle gaji" action={<HelpLink section="cycle" />} />
      {newSalary && (
        <button class="banner soft block" onClick={() => setSheet('start')}>
          <Icon name="briefcase" /> Gaji {rm(newSalary.amountSen)} masuk {shortDate(newSalary.date)}. Mula cycle baru?
        </button>
      )}

      {!cycle || !state ? (
        <Empty>
          <p>Cycle = gaji ke gaji. Mula bila gaji masuk: isi baki akaun sekarang, then app kira berapa kau boleh belanja sampai gaji depan.</p>
          <button class="btn primary" onClick={() => setSheet('start')}>
            Gaji dah masuk — mula cycle
          </button>
        </Empty>
      ) : (
        <>
          <section class="card hero-free" aria-labelledby="free-h">
            <small id="free-h" class="muted">
              Boleh belanja bebas
            </small>
            <strong class={state.freeSen < 0 ? 'neg' : ''}>{rm(state.freeSen)}</strong>
            <small class="muted">Kalau x belanja apa2 lagi, ni yg tinggal bawa ke cycle depan.</small>
          </section>

          <div class="row gap">
            <button class="btn primary grow-btn" onClick={() => setSheet('spend')}>
              + Belanja
            </button>
            <button class="btn ghost" onClick={() => setSheet('income')}>
              + Duit masuk
            </button>
          </div>

          <ul class="list waterfall" aria-label="Macam mana dikira">
            <li class="row between">
              <span>
                Cash sekarang
                <br />
                <small class="muted">sejak baki sebenar {shortDate(state.anchorDate)}</small>
              </span>
              <span class="row gap">
                <Money sen={state.cashSen} plain />
                <button class="btn small ghost" onClick={() => setSheet('cash')}>
                  Set baki
                </button>
              </span>
            </li>
            <li class="row between">
              <span>
                − Bil kad cycle depan
                <br />
                <small class="muted">belanja kad lepas statement terakhir</small>
              </span>
              <span class="money">{rm(-state.nextBillSen)}</span>
            </li>
            <li class="row between tap" onClick={() => (location.hash = '/checklist')}>
              <span>
                − Komitmen belum bayar
                <br />
                <small class="muted">
                  {state.items.filter((i) => i.tick || i.coveredBy).length}/{state.items.length} dah tick · buka checklist ›
                </small>
                {state.items.some((i) => !i.tick && i.amountSen === null) && (
                  <>
                    <br />
                    <small class="warn">{state.items.filter((i) => !i.tick && i.amountSen === null).length} komitmen amaun x tahu — x dikira</small>
                  </>
                )}
              </span>
              <span class="money">{rm(-state.unpaidSen)}</span>
            </li>
            <li class="row between">
              <span>
                − Baki sampul bajet
                <br />
                <small class="muted">duit yg dah "dikhaskan"</small>
              </span>
              <span class="money">{rm(-state.reservedSen)}</span>
            </li>
            <li class="row between total">
              <b>= Boleh belanja bebas</b>
              <b class="money">{rm(state.freeSen)}</b>
            </li>
          </ul>

          {state.endingInstallments.map((e) => (
            <p key={e.name} class="banner soft">
              <Icon name="confetti" class="brand" /> Ansuran {e.name} habis cycle ni → {rm(e.amountSen)}/bulan lepas mulai cycle depan.
            </p>
          ))}

          <div class="row between">
            <h2 class="section">Sampul bajet</h2>
            <button class="btn small ghost" onClick={() => setSheet({ envelope: '' })}>
              + Sampul
            </button>
          </div>
          {!state.envelopes.length && <p class="muted small">Takde sampul lagi. Buat utk benda yg kau nak hadkan, cth Makan RM800.</p>}
          <ul class="list">
            {state.envelopes.map((e) => {
              const c = d.catMap.get(e.categoryId);
              const over = e.spentSen - e.budgetSen;
              const pct = Math.min(100, (Math.max(0, e.spentSen) / Math.max(1, e.budgetSen)) * 100);
              return (
                <li key={e.categoryId} class="tap" onClick={() => setSheet({ envelope: e.categoryId })}>
                  <div class="row between">
                    <span>{catLabel(c)}</span>
                    <span class="money">
                      {fmt(e.spentSen)} / {fmt(e.budgetSen)}
                    </span>
                  </div>
                  <div class="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={`${c?.name ?? ''} dah guna`}>
                    <span class={over > 0 ? 'b-none' : `b-${c?.bucket ?? 'keperluan'}`} style={{ width: `${pct}%` }} />
                  </div>
                  <small class={over > 0 ? 'warn' : 'muted'}>{over > 0 ? (
                      <>
                        <Icon name="warning" /> Lebih {rm(over)}
                      </>
                    ) : (
                      `Tinggal ${rm(e.leftSen)}`
                    )}</small>
                </li>
              );
            })}
          </ul>

          <p class="muted small">
            Cycle mula {shortDate(cycle.startDate)}
            {cycle.salarySen > 0 && ` · gaji ${rm(cycle.salarySen)}`} ·{' '}
            <button class="link-btn" onClick={() => setSheet('start')}>
              mula cycle baru
            </button>
          </p>
        </>
      )}

      {(sheet === 'spend' || sheet === 'income') && <QuickSheet d={d} income={sheet === 'income'} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'cash' && cycle && state && <CashSheet cycle={cycle} current={state.cashSen} onClose={() => setSheet(null)} onDone={done} />}
      {sheet === 'start' && <StartSheet d={d} hint={newSalary} onClose={() => setSheet(null)} onDone={done} />}
      {sheet && typeof sheet === 'object' && cycle && <EnvelopeSheet d={d} cycle={cycle} categoryId={sheet.envelope} onClose={() => setSheet(null)} onDone={done} />}
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </main>
  );
}

const val = (e: Event) => (e.target as HTMLInputElement).value;

function QuickSheet(props: { d: AllData; income: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const { d, income } = props;
  const [lastAcc, setLastAcc] = usePref('quickAcc', '');
  const [amount, setAmount] = useState('');
  const [cat, setCat] = useState('');
  const [acc, setAcc] = useState(d.accounts.some((a) => a.id === lastAcc) ? lastAcc : (d.accounts[0]?.id ?? ''));
  const [date, setDate] = useState(todayIso());
  const [merchant, setMerchant] = useState('');
  const sen = parseInput(amount);
  const ok = sen > 0 && acc;
  const cats = d.cats.filter((c) => (income ? c.bucket === 'pendapatan' : c.bucket !== 'pendapatan'));
  const save = async () => {
    await quickAdd({ amountSen: income ? sen : -sen, categoryId: cat, accountId: acc, date, merchant });
    setLastAcc(acc);
    props.onDone(`${income ? 'Duit masuk' : 'Belanja'} ${rm(sen)} disimpan (sementara)`);
  };
  return (
    <Sheet title={income ? 'Duit masuk' : 'Belanja'} onClose={props.onClose}>
      <div class="form">
        <label class="field">
          <span>Amaun (RM)</span>
          <input class="big-input" inputMode="decimal" autofocus value={amount} onInput={(e) => setAmount(val(e))} placeholder="0.00" />
        </label>
        <label class="field">
          <span>Akaun / kad</span>
          <select value={acc} onChange={(e) => setAcc(val(e))}>
            {d.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <p class="muted small">Kategori (optional — kosong = ikut rule):</p>
        <CategoryPicker cats={cats} value={cat} onPick={(id) => setCat(id === cat ? '' : id)} />
        <div class="row gap">
          <label class="field grow">
            <span>Tarikh</span>
            <input type="date" value={date} onInput={(e) => setDate(val(e))} />
          </label>
          <label class="field grow">
            <span>Nota / kedai</span>
            <input value={merchant} onInput={(e) => setMerchant(val(e))} placeholder="optional" />
          </label>
        </div>
        <button class="btn primary block" disabled={!ok} onClick={save}>
          Simpan {sen > 0 ? rm(sen) : ''}
        </button>
        <p class="muted small">Disimpan sebagai ⏳ sementara — diganti auto bila statement diimport.</p>
      </div>
    </Sheet>
  );
}

function CashSheet(props: { cycle: Cycle; current: number; onClose: () => void; onDone: (m: string) => void }) {
  const [amount, setAmount] = useState(String(props.current / 100));
  const sen = parseInput(amount);
  return (
    <Sheet title="Set baki sebenar" onClose={props.onClose}>
      <div class="form">
        <p class="small">Buka MAE / M2U, tengok baki semua akaun simpanan/semasa, isi jumlah. App kira dari sini balik — beza dgn kiraan app ditunjuk.</p>
        <label class="field">
          <span>Baki sebenar sekarang (RM)</span>
          <input class="big-input" inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} />
        </label>
        {!Number.isNaN(sen) && sen !== props.current && (
          <p class="small muted">
            App kira {rm(props.current)} · beza {rm(sen - props.current)}
          </p>
        )}
        <button
          class="btn primary block"
          disabled={Number.isNaN(sen)}
          onClick={async () => {
            await setCash(props.cycle, sen);
            props.onDone('Baki dikemaskini');
          }}
        >
          Simpan baki
        </button>
      </div>
    </Sheet>
  );
}

function StartSheet(props: { d: AllData; hint: { date: string; amountSen: number } | null; onClose: () => void; onDone: (m: string) => void }) {
  const est = estimateCash(props.d.txns, props.d.accounts);
  const [date, setDate] = useState(props.hint?.date ?? todayIso());
  const [salary, setSalary] = useState(props.hint ? String(props.hint.amountSen / 100) : '');
  const [cash, setCashText] = useState(est !== null ? String(est / 100) : '');
  const cashSen = parseInput(cash);
  return (
    <Sheet title="Mula cycle baru" onClose={props.onClose}>
      <div class="form">
        <label class="field">
          <span>Tarikh gaji masuk</span>
          <input type="date" value={date} onInput={(e) => setDate(val(e))} />
        </label>
        <label class="field">
          <span>Gaji (RM, optional — utk rekod)</span>
          <input inputMode="decimal" value={salary} onInput={(e) => setSalary(val(e))} />
        </label>
        <label class="field">
          <span>Baki akaun simpanan/semasa sekarang (RM)</span>
          <input class="big-input" inputMode="decimal" value={cash} onInput={(e) => setCashText(val(e))} />
          {est !== null && <small class="muted">Anggaran app dari statement + alert: {rm(est)}. Semak dgn MAE.</small>}
        </label>
        <p class="muted small">Sampul bajet dibawa dari cycle lepas. Checklist komitmen mula kosong (belum tick).</p>
        <button
          class="btn primary block"
          disabled={Number.isNaN(cashSen) || !date}
          onClick={async () => {
            const s = parseInput(salary);
            await startCycle({ startDate: date, salarySen: Number.isNaN(s) ? 0 : s, cashSen });
            props.onDone('Cycle baru bermula');
          }}
        >
          Mula cycle
        </button>
      </div>
    </Sheet>
  );
}

function EnvelopeSheet(props: { d: AllData; cycle: Cycle; categoryId: string; onClose: () => void; onDone: (m: string) => void }) {
  const existing = props.cycle.envelopes.find((e) => e.categoryId === props.categoryId);
  const [cat, setCat] = useState(props.categoryId);
  const [amount, setAmount] = useState(existing ? String(existing.budgetSen / 100) : '');
  const sen = parseInput(amount);
  const taken = new Set(props.cycle.envelopes.map((e) => e.categoryId));
  const cats = props.d.cats.filter((c) => (c.bucket === 'keperluan' || c.bucket === 'kehendak') && (c.id === props.categoryId || !taken.has(c.id)));
  return (
    <Sheet title={existing ? 'Edit sampul' : 'Sampul baru'} onClose={props.onClose}>
      <div class="form">
        {!existing && (
          <>
            <p class="muted small">Kategori:</p>
            <CategoryPicker cats={cats} value={cat} onPick={setCat} />
          </>
        )}
        <label class="field">
          <span>Bajet {existing ? catLabel(props.d.catMap.get(cat)) : ''} utk cycle ni (RM)</span>
          <input class="big-input" inputMode="decimal" value={amount} onInput={(e) => setAmount(val(e))} placeholder="cth 800" />
        </label>
        <button
          class="btn primary block"
          disabled={!cat || !(sen > 0)}
          onClick={async () => {
            await setEnvelope(props.cycle, cat, sen);
            props.onDone('Sampul disimpan');
          }}
        >
          Simpan
        </button>
        {existing && (
          <button
            class="btn danger-ghost block"
            onClick={async () => {
              await setEnvelope(props.cycle, cat, null);
              props.onDone('Sampul dibuang');
            }}
          >
            Buang sampul
          </button>
        )}
      </div>
    </Sheet>
  );
}
