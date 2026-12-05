/* eslint-disable @typescript-eslint/no-require-imports -- Jest mock factories need isolated imports. */
import React from 'react';
import renderer, { act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { DeliveryCheck } from '../DeliveryCheck';
import { saveDeliveryCheck } from '@/lib/pos/supply-service';
import type { Delivery } from '@/lib/pos/delivery-utils';

jest.mock('expo-router', () => ({ router: { navigate: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('lucide-react-native', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  return new Proxy({}, { get: (_target, name) => name === '__esModule' ? true : () => React.createElement(View) });
});
jest.mock('@/lib/pos/kitchen-haptics', () => ({ buzz: jest.fn() }));
jest.mock('@/lib/pos/dialogs', () => ({ confirmAction: jest.fn() }));
jest.mock('@/lib/pos/supply-service', () => ({ saveDeliveryCheck: jest.fn() }));

const delivery: Delivery = {
  entryId: 'e1', checkId: null, outletName: 'Kolathur', sentAt: '2026-12-04T20:00:00Z', fromRequest: false, status: 'unchecked',
  reason: null, checkedBy: null, checkedAt: null, decidedBy: null, decidedAt: null, change: null,
  lines: [{ itemId: 'cream', name: 'Fresh cream', unit: 'L', asked: null, sent: 4, received: null }],
};
const save = saveDeliveryCheck as jest.MockedFunction<typeof saveDeliveryCheck>;

let tree: ReactTestRenderer | undefined;

const labelled = (label: string, prop: 'onChangeText' | 'onPress'): ReactTestInstance => {
  const found = tree?.root.findAll((node) => String(node.props.accessibilityLabel ?? '').startsWith(label) && typeof node.props[prop] === 'function')[0];
  if (!found) throw new Error(`Nothing labelled ${label}`);
  return found;
};
const fire = async (label: string, prop: 'onChangeText' | 'onPress', ...args: unknown[]): Promise<void> => {
  const handler: unknown = labelled(label, prop).props[prop];
  if (typeof handler !== 'function') throw new Error('No handler');
  await act(async () => { handler(...args); });
};

beforeEach(async () => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  save.mockReset();
  save.mockResolvedValue({ data: { ...delivery, status: 'matched' }, error: null });
  await act(async () => { tree = renderer.create(<DeliveryCheck delivery={delivery} onClose={jest.fn()} onSaved={jest.fn()} />); });
});

afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
});

describe('checking a delivery (task 351)', () => {
  it('records everything as received without asking why', async () => {
    await fire('All received', 'onPress');
    expect(save).toHaveBeenCalledWith('e1', [{ itemId: 'cream', received: 4 }], '');
  });

  it('asks why before a difference goes to the kitchen', async () => {
    await fire('Fresh cream received in L', 'onChangeText', '3');
    expect(labelled('Send to kitchen: Say why it is different', 'onPress').props.disabled).toBe(true);
    await fire('Why is it different?', 'onChangeText', 'One tin leaked');
    await fire('Send to kitchen', 'onPress');
    expect(save).toHaveBeenCalledWith('e1', [{ itemId: 'cream', received: 3 }], 'One tin leaked');
  });
});
