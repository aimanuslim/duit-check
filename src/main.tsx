import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { registerSW } from 'virtual:pwa-register';
import { applyRules } from './actions';
import { getLastBackupAt, needsBackupReminder } from './backup';
import { getMeta, seedIfEmpty, setMeta } from './db';
import { useRoute } from './ui';
import { Accounts } from './views/accounts';
import { Categories } from './views/categories';
import { Checklist } from './views/checklist';
import { CyclePage } from './views/cycle';
import { Import } from './views/import';
import { Keywords } from './views/keywords';
import { More } from './views/more';
import { Overview } from './views/overview';
import { Settings } from './views/settings';
import { Txns } from './views/txns';
import { Zakat } from './views/zakat';
import './style.css';
import { Icon, type IconName } from './icons';

let applyUpdate: (() => void) | null = null;
let notifyUpdate: (() => void) | null = null;

function View({ path, query }: { path: string; query: string }) {
  switch (path) {
    case '/txns':
      return <Txns query={query} key={query} />;
    case '/import':
      return <Import />;
    case '/zakat':
      return <Zakat />;
    case '/cycle':
      return <CyclePage />;
    case '/checklist':
      return <Checklist />;
    case '/more':
      return <More />;
    case '/categories':
      return <Categories />;
    case '/keywords':
      return <Keywords />;
    case '/accounts':
      return <Accounts />;
    case '/settings':
      return <Settings />;
    default:
      return <Overview />;
  }
}

const TABS = [
  { path: '/', label: 'Overview', icon: 'chart-bar' as IconName, match: ['/'] },
  // Max 5 tabs (ui-ux-pro-max bottom-nav-limit): daily Cycle gets a tab, yearly Zakat moves under Lagi.
  { path: '/cycle', label: 'Cycle', icon: 'wallet' as IconName, match: ['/cycle', '/checklist'] },
  { path: '/txns', label: 'Transaksi', icon: 'list-bullets' as IconName, match: ['/txns'] },
  { path: '/import', label: 'Import', icon: 'upload-simple' as IconName, match: ['/import'] },
  { path: '/more', label: 'Lagi', icon: 'dots-three-circle' as IconName, match: ['/more', '/categories', '/keywords', '/accounts', '/settings', '/zakat'] },
];

function App() {
  const route = useRoute();
  const [path, query = ''] = route.split('?');
  const [update, setUpdate] = useState(() => !!applyUpdate);
  const [remind, setRemind] = useState(false);

  useEffect(() => {
    notifyUpdate = () => setUpdate(true);
    getLastBackupAt().then((t) => setRemind(needsBackupReminder(t)));
  }, []);
  useEffect(() => window.scrollTo(0, 0), [path]);

  return (
    <div class="app">
      {/* Never reload mid-import; the banner waits for another screen. */}
      {update && path !== '/import' && (
        <div class="banner">
          Ada update baru.
          <button class="btn small primary" onClick={() => applyUpdate?.()}>
            Reload
          </button>
        </div>
      )}
      {remind && path === '/' && (
        <div class="banner soft">
          <span>Backup la data kau — dia duduk dalam phone ni je.</span>
          <a class="btn small ghost" href="#/settings" onClick={() => setRemind(false)}>
            Backup
          </a>
          <button class="icon-btn" aria-label="Tutup" onClick={() => setRemind(false)}>
            <Icon name="x" />
          </button>
        </div>
      )}
      <View path={path} query={query} />
      <nav class="tabs">
        {TABS.map((tab) => (
          <a key={tab.path} href={`#${tab.path}`} class={tab.match.includes(path) ? 'on' : ''}>
            <Icon name={tab.icon} />
            {tab.label}
          </a>
        ))}
      </nav>
    </div>
  );
}

async function boot() {
  await seedIfEmpty();
  // v4 narrowed the Shopee/Setel rules: recategorise once so old rule hits are undone.
  if ((await getMeta('rulesV4')) === undefined) {
    await applyRules();
    await setMeta('rulesV4', true);
  }
  render(<App />, document.getElementById('app')!);
  if ((await getMeta('persistRequested')) === undefined) await setMeta('persistRequested', (await navigator.storage?.persist?.()) ?? false);
}

const updateSW = registerSW({
  onNeedRefresh() {
    applyUpdate = () => updateSW(true);
    notifyUpdate?.();
  },
});

void boot();
