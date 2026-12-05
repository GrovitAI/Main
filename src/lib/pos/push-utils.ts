/** Task 349: where a tapped notification goes. Only these; anything else in a message is ignored. Pure. */
export type PushScreen = 'supply' | 'kitchen-branches' | 'kitchen-send' | 'kitchen-stock';

const HREFS: Readonly<Record<PushScreen, string>> = {
  supply: '/(app)/supply',
  'kitchen-branches': '/central-kitchen/branches',
  'kitchen-send': '/central-kitchen/send',
  'kitchen-stock': '/central-kitchen/items',
};

export function pushHref(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const screen = (data as { screen?: unknown }).screen;
  return typeof screen === 'string' && Object.prototype.hasOwnProperty.call(HREFS, screen) ? HREFS[screen as PushScreen] : null;
}
