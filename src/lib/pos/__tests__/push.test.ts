import { pushHref } from '@/lib/pos/push-utils';

describe('where a tapped notification goes (task 349)', () => {
  it('opens the screen the message names', () => {
    expect(pushHref({ screen: 'supply' })).toBe('/(app)/supply');
    expect(pushHref({ screen: 'kitchen-send' })).toBe('/central-kitchen/send');
  });

  it('ignores anything else', () => {
    for (const data of [null, undefined, 'supply', {}, { screen: 'https://example.test' }, { screen: 'toString' }, { url: '/supply' }]) {
      expect(pushHref(data)).toBeNull();
    }
  });
});
