// One icon set for the whole UI (ui-ux-pro-max: no emoji as icons, one consistent style): Phosphor
// regular, MIT, bundled as raw SVG so it works offline. Category emojis stay: they're your content.
import chartBar from '@phosphor-icons/core/regular/chart-bar.svg?raw';
import wallet from '@phosphor-icons/core/regular/wallet.svg?raw';
import listBullets from '@phosphor-icons/core/regular/list-bullets.svg?raw';
import uploadSimple from '@phosphor-icons/core/regular/upload-simple.svg?raw';
import dotsThreeCircle from '@phosphor-icons/core/regular/dots-three-circle.svg?raw';
import moon from '@phosphor-icons/core/regular/moon.svg?raw';
import checkSquare from '@phosphor-icons/core/regular/check-square.svg?raw';
import tag from '@phosphor-icons/core/regular/tag.svg?raw';
import magnifyingGlass from '@phosphor-icons/core/regular/magnifying-glass.svg?raw';
import bank from '@phosphor-icons/core/regular/bank.svg?raw';
import floppyDisk from '@phosphor-icons/core/regular/floppy-disk.svg?raw';
import bookOpen from '@phosphor-icons/core/regular/book-open.svg?raw';
import question from '@phosphor-icons/core/regular/question.svg?raw';
import x from '@phosphor-icons/core/regular/x.svg?raw';
import caretLeft from '@phosphor-icons/core/regular/caret-left.svg?raw';
import pencilSimple from '@phosphor-icons/core/regular/pencil-simple.svg?raw';
import trash from '@phosphor-icons/core/regular/trash.svg?raw';
import arrowCounterClockwise from '@phosphor-icons/core/regular/arrow-counter-clockwise.svg?raw';
import arrowsClockwise from '@phosphor-icons/core/regular/arrows-clockwise.svg?raw';
import clipboardText from '@phosphor-icons/core/regular/clipboard-text.svg?raw';
import filePdf from '@phosphor-icons/core/regular/file-pdf.svg?raw';
import deviceMobile from '@phosphor-icons/core/regular/device-mobile.svg?raw';
import warning from '@phosphor-icons/core/regular/warning.svg?raw';
import checkCircle from '@phosphor-icons/core/regular/check-circle.svg?raw';
import xCircle from '@phosphor-icons/core/regular/x-circle.svg?raw';
import hourglassMedium from '@phosphor-icons/core/regular/hourglass-medium.svg?raw';
import lightbulb from '@phosphor-icons/core/regular/lightbulb.svg?raw';
import hardDrives from '@phosphor-icons/core/regular/hard-drives.svg?raw';
import lockSimple from '@phosphor-icons/core/regular/lock-simple.svg?raw';
import sparkle from '@phosphor-icons/core/regular/sparkle.svg?raw';
import briefcase from '@phosphor-icons/core/regular/briefcase.svg?raw';
import confetti from '@phosphor-icons/core/regular/confetti.svg?raw';

const ICONS = {
  'chart-bar': chartBar,
  'wallet': wallet,
  'list-bullets': listBullets,
  'upload-simple': uploadSimple,
  'dots-three-circle': dotsThreeCircle,
  'moon': moon,
  'check-square': checkSquare,
  'tag': tag,
  'magnifying-glass': magnifyingGlass,
  'bank': bank,
  'floppy-disk': floppyDisk,
  'book-open': bookOpen,
  'question': question,
  'x': x,
  'caret-left': caretLeft,
  'pencil-simple': pencilSimple,
  'trash': trash,
  'arrow-counter-clockwise': arrowCounterClockwise,
  'arrows-clockwise': arrowsClockwise,
  'clipboard-text': clipboardText,
  'file-pdf': filePdf,
  'device-mobile': deviceMobile,
  'warning': warning,
  'check-circle': checkCircle,
  'x-circle': xCircle,
  'hourglass-medium': hourglassMedium,
  'lightbulb': lightbulb,
  'hard-drives': hardDrives,
  'lock-simple': lockSimple,
  'sparkle': sparkle,
  'briefcase': briefcase,
  'confetti': confetti,
} as const;

export type IconName = keyof typeof ICONS;

/**
 * Decorative next to visible text by default (hidden from screen readers). Pass `label` when the icon
 * stands alone and carries meaning.
 */
export function Icon(props: { name: IconName; label?: string; class?: string }) {
  return (
    <span
      class={`ic ${props.class ?? ''}`}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : 'true'}
      dangerouslySetInnerHTML={{ __html: ICONS[props.name] }}
    />
  );
}
