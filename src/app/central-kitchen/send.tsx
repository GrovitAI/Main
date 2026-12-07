import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Linking, Platform, Share, View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { useLocalSearchParams } from 'expo-router';
import { backToKitchen } from '@/lib/pos/kitchen-nav';
import { useLeaveGuard, useTypedChanges } from '@/lib/pos/use-leave-guard';
import { MessageCircle } from 'lucide-react-native';
import { REQUEST_CHANGED, editKitchenEntry, postKitchenEntry, postKitchenSupplySend, kitchenBranch, saveKitchenItem } from '@/lib/pos/kitchen-service';
import { fetchKitchenSupply, fetchSendCheck } from '@/lib/pos/supply-service';
import { anyShort, applyRequestChange, fitToStock, requestChanges, sendFromRequest, supplyTime, type SupplyRequest } from '@/lib/pos/supply-utils';
import type { Delivery } from '@/lib/pos/delivery-utils';
import { QtyTable } from '@/components/supply/QtyTable';
import { QuietAction } from '@/components/supply/SupplyRequestSheet';
import { useKitchenAccess, useKitchenData, useKitchenStore } from '@/lib/pos/use-kitchen-store';
import { formatDayLabel, formatMoney, formatQty, linesTotal, localDateKey, oftenSent, slipText, whatsappUrl, partyBalanceOf } from '@/lib/pos/kitchen-utils';
import type { KitchenEntry, KitchenEntryType, PostEntryInput } from '@/lib/pos/kitchen-types';
import { KeyboardAvoider } from '@/components/ui/KeyboardAvoider';
import { Field, GhostButton, KHeader, KScreen, LinkButton, Notice, PrimaryButton, SettingsGroup, Sheet } from '@/components/kitchen/ui';
import { useResponsive } from '@/lib/pos/useResponsive';
import { buzz } from '@/lib/pos/kitchen-haptics';
import { useDateGuard, PartyPicker, draftToLines, isValidDateKey, typedLines } from '@/components/kitchen/forms';
import { NoteRow, TotalBar, WhenRow, WhoRow } from '@/components/kitchen/EntryRows';
import { ItemSearch, LinePad, startRate, useDraftLines } from '@/components/kitchen/EntryLines';
import { SlipLines } from '@/components/kitchen/SlipLines';
import { useEditEntry } from '@/components/kitchen/use-edit-entry';

const EDITABLE: readonly KitchenEntryType[] = ['sent'];

/**
 * Items to a branch, as a slip (task 347, owner's pick): who it goes to, the items to search or
 * tap, then each line with its rate and a box to type the quantity into; the day and note follow
 * (beside the slip on a computer). Finished goods and raw materials both go. The rate
 * starts at the item's set price; an item without one asks for it, and the rate typed becomes
 * its price for next time. Stock goes down; the branch owes the total.
 *
 * Task 350: opened from a branch's request, the slip starts with the branch and the quantities
 * asked, all still editable, and saving also marks that request sent.
 *
 * Task 359: if the branch changes the request while the slip is open, nothing is sent until the
 * new quantities are looked at; and correcting a send the branch has checked is said first.
 */
export default function SendScreen() {
  const data = useKitchenData();
  const access = useKitchenAccess();
  const { showAmounts } = access;
  const params = useLocalSearchParams<{ party?: string; edit?: string; request?: string }>();
  const { editing, missing } = useEditEntry(EDITABLE);
  const [partyId, setPartyId] = useState<string | null>(params.party ?? null);
  const [date, setDate] = useState(localDateKey());
  const draft = useDraftLines();
  const { lines, order, active } = draft;
  const [note, setNote] = useState('');
  const [lockReason, setLockReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<KitchenEntry | null>(null);
  // Task 297: once posted the typing is spent, for good: closing the slip must not make the form "unsaved" again.
  const [posted, setPosted] = useState(false);
  const [slipClosed, setSlipClosed] = useState(false);
  const leaving = useRef(false);
  const [prefilled, setPrefilled] = useState<string | null>(null);
  const phone = !useResponsive().isTablet;
  const requestId = params.edit ? null : params.request ?? null;
  const [request, setRequest] = useState<SupplyRequest | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [asked, setAsked] = useState<Record<string, number>>({});
  const [missingNames, setMissingNames] = useState<string[]>([]);
  const [matched, setMatched] = useState(false);
  // Task 356: the quantities are at what the kitchen has, not what was asked.
  const [fitted, setFitted] = useState(false);
  // Task 359: the request as it now stands, when it no longer matches the slip.
  const [changed, setChanged] = useState<SupplyRequest | null>(null);
  // The branch's check of the send being corrected, and whether the kitchen has chosen to go on.
  const [checkedByBranch, setCheckedByBranch] = useState<Delivery | null>(null);
  const goOn = useRef(false);

  // Answering a request: the slip starts from it, once the kitchen's items and branches are here.
  useEffect(() => {
    if (!requestId || !data.loaded) return;
    let live = true;
    setRequestError(null);
    void fetchKitchenSupply().then((res) => {
      if (!live) return;
      const found = res.data?.waiting.find((r) => r.id === requestId);
      if (!found) { setRequestError(res.error ?? 'This request has already been answered.'); return; }
      const from = sendFromRequest(found, data.itemsById, data.parties);
      setRequest(found);
      setPartyId(from.partyId);
      setMatched(from.partyId !== null);
      setAsked(from.asked);
      setMissingNames(from.missing);
      draft.reset(from.lines, from.order);
      setPrefilled(found.id);
    });
    return () => { live = false; };
    // Read once for this request: reloading the books must not undo what has been typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, data.loaded, attempt]);

  // Editing: the form starts from the send as it was saved.
  useEffect(() => {
    if (!editing || prefilled === editing.id) return;
    setPartyId(editing.party_id);
    setDate(editing.entry_date);
    draft.reset(Object.fromEntries(editing.lines.map((l) => [l.item_id, { qty: l.qty, price: l.price }])), editing.lines.map((l) => l.item_id));
    setNote(editing.note ?? '');
    setPrefilled(editing.id);
  }, [editing, prefilled, draft]);

  const editingId = editing?.id ?? null;
  useEffect(() => {
    if (!editingId) return;
    let live = true;
    void fetchSendCheck(editingId).then((res) => {
      if (live && !goOn.current && res.data && res.data.status !== 'unchecked') setCheckedByBranch(res.data);
    });
    return () => { live = false; };
  }, [editingId]);

  const party = partyId ? data.partiesById.get(partyId) ?? null : null;
  const chosen = useMemo(() => draftToLines(lines), [lines]);
  const withQty = Object.entries(lines).filter(([, l]) => l.qty > 0);
  const total = useMemo(() => linesTotal(Object.values(lines).filter((l) => l.qty > 0).map((l) => ({ qty: l.qty, price: l.price ?? 0 }))), [lines]);
  const unpriced = withQty.find(([, l]) => l.price === null);
  const unpricedName = unpriced ? data.itemsById.get(unpriced[0])?.name ?? 'an item' : null;
  // The items this branch usually gets, as round initials before anything is typed (task 216); none while editing.
  const picks = useMemo(() => (partyId && !editing ? oftenSent(data.entries, partyId) : []), [data.entries, partyId, editing]);
  const dateOk = useDateGuard(date, lockReason);
  const balanceNow = partyBalanceOf(data.balances, partyId);
  const reason = requestId && !request ? (requestError ? 'Request not available' : 'Loading the request')
    : !partyId ? 'Choose a branch'
    : withQty.length === 0 ? 'Add a quantity'
    : unpricedName ? (showAmounts ? `Set ${unpricedName}’s rate` : `${unpricedName} has no price yet`)
    : !isValidDateKey(date) || !dateOk ? 'Check the date' : undefined;
  const canSave = !missing && !reason && chosen !== null && chosen.length > 0;

  // Task 221: Back asks first once items or a note are typed; never after the save.
  const typed = useTypedChanges(JSON.stringify({ lines: typedLines(lines), note: note.trim() }), prefilled);
  useLeaveGuard(typed && !posted, 'The items you typed');
  const save = async () => {
    if (!partyId || !chosen || chosen.length === 0 || missing) return;
    setSaving(true);
    setError(null);
    const input = { type: 'sent', party_id: partyId, entry_date: date, lines: chosen, note: note.trim() || null } satisfies PostEntryInput;
    // The branch may have checked it while the slip was open.
    if (editing && !goOn.current) {
      const check = await fetchSendCheck(editing.id);
      if (check.data && check.data.status !== 'unchecked') {
        setSaving(false);
        setCheckedByBranch(check.data);
        return;
      }
    }
    const res = editing ? await editKitchenEntry(editing.id, input, lockReason)
      : requestId ? await postKitchenSupplySend(requestId, input, lockReason, request?.updatedAt ?? null)
        : await postKitchenEntry(input, lockReason);
    if (requestId && res.error === REQUEST_CHANGED) {
      const latest = await fetchKitchenSupply();
      const found = latest.data?.waiting.find((r) => r.id === requestId);
      setSaving(false);
      if (found) setChanged(found);
      else setError(latest.error ?? 'This request has already been answered.');
      buzz('error');
      return;
    }
    if (res.error || !res.data) {
      setSaving(false);
      setError(res.error ?? 'Unable to save the send.');
      buzz('error');
      return;
    }
    setPosted(true);
    // Owner's ask: a rate typed for an item that had no price becomes its price for next time.
    if (access.can('setup.items')) {
      await Promise.all(chosen.map((l) => {
        const it = data.itemsById.get(l.item_id);
        return it && it.sell_price === null && l.price > 0 ? saveKitchenItem({ name: it.name, unit: it.unit, sell_price: l.price }, it.id) : Promise.resolve(null);
      }));
    }
    buzz('success');
    await data.load(true);
    setSaving(false);
    setSaved({ ...res.data, lines: chosen.map((l, i) => ({ id: String(i), item_id: l.item_id, qty: l.qty, price: l.price, line_total: Math.round(l.qty * l.price * 100) / 100 })) });
  };

  const balanceAfter = partyBalanceOf(useKitchenStore.getState().balances, party?.id ?? null);
  // The branch is usually named "Le Laban Central Kitchen" already; only add the brand when it is not.
  const kitchenName = /le\s*laban/i.test(kitchenBranch().name) ? kitchenBranch().name : `Le Laban ${kitchenBranch().name}`;
  const slip = saved && party ? slipText({ kitchenName, partyName: party.name, entry: saved, itemsById: data.itemsById, balanceAfter }) : '';

  const share = async () => {
    if (!slip) return;
    const url = whatsappUrl(slip, party?.phone);
    try {
      if (Platform.OS === 'web') {
        await Linking.openURL(url);
      } else {
        const can = await Linking.canOpenURL(url);
        if (can) await Linking.openURL(url);
        else await Share.share({ message: slip });
      }
    } catch {
      await Share.share({ message: slip }).catch(() => undefined);
    }
  };

  const takeNewQuantities = (latest: SupplyRequest): void => {
    const from = sendFromRequest(latest, data.itemsById, data.parties);
    const next = applyRequestChange(lines, order, asked, from);
    draft.reset(next.lines, next.order);
    setAsked(from.asked);
    setMissingNames(from.missing);
    setRequest(latest);
    setFitted(false);
    setChanged(null);
  };
  const changes = changed && request ? requestChanges(request, changed) : [];

  const done = () => {
    if (leaving.current) return;
    leaving.current = true;
    useKitchenStore.getState().setNotice(editing ? 'Changes saved' : `Sent to ${party?.name ?? 'the branch'}${showAmounts ? ` · ${formatMoney(saved?.amount ?? total)}` : ''}`);
    setSlipClosed(true);
    backToKitchen();
  };

  const held = useMemo(() => (editing ? Object.fromEntries(editing.lines.map((l) => [l.item_id, l.qty])) : undefined), [editing]);
  const activeItem = active ? data.itemsById.get(active.itemId) ?? null : null;
  const activeLine = active ? lines[active.itemId] ?? null : null;
  const pad = activeItem && activeLine && active ? (
    <LinePad key={activeItem.id} it={activeItem} line={activeLine} field={active.field} showAmounts={showAmounts}
      onField={(f) => draft.setActive({ itemId: activeItem.id, field: f })} onChange={(l) => draft.update(activeItem.id, l)} onDone={() => draft.setActive(null)} />
  ) : null;
  const caption = withQty.length === 0 ? 'No items yet' : party ? `${party.name} will owe` : 'Total';
  const footer = phone && pad ? pad : (
    <TotalBar caption={caption} total={formatMoney(total)} showTotal={showAmounts && withQty.length > 0}>
      <PrimaryButton label={editing ? 'Save changes' : showAmounts && total > 0 ? `Send · ${formatMoney(total)}` : 'Send'} onPress={() => void save()} disabled={!canSave || posted} loading={saving} reason={reason} />
    </TotalBar>
  );

  const who = party ? (
    <SettingsGroup>
      <WhoRow name={party.name} sub={showAmounts ? (balanceNow > 0 ? `Owes ${formatMoney(balanceNow)}` : balanceNow < 0 ? `${formatMoney(-balanceNow)} in credit` : 'Settled up') : undefined}
        fixed={matched} onChange={editing || matched ? undefined : () => setPartyId(null)} />
    </SettingsGroup>
  ) : (
    <Field label="To">
      <PartyPicker kind="branch" parties={data.parties} balances={data.balances} value={partyId} onChange={setPartyId} />
    </Field>
  );
  const details = party ? (
    <View className="mt-3">
      <SettingsGroup>
        <WhenRow date={date} onChange={setDate} lockReason={lockReason} onLockReason={setLockReason} />
        <NoteRow value={note} onChange={setNote} />
      </SettingsGroup>
    </View>
  ) : null;
  const fromRequest = !requestId ? null : requestError ? (
    <Notice text={requestError} action={<LinkButton label="Try again" onPress={() => setAttempt((n) => n + 1)} />} />
  ) : request ? (
    <View className="mb-2.5">
      <Notice tone="neutral" text={`${request.outletName} asked on ${supplyTime(request.createdAt)}${request.note ? `: ${request.note}` : ''}`} />
      {missingNames.length > 0 ? <Notice text={`No longer an item, so not on the slip: ${missingNames.join(', ')}`} /> : null}
      {fitted || anyShort(asked, data.itemsById) ? (
        <View className="items-start">
          <LinkButton label={fitted ? 'Back to what was asked' : 'Send only what’s in stock'}
            onPress={() => { draft.reset(fitToStock(lines, asked, data.itemsById, !fitted), [...order]); setFitted(!fitted); }} />
        </View>
      ) : null}
    </View>
  ) : null;
  const onSlip = order.filter((id) => id in lines).length;
  const items = (
    <View>
      <View className="mt-2.5">
        <ItemSearch items={data.items} mode="sell" lines={lines} picks={picks} showAmounts={showAmounts} onAdd={(it) => draft.add(it, startRate(it, 'sell'))} />
      </View>
      {onSlip > 0 ? (
        <Field label={`On this slip · ${onSlip}`}>
          <SlipLines items={data.itemsById} lines={lines} order={order} onChange={draft.change} onType={draft.update} showAmounts={showAmounts} asked={asked} held={held}
            typedRate={!phone} focusItemId={draft.lastAdded} onRate={(itemId) => { Keyboard.dismiss(); draft.setActive({ itemId, field: 'rate' }); }} />
        </Field>
      ) : null}
    </View>
  );

  return (
    <KeyboardAvoider>
      <KScreen footer={phone ? footer : undefined}>
        <KHeader title={editing ? 'Edit send' : 'Send'} onBack={() => backToKitchen()} />
        {missing ? <Notice text="That entry cannot be edited here: it is deleted, older than three months, or not a send." /> : null}
        {phone ? <>{fromRequest}{who}{items}{details}</> : (
          <View className="flex-row" style={{ gap: 20 }}>
            <View style={{ width: 340 }}>{fromRequest}{who}{details}</View>
            <View className="min-w-0 flex-1" style={{ marginTop: party ? -10 : 0 }}>
              {items}
              <View className="mt-4">{footer}</View>
            </View>
          </View>
        )}
        {error ? <Notice text={error} /> : null}
        <View style={{ height: 8 }} />
      </KScreen>

      {/* A laptop types a line's quantity and rate in a small window. */}
      {!phone ? <Sheet visible={!!pad} onClose={() => draft.setActive(null)} title="Quantity and rate">{pad}</Sheet> : null}

      <Sheet visible={changed !== null} onClose={() => setChanged(null)} title={changed ? `${changed.outletName} changed this request` : ''}>
        {changed ? (
          <View>
            {changes.length > 0 ? <QtyTable columns={['before', 'now']} rows={changes} /> : null}
            {changed.note !== request?.note ? <Text className="pt-2 text-sm text-text-secondary">{changed.note ?? 'The note was removed.'}</Text> : null}
            <View className="mt-3 gap-1">
              <PrimaryButton label="Use the new quantities" onPress={() => takeNewQuantities(changed)} />
              <QuietAction label="Back to the slip" onPress={() => setChanged(null)} />
            </View>
          </View>
        ) : null}
      </Sheet>

      <Sheet visible={checkedByBranch !== null} onClose={() => backToKitchen()} title={checkedByBranch ? `${checkedByBranch.outletName} already checked this` : ''}>
        <Text className="text-sm font-semibold text-text-secondary">Saving a change asks them to check it again.</Text>
        <View className="mt-3 gap-1">
          <PrimaryButton label="Edit anyway" onPress={() => { goOn.current = true; setCheckedByBranch(null); }} />
          <QuietAction label="Cancel" onPress={() => backToKitchen()} />
        </View>
      </Sheet>

      <Sheet visible={saved !== null && !slipClosed} onClose={done} title={editing ? 'Send corrected' : 'Sent'}>
        {saved && party ? (
          <View style={{ gap: 14 }}>
            {/* The slip is the sheet's own content: hairlines, no box inside the box. */}
            <View>
              <Text className="text-text-primary" style={{ fontSize: 16, fontWeight: '800' }}>{kitchenName}</Text>
              <Text className="text-text-secondary" style={{ fontSize: 13, fontWeight: '600', marginTop: 2 }}>To {party.name} · {formatDayLabel(saved.entry_date, '')}</Text>
              <View className="border-t border-border-soft" style={{ marginTop: 12, paddingTop: 10, gap: 8 }}>
                {saved.lines.map((l) => {
                  const it = data.itemsById.get(l.item_id);
                  return (
                    <View key={l.id} className="flex-row justify-between" style={{ gap: 10 }}>
                      <Text className="flex-1 text-text-primary" style={{ fontSize: 14, fontWeight: '600' }}>{it?.name ?? 'Item'} · {formatQty(l.qty, it?.unit ?? '')} × {formatMoney(l.price)}</Text>
                      <Text className="text-text-primary" style={{ fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(l.line_total)}</Text>
                    </View>
                  );
                })}
              </View>
              <View className="flex-row justify-between border-t border-border-soft" style={{ marginTop: 12, paddingTop: 10 }}>
                <Text className="text-text-primary" style={{ fontSize: 15, fontWeight: '800' }}>Total</Text>
                <Text className="text-text-primary" style={{ fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(saved.amount)}</Text>
              </View>
              <View className="flex-row justify-between" style={{ marginTop: 4 }}>
                <Text className="text-text-secondary" style={{ fontSize: 13, fontWeight: '600' }}>{party.name} yet to pay</Text>
                <Text className="text-text-secondary" style={{ fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(balanceAfter)}</Text>
              </View>
            </View>
            <View className="flex-row" style={{ gap: 10 }}>
              <View className="flex-1"><GhostButton label="WhatsApp" icon={MessageCircle} tone="primary" onPress={() => void share()} /></View>
              <View className="flex-1"><PrimaryButton label="Done" onPress={done} /></View>
            </View>
          </View>
        ) : null}
      </Sheet>
    </KeyboardAvoider>
  );
}
