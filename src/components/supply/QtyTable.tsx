/**
 * Task 351: one way to read quantities everywhere on Supply and Requests: the item and its unit on
 * the left, then a column for each figure (Asked, Sent, Received) under its own heading. A received
 * figure that differs is marked, with how much it differs under the item.
 */
import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { semantic } from '@/lib/pos/brand';
import { formatQty } from '@/lib/pos/kitchen-utils';
import { differenceText } from '@/lib/pos/delivery-utils';

export type QtyColumn = 'asked' | 'sent' | 'received' | 'before' | 'now';
export type QtyRow = { itemId: string; name: string; unit: string; asked?: number | null; sent?: number | null; received?: number | null; before?: number | null; now?: number | null };

const HEADINGS: Readonly<Record<QtyColumn, string>> = { asked: 'Asked', sent: 'Sent', received: 'Received', before: 'Before', now: 'Now' };
const tabular = { fontVariant: ['tabular-nums' as const] };
/** Every figure column is the same width, so the numbers line up down the table. */
export const FIGURE_WIDTH = 68;

/** The number alone: the unit sits once under the item's name. */
const figure = (value: number | null | undefined, unit: string): string =>
  value === null || value === undefined ? '–' : formatQty(value, unit).replace(new RegExp(`\\s*${unit}$`), '');

export function TableHead({ columns, lastWidth }: { columns: readonly string[]; lastWidth?: number }) {
  return (
    <View className="flex-row items-end gap-2 pb-1.5">
      <Text className="min-w-0 flex-1 text-xs font-bold text-text-secondary">Item</Text>
      {columns.map((label, i) => (
        <Text key={label} className="text-right text-xs font-bold text-text-secondary" style={{ width: lastWidth && i === columns.length - 1 ? lastWidth : FIGURE_WIDTH }}>{label}</Text>
      ))}
    </View>
  );
}

export function QtyTable({ rows, columns }: { rows: readonly QtyRow[]; columns: readonly QtyColumn[] }) {
  const last = columns[columns.length - 1];
  return (
    <View>
      <TableHead columns={columns.map((c) => HEADINGS[c])} />
      {rows.map((row) => {
        const gap = columns.includes('received') && row.sent != null && row.received != null ? differenceText(row.sent, row.received, row.unit) : null;
        return (
          <View key={row.itemId} className="flex-row items-center gap-2 border-t border-border-soft py-2"
            accessible accessibilityLabel={`${row.name}: ${columns.map((c) => `${HEADINGS[c]} ${row[c] == null ? 'none' : formatQty(row[c] ?? 0, row.unit)}`).join(', ')}`}>
            <View className="min-w-0 flex-1">
              <Text className="text-[15px] font-semibold leading-5 text-text-primary">{row.name}</Text>
              <Text className="text-xs text-text-secondary">
                {row.unit}{gap ? <Text className="text-xs font-extrabold" style={{ color: semantic.warning }}> · {gap}</Text> : null}
              </Text>
            </View>
            {columns.map((column) => {
              const differs = (column === 'received' && gap !== null) || (column === 'now' && row.before !== row.now);
              return (
                <View key={column} className="items-end" style={{ width: FIGURE_WIDTH }}>
                  <View className="rounded-md px-1.5 py-0.5" style={{ marginRight: -6, backgroundColor: differs ? semantic.warningSoft : 'transparent' }}>
                    {/* The newest figure leads; the ones it is read against stay quiet. */}
                    <Text className={`text-[15px] ${column === last ? 'font-extrabold text-text-primary' : 'font-semibold text-text-secondary'}`}
                      style={[tabular, differs ? { color: semantic.warning } : null]}>{figure(row[column], row.unit)}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        );
      })}
    </View>
  );
}
