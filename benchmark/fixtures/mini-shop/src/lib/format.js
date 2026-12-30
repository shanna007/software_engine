import {formatCents, yuanToCents} from './money.js';

export function formatPrice(yuan) {
  return formatCents(yuanToCents(yuan));
}
