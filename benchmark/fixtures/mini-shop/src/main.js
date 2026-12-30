import fs from 'node:fs';
import dayjs from 'dayjs';
import {formatPrice} from './lib/format.js';

export function banner(name = 'Mini Shop') {
  const hasPkg = fs.existsSync(new URL('../package.json', import.meta.url));
  return `${name} · ${dayjs('2026-12-28').format('YYYY-MM-DD')} · ${formatPrice(1299)} · pkg=${hasPkg}`;
}
