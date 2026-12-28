import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/Typography';
import { Notice, PrimaryButton, Sheet, TextField } from '@/components/kitchen/ui';
import { CANCEL_REASON_MIN } from '@/lib/pos/bill-cancel-service';

/**
 * Task 377: the owner's reason for cancelling a settled bill. `onConfirm` returns an error to show,
 * or null when the bill was cancelled. Nothing is cancelled until the reason is written and Cancel
 * bill is pressed; the bill stays on record with who, when and why.
 */
export function CancelBillModal({ visible, invoice, onClose, onConfirm }: {
  visible: boolean; invoice: string; onClose: () => void; onConfirm: (reason: string) => Promise<string | null>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (visible) { setReason(''); setError(null); setSaving(false); } }, [visible]);
  const ready = reason.trim().length >= CANCEL_REASON_MIN;
  const confirm = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    const message = await onConfirm(reason.trim());
    setSaving(false);
    if (message) setError(message);
  };
  return (
    <Sheet visible={visible} onClose={onClose} title={`Cancel ${invoice}`} dirty={reason.trim().length > 0}>
      <View style={{ gap: 4 }}>
        <Text className="text-text-secondary" style={{ fontSize: 13, fontWeight: '600', lineHeight: 18 }}>
          The bill stays on record and leaves the sales.
        </Text>
        <TextField label="Reason" value={reason} onChange={setReason} multiline autoFocus />
        {error ? <Notice text={error} /> : null}
        <View style={{ marginTop: 14 }}>
          <PrimaryButton label="Cancel bill" tone="out" onPress={() => void confirm()} disabled={!ready} loading={saving} reason={ready ? undefined : 'Write a reason'} />
        </View>
      </View>
    </Sheet>
  );
}
