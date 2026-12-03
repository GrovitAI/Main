import { Platform } from 'react-native';
import { kitchenInvoiceHtml } from '@/lib/pos/kitchen-invoice-utils';
import { itemSummaryHtml, statementHtml, type ItemSummaryDocument, type StatementDocument } from '@/lib/pos/kitchen-statement-utils';
import type { KitchenInvoice } from '@/lib/pos/kitchen-invoice-types';
import type { ServiceResult } from '@/lib/pos/kitchen-types';

/**
 * Web prints from a hidden frame inside the page, so no pop-up window is opened
 * and pop-up blockers never interfere. Call it straight from the tap: the
 * invoice is already loaded (the preview fetched fresh status). The logo is
 * inline; print() waits only for it to decode, so it is never missing.
 */
export async function printInPage(html: string): Promise<ServiceResult<boolean>> {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(frame);
  const view = frame.contentWindow;
  if (!view) { frame.remove(); return { data: null, error: 'Unable to open the print dialog. Please try again.' }; }
  view.document.open(); view.document.write(html); view.document.close();
  let removed = false;
  const remove = (): void => { if (!removed) { removed = true; frame.remove(); } };
  view.addEventListener('afterprint', () => setTimeout(remove, 500), { once: true });
  setTimeout(remove, 60000);
  await Promise.all(Array.from(view.document.images).map((img) => img.decode().catch(() => undefined)));
  view.focus(); view.print();
  return { data: true, error: null };
}

/** Web prints the page; a phone makes a PDF file and opens its share sheet. */
async function printOrShare(html: string, dialogTitle: string): Promise<ServiceResult<boolean>> {
  if (Platform.OS === 'web') return printInPage(html);
  const Print = await import('expo-print'); const Sharing = await import('expo-sharing');
  if (!await Sharing.isAvailableAsync()) return { data: null, error: 'PDF sharing is unavailable on this device.' };
  const file = await Print.printToFileAsync({ html });
  await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', UTI: '.pdf', dialogTitle });
  return { data: true, error: null };
}

/** Print / Save PDF on web; Share PDF on a phone (needs a build with expo-print and expo-sharing). */
export async function printKitchenInvoice(invoice: KitchenInvoice, checkedAt: Date): Promise<ServiceResult<boolean>> {
  try {
    // Task 309: the badge is loaded here, not with the app.
    const { PRINT_LOGO_DATA_URI } = await import('@/lib/pos/kitchen-print-logo');
    const html = kitchenInvoiceHtml(invoice, checkedAt, PRINT_LOGO_DATA_URI);
    return await printOrShare(html, 'Kitchen invoice');
  } catch { return { data: null, error: 'Unable to print the invoice. Please try again.' }; }
}

/** Task 343: a branch's or vendor's month statement, by the same print and share path. */
export async function printKitchenStatement(document: StatementDocument): Promise<ServiceResult<boolean>> {
  try {
    const { PRINT_LOGO_DATA_URI } = await import('@/lib/pos/kitchen-print-logo');
    return await printOrShare(statementHtml(document, PRINT_LOGO_DATA_URI), `${document.partyName} statement`);
  } catch { return { data: null, error: 'Unable to make the statement. Please try again.' }; }
}

/** Task 344: what a branch was sent in a month, item by item. */
export async function printKitchenItemSummary(document: ItemSummaryDocument): Promise<ServiceResult<boolean>> {
  try {
    const { PRINT_LOGO_DATA_URI } = await import('@/lib/pos/kitchen-print-logo');
    return await printOrShare(itemSummaryHtml(document, PRINT_LOGO_DATA_URI), `${document.partyName} items sent`);
  } catch { return { data: null, error: 'Unable to make the item list. Please try again.' }; }
}
