import { Icon, type IconName } from '../icons';
import { Header } from '../ui';

const LINKS: Array<[string, IconName, string, string]> = [
  ['#/zakat', 'moon', 'Zakat', 'Kira zakat pendapatan setahun / sebulan'],
  ['#/checklist', 'check-square', 'Checklist komitmen', 'Tick bila dah bayar setiap cycle'],
  ['#/categories', 'tag', 'Kategori & rule', 'Buat kategori sendiri, set mana satu keperluan'],
  ['#/keywords', 'magnifying-glass', 'Cari keyword', 'Pilih merchant dari data kau, terus jadikan rule'],
  ['#/accounts', 'bank', 'Akaun & kad', 'Rename, link kad supplementary'],
  ['#/settings', 'floppy-disk', 'Backup & settings', 'Export/import, padam data'],
  ['/panduan.html', 'book-open', 'Buku panduan', 'Cara guna, zakat, FAQ'],
];

export const More = () => (
  <main>
    <Header title="Lagi" />
    <ul class="list">
      {LINKS.map(([href, icon, title, sub]) => (
        <li key={href}>
          <a class="row gap link-row" href={href}>
            <span class="big-icon">
              <Icon name={icon} />
            </span>
            <span>
              <b>{title}</b>
              <br />
              <small class="muted">{sub}</small>
            </span>
          </a>
        </li>
      ))}
    </ul>
  </main>
);
