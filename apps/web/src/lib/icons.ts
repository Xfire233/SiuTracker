import add from '@ktibow/iconset-material-symbols/add-rounded';
import arrowBack from '@ktibow/iconset-material-symbols/arrow-back-rounded';
import arrowDownward from '@ktibow/iconset-material-symbols/arrow-downward-rounded';
import arrowUpward from '@ktibow/iconset-material-symbols/arrow-upward-rounded';
import calendarToday from '@ktibow/iconset-material-symbols/calendar-today-rounded';
import check from '@ktibow/iconset-material-symbols/check-rounded';
import checklist from '@ktibow/iconset-material-symbols/checklist-rounded';
import chevronRight from '@ktibow/iconset-material-symbols/chevron-right-rounded';
import close from '@ktibow/iconset-material-symbols/close-rounded';
import deleteForever from '@ktibow/iconset-material-symbols/delete-forever-rounded';
import deleteIcon from '@ktibow/iconset-material-symbols/delete-rounded';
import doneAll from '@ktibow/iconset-material-symbols/done-all-rounded';
import driveFileMove from '@ktibow/iconset-material-symbols/drive-file-move-rounded';
import edit from '@ktibow/iconset-material-symbols/edit-rounded';
import errorIcon from '@ktibow/iconset-material-symbols/error-rounded';
import event from '@ktibow/iconset-material-symbols/event-rounded';
import expandMore from '@ktibow/iconset-material-symbols/expand-more-rounded';
import flag from '@ktibow/iconset-material-symbols/flag-rounded';
import indentDecrease from '@ktibow/iconset-material-symbols/format-indent-decrease-rounded';
import indentIncrease from '@ktibow/iconset-material-symbols/format-indent-increase-rounded';
import inbox from '@ktibow/iconset-material-symbols/inbox-rounded';
import keep from '@ktibow/iconset-material-symbols/keep-rounded';
import keepOutline from '@ktibow/iconset-material-symbols/keep-outline-rounded';
import keyboard from '@ktibow/iconset-material-symbols/keyboard-rounded';
import label from '@ktibow/iconset-material-symbols/label-rounded';
import lock from '@ktibow/iconset-material-symbols/lock';
import lockOpen from '@ktibow/iconset-material-symbols/lock-open-rounded';
import moreVert from '@ktibow/iconset-material-symbols/more-vert';
import openInFull from '@ktibow/iconset-material-symbols/open-in-full-rounded';
import playArrow from '@ktibow/iconset-material-symbols/play-arrow-rounded';
import priorityHigh from '@ktibow/iconset-material-symbols/priority-high-rounded';
import remove from '@ktibow/iconset-material-symbols/remove-rounded';
import restoreFromTrash from '@ktibow/iconset-material-symbols/restore-from-trash-rounded';
import settings from '@ktibow/iconset-material-symbols/settings-rounded';
import skipNext from '@ktibow/iconset-material-symbols/skip-next-rounded';
import sort from '@ktibow/iconset-material-symbols/sort-rounded';
import stat1 from '@ktibow/iconset-material-symbols/stat-1-rounded';
import stat2 from '@ktibow/iconset-material-symbols/stat-2-rounded';
import stat3 from '@ktibow/iconset-material-symbols/stat-3-rounded';
import subdirectory from '@ktibow/iconset-material-symbols/subdirectory-arrow-right-rounded';
import upload from '@ktibow/iconset-material-symbols/upload-rounded';
import download from '@ktibow/iconset-material-symbols/download-rounded';
import visibility from '@ktibow/iconset-material-symbols/visibility-rounded';
import visibilityOff from '@ktibow/iconset-material-symbols/visibility-off-rounded';
import wbSunny from '@ktibow/iconset-material-symbols/wb-sunny-rounded';
import wbSunnyOutline from '@ktibow/iconset-material-symbols/wb-sunny-outline-rounded';

interface IconGlyph {
  width?: number;
  height?: number;
  body: string;
}

export const ICONS = {
  add,
  arrowBack,
  arrowDownward,
  arrowUpward,
  calendarToday,
  check,
  checklist,
  chevronRight,
  close,
  delete: deleteIcon,
  deleteForever,
  doneAll,
  download,
  driveFileMove,
  edit,
  error: errorIcon,
  event,
  expandMore,
  flag,
  inbox,
  indentDecrease,
  indentIncrease,
  keep,
  keepOutline,
  keyboard,
  label,
  lock,
  lockOpen,
  moreVert,
  openInFull,
  playArrow,
  priorityHigh,
  remove,
  restoreFromTrash,
  settings,
  skipNext,
  sort,
  stat1,
  stat2,
  stat3,
  subdirectory,
  upload,
  visibility,
  visibilityOff,
  wbSunny,
  wbSunnyOutline,
} as const satisfies Record<string, IconGlyph>;

export type IconName = keyof typeof ICONS;

const PATH_RE = /\bd="([^"]+)"/g;
const pathCache = new Map<IconName, readonly string[]>();

export function getIconPaths(name: IconName): readonly string[] {
  const cached = pathCache.get(name);
  if (cached) return cached;
  const body = ICONS[name].body;
  const paths: string[] = [];
  PATH_RE.lastIndex = 0;
  let match = PATH_RE.exec(body);
  while (match !== null) {
    if (match[1]) paths.push(match[1]);
    match = PATH_RE.exec(body);
  }
  pathCache.set(name, paths);
  return paths;
}
