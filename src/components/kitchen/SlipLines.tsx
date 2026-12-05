/**
 * Task 347: the send as a slip (owner's pick, "Send B"): each line has its rate and total, and a
 * box the quantity is typed straight into, on a phone as on a computer. The cross takes a line off.
 */
import React, { memo, useState } from 'react';
import { Keyboard, Platform, Pressable, View } from 'react-native';
import { X } from 'lucide-react-native';
import { Text, TextInput } from '@/components/ui/Typography';
import { colors, semantic } from '@/lib/pos/brand';
import { hoverLink } from '@/lib/pos/web-hover';
import { buzz } from '@/lib/pos/kitchen-haptics';
import { cleanTypedNumber, formatMoney, formatQty, lineTotal } from '@/lib/pos/kitchen-utils';
import type { KitchenItem } from '@/lib/pos/kitchen-types';
import { TypedFigure } from './EntryLines';
import type { DraftLine, DraftLines } from './forms';

const tabular = { fontVariant: ['tabular-nums' as const] };
const webNoOutline = Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {};

/** The quantity box. While it is being typed the text stays as typed ("2." stays "2."). */
function QtyBox({ it, qty, onChange, autoFocus }: { it: KitchenItem; qty: number; onChange: (qty: number) => void; autoFocus: boolean }) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState('');
  const saved = qty > 0 ? String(qty) : '';
  return (
    <View className="h-11 w-[104px] flex-row items-center gap-1 rounded-[10px] bg-surface-elevated px-2.5"
      style={{ borderWidth: focused ? 2 : 1, borderColor: focused ? colors.primary : colors.border }}>
      <TextInput
        value={focused ? text : saved}
        onChangeText={(t) => {
          const next = cleanTypedNumber(t, it.unit === 'pcs' ? 0 : 3);
          setText(next);
          onChange(next === '' ? 0 : Number(next) || 0);
        }}
        onFocus={() => { setText(saved); setFocused(true); }}
        onBlur={() => setFocused(false)}
        selectTextOnFocus
        autoFocus={autoFocus}
        placeholder="0"
        placeholderTextColor={colors.textSecondary}
        keyboardType="decimal-pad"
        inputMode="decimal"
        accessibilityLabel={`${it.name} quantity in ${it.unit}`}
        className="min-w-0 flex-1"
        style={{ padding: 0, textAlign: 'right', fontSize: 16, fontWeight: '700', color: colors.textPrimary, ...tabular, ...webNoOutline }}
      />
      <Text className="text-xs font-semibold text-text-secondary">{it.unit}</Text>
    </View>
  );
}

const SlipRow = memo(function SlipRow({ it, line, first, showAmounts, typedRate, focusQty, asked, held = 0, onType, onRate, onRemove }: {
  it: KitchenItem; line: DraftLine; first: boolean; showAmounts: boolean; typedRate: boolean; focusQty: boolean; asked?: number; held?: number;
  onType: (itemId: string, line: DraftLine) => void; onRate: (itemId: string) => void; onRemove: (itemId: string) => void;
}) {
  const noRate = line.price === null;
  const total = line.price === null || line.qty <= 0 ? null : lineTotal(line.qty, line.price);
  // Task 351: a send being corrected has already taken its own quantity off the shelf.
  const available = Math.round((it.stock + held) * 1000) / 1000;
  const over = line.qty > 0 && line.qty > available;
  return (
    <View className={`flex-row items-center gap-2 py-2.5 pl-3.5 pr-1.5 ${first ? '' : 'border-t border-border-soft'}`}>
      <View className="min-w-0 flex-1">
        <Text className="text-[15px] font-bold text-text-primary" numberOfLines={1}>{it.name}</Text>
        {showAmounts ? (
          <View className="my-0.5 flex-row flex-wrap items-center gap-x-2">
            {typedRate ? (
              <TypedFigure framed decimals={2} label={`${it.name} rate per ${it.unit}`} placeholder={noRate ? 'Set rate' : '0'} invalid={noRate}
                prefix={noRate ? undefined : '₹'} suffix={` / ${it.unit}`} value={line.price === null ? '' : String(line.price)}
                onChange={(t) => onType(it.id, { ...line, price: t === '' ? null : Number(t) })} />
            ) : (
              <Pressable onPress={() => onRate(it.id)} accessibilityRole="button" hitSlop={10} {...hoverLink}
                accessibilityLabel={noRate ? `Set ${it.name} rate` : `${it.name} rate ${formatMoney(line.price ?? 0)} per ${it.unit}`}>
                <Text className="text-[13px] font-bold" style={{ color: noRate ? semantic.danger : colors.primary, ...tabular }}>
                  {noRate ? 'Set rate' : `${formatMoney(line.price ?? 0)} / ${it.unit}`}
                </Text>
              </Pressable>
            )}
            {total === null ? null : <Text className="text-[13px] font-extrabold text-text-primary" style={tabular}>{formatMoney(total)}</Text>}
          </View>
        ) : null}
        {asked === undefined ? null : <Text className="text-xs font-extrabold text-text-primary" numberOfLines={1}>Asked {formatQty(asked, it.unit)}</Text>}
        {over ? (
          <Text accessibilityLiveRegion="polite" className="text-xs font-extrabold" style={{ color: semantic.warning }}>
            {available > 0 ? `Only ${formatQty(available, it.unit)} in stock` : 'None in stock'}
          </Text>
        ) : <Text className="text-xs font-semibold text-text-secondary" numberOfLines={1}>{formatQty(available, it.unit)} in stock</Text>}
      </View>
      <QtyBox it={it} qty={line.qty} autoFocus={focusQty} onChange={(qty) => onType(it.id, { ...line, qty })} />
      <Pressable onPress={() => onRemove(it.id)} accessibilityRole="button" accessibilityLabel={`Remove ${it.name}`}
        className="h-11 w-9 items-center justify-center rounded-xl hover:bg-surface-tint active:bg-surface-tint">
        <X size={16} color={colors.textSecondary} />
      </Pressable>
    </View>
  );
});

/** The lines on the slip, in the order they were added. */
export function SlipLines({ items, lines, order, onChange, onType, onRate, showAmounts, typedRate, focusItemId, asked, held }: {
  items: ReadonlyMap<string, KitchenItem>; lines: DraftLines; order: readonly string[];
  onChange: (lines: DraftLines, order: string[]) => void;
  onType: (itemId: string, line: DraftLine) => void;
  /** A phone opens the pad for a rate. */
  onRate: (itemId: string) => void;
  showAmounts: boolean;
  /** A computer types the rate in place. */
  typedRate: boolean;
  /** The line just added, whose quantity takes the cursor. */
  focusItemId: string | null;
  /** Task 350: what a branch asked for, shown on the lines that came from its request. */
  asked?: Readonly<Record<string, number>>;
  /** Task 351: when correcting a send, what it already holds of each item. */
  held?: Readonly<Record<string, number>>;
}) {
  const shown = order.filter((id) => id in lines && items.has(id));
  const remove = (itemId: string) => {
    buzz('select');
    Keyboard.dismiss();
    const rest = { ...lines };
    delete rest[itemId];
    onChange(rest, order.filter((id) => id !== itemId));
  };
  if (shown.length === 0) return null;
  return (
    <View className="overflow-hidden rounded-[18px] border border-border-soft bg-surface-elevated">
      {shown.map((id, i) => {
        const it = items.get(id);
        const line = lines[id];
        if (!it || !line) return null;
        return <SlipRow key={id} it={it} line={line} first={i === 0} showAmounts={showAmounts} typedRate={typedRate} focusQty={focusItemId === id} asked={asked?.[id]} held={held?.[id]}
          onType={onType} onRate={onRate} onRemove={remove} />;
      })}
    </View>
  );
}
