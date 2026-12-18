export interface DataZop {
  itemId?: string | number;
  title?: string;
  type?: string;
}

export function parseDataZop(el: Element): DataZop | null {
  const raw = el.getAttribute('data-zop');
  if (!raw) return null;
  try {
    const text = raw.replace(/&quot;/g, '"').trim();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as DataZop;
  } catch {
    return null;
  }
}

export function buildUidFromZop(zop: DataZop): string | null {
  if (!zop || zop.itemId === undefined || zop.itemId === null || zop.itemId === '') return null;
  const type = (zop.type || 'answer').toLowerCase();
  const normType = type === 'answer' || type === 'article' || type === 'zvideo' || type === 'pin' ? type : 'answer';
  return `${normType}_${String(zop.itemId)}`;
}

export function getCardUid(card: Element): string | null {
  const contentEl = card.querySelector('.ContentItem[data-zop]') || card.querySelector('[data-zop]');
  if (!contentEl) return null;
  const zop = parseDataZop(contentEl);
  if (!zop) return null;
  return buildUidFromZop(zop);
}
