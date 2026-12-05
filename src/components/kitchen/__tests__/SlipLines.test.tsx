/* eslint-disable @typescript-eslint/no-require-imports -- Jest mock factories need isolated imports. */
import React from 'react';
import renderer, { act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { SlipLines } from '../SlipLines';
import type { KitchenItem } from '@/lib/pos/kitchen-types';
import type { DraftLine, DraftLines } from '../forms';

jest.mock('expo-router', () => ({ router: { navigate: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('lucide-react-native', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  return new Proxy({}, { get: (_target, name) => name === '__esModule' ? true : () => React.createElement(View) });
});
jest.mock('@/lib/pos/kitchen-haptics', () => ({ buzz: jest.fn() }));

const sauce = { id: 'sauce', name: 'Lotus sauce', unit: 'kg', sell_price: 440, stock: 12, is_active: true, updated_at: '', item_kind: 'finished_good' } as KitchenItem;
const items = new Map<string, KitchenItem>([[sauce.id, sauce]]);

let tree: ReactTestRenderer | undefined;

async function mount(lines: DraftLines, onType: (id: string, line: DraftLine) => void, onChange: (next: DraftLines, order: string[]) => void): Promise<void> {
  await act(async () => {
    tree = renderer.create(
      <SlipLines items={items} lines={lines} order={Object.keys(lines)} onChange={onChange} onType={onType} onRate={jest.fn()}
        showAmounts typedRate={false} focusItemId={null} />,
    );
  });
}

function labelled(label: string, prop: 'onChangeText' | 'onPress'): ReactTestInstance {
  const found = tree?.root.findAll((node) => node.props.accessibilityLabel === label && typeof node.props[prop] === 'function')[0];
  if (!found) throw new Error(`Nothing labelled ${label}`);
  return found;
}

/** Calls a handler prop on a rendered node (test-renderer props are untyped). */
function fire(node: ReactTestInstance, prop: 'onChangeText' | 'onPress', ...args: unknown[]): void {
  const handler: unknown = node.props[prop];
  if (typeof handler !== 'function') throw new Error(`No ${prop} handler`);
  handler(...args);
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
});

afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
});

describe('the send slip (task 347)', () => {
  it('takes the quantity typed into the line', async () => {
    const onType = jest.fn<void, [string, DraftLine]>();
    await mount({ sauce: { qty: 0, price: 440 } }, onType, jest.fn());
    await act(async () => { fire(labelled('Lotus sauce quantity in kg', 'onChangeText'), 'onChangeText', '3.5 kg'); });
    expect(onType).toHaveBeenLastCalledWith('sauce', { qty: 3.5, price: 440 });
    await act(async () => { fire(labelled('Lotus sauce quantity in kg', 'onChangeText'), 'onChangeText', ''); });
    expect(onType).toHaveBeenLastCalledWith('sauce', { qty: 0, price: 440 });
  });

  it('takes a line off with its cross', async () => {
    const onChange = jest.fn<void, [DraftLines, string[]]>();
    await mount({ sauce: { qty: 2, price: 440 } }, jest.fn(), onChange);
    await act(async () => { fire(labelled('Remove Lotus sauce', 'onPress'), 'onPress'); });
    expect(onChange).toHaveBeenLastCalledWith({}, []);
  });

  it('shows what the branch asked on the lines that came from its request', async () => {
    await act(async () => {
      tree = renderer.create(
        <SlipLines items={items} lines={{ sauce: { qty: 2, price: 440 } }} order={['sauce']} onChange={jest.fn()} onType={jest.fn()} onRate={jest.fn()}
          showAmounts typedRate={false} focusItemId={null} asked={{ sauce: 3 }} />,
      );
    });
    expect(JSON.stringify(tree?.toJSON())).toContain('Asked ');
  });

  it('says when more is going than is in stock, counting what a corrected send already holds', async () => {
    const show = async (held?: Record<string, number>): Promise<string> => {
      await act(async () => {
        tree = renderer.create(
          <SlipLines items={items} lines={{ sauce: { qty: 15, price: 440 } }} order={['sauce']} onChange={jest.fn()} onType={jest.fn()} onRate={jest.fn()}
            showAmounts typedRate={false} focusItemId={null} held={held} />,
        );
      });
      return JSON.stringify(tree?.toJSON());
    };
    expect(await show()).toContain('Only ');
    await act(async () => { tree?.unmount(); });
    expect(await show({ sauce: 5 })).not.toContain('Only ');
  });
});
