import { supabase } from './supabase';
import { getTenantContext } from './tenant-context';
import type { ServiceResult } from './settlement-service';

export type Printer = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name: string;
  type: string;             // e.g. 'epson_thermal'
  connection: string;       // 'printnode' | 'agent' | 'network' | 'usb'
  ip_address: string | null; // PrintNode id, the Windows name for 'agent', or an IP address
  port: number;             // default 9100
  paper_width: string;      // '80mm' | '58mm'
  printer_role: string;     // 'bill' | 'kitchen'
  is_default: boolean;
  is_active: boolean;
  created_at?: string;
};

/**
 * Fetches all active or configured printers for the current tenant and branch.
 */
export async function fetchPrinters(): Promise<ServiceResult<Printer[]>> {
  try {
    const { tenant_id, branch_id } = getTenantContext();

    const { data, error } = await supabase
      .from('printers')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id)
      .order('name', { ascending: true });

    if (error) {
      return { data: null, error: 'Unable to load printers from database.' };
    }

    return { data: (data ?? []) as Printer[], error: null };
  } catch {
    return { data: null, error: 'Unable to load printers from database.' };
  }
}

/** How long a branch's printer rows are reused before the database is asked again. */
const PRINTER_CACHE_MS = 5 * 60_000;
let printerCache: { key: string; printers: Printer[]; resolvedAt: number } | null = null;

/** Settings changes call this so the next print reads the new configuration. */
export function clearPrinterCache(): void {
  printerCache = null;
}

/**
 * The branch's printers, read from the database at most once every five
 * minutes. Printing a bill or KOT used to wait for this read every time before
 * the job could be sent. A transient read failure keeps the earlier answer so
 * a bill still prints. `cached` says whether the rows came from memory, so a
 * refused job can reload them (a printer may have changed on another device).
 */
export async function fetchPrintersCached(forceFresh = false): Promise<ServiceResult<Printer[]> & { cached: boolean }> {
  const { tenant_id, branch_id } = getTenantContext();
  const key = tenant_id + ':' + branch_id;
  const now = Date.now();
  if (!forceFresh && printerCache?.key === key && now - printerCache.resolvedAt < PRINTER_CACHE_MS) {
    return { data: printerCache.printers, error: null, cached: true };
  }
  const result = await fetchPrinters();
  if (result.error || !result.data) {
    if (printerCache?.key === key) return { data: printerCache.printers, error: null, cached: true };
    return { ...result, cached: false };
  }
  printerCache = { key, printers: result.data, resolvedAt: now };
  return { data: result.data, error: null, cached: false };
}

/** Windows' own "printers" that write a file instead of paper. */
export const FILE_PRINTER = /print to pdf|xps document writer|onenote|^fax$|^send to|anydesk/i;

const nameKey = (name: string): string => name.trim().toLowerCase();

/**
 * Task 375: the PrintNode printers worth saving. PrintNode lists the same till printer once for
 * every computer it was ever set up on, so one whose name this branch already has, one that only
 * writes a file, and a repeat inside the list itself are left out.
 */
export function newPrintNodePrinters<T extends { id: number; name: string }>(found: readonly T[], saved: readonly Pick<Printer, 'name' | 'ip_address'>[]): T[] {
  const taken = new Set(saved.map((row) => nameKey(row.name)));
  const fresh: T[] = [];
  for (const p of found) {
    const key = nameKey(p.name);
    if (FILE_PRINTER.test(p.name.trim()) || taken.has(key)) continue;
    taken.add(key);
    fresh.push(p);
  }
  return fresh;
}

/** True when another printer in use here already has this name, which the till cannot tell apart. */
export function nameInUse(name: string, id: string | undefined, rows: readonly Pick<Printer, 'id' | 'name' | 'is_active'>[]): boolean {
  return rows.some((row) => row.is_active && row.id !== id && nameKey(row.name) === nameKey(name));
}

/**
 * Saves a new printer configuration or updates an existing one.
 */
export async function savePrinter(
  input: Omit<Printer, 'tenant_id' | 'branch_id' | 'id'> & { id?: string }
): Promise<ServiceResult<Printer>> {
  clearPrinterCache();
  try {
    const { tenant_id, branch_id } = getTenantContext();

    if (input.is_active) {
      const { data: rows, error: rowsError } = await supabase
        .from('printers')
        .select('id, name, is_active')
        .eq('tenant_id', tenant_id)
        .eq('branch_id', branch_id)
        .eq('is_active', true);
      if (rowsError) return { data: null, error: 'Unable to save printer configuration.' };
      if (nameInUse(input.name, input.id, (rows ?? []) as Pick<Printer, 'id' | 'name' | 'is_active'>[])) {
        return { data: null, error: 'A printer with this name is already in use here. Switch that one off first.' };
      }
    }

    const payload = {
      tenant_id,
      branch_id,
      name: input.name,
      type: input.type,
      connection: input.connection,
      ip_address: input.ip_address,
      port: input.port,
      paper_width: input.paper_width,
      printer_role: input.printer_role,
      is_default: input.is_default,
      is_active: input.is_active,
    };

    if (input.id) {
      // If setting this one as default, unset other default printers with the same role first
      if (input.is_default) {
        await supabase
          .from('printers')
          .update({ is_default: false })
          .eq('tenant_id', tenant_id)
          .eq('branch_id', branch_id)
          .eq('printer_role', input.printer_role);
      }

      const { data, error } = await supabase
        .from('printers')
        .update(payload)
        .eq('id', input.id)
        .eq('tenant_id', tenant_id)
        .eq('branch_id', branch_id)
        .select('*')
        .single();

      if (error) {
        return { data: null, error: 'Unable to update printer configuration.' };
      }

      return { data: data as Printer, error: null };
    } else {
      // If setting this one as default, unset other default printers with the same role first
      if (input.is_default) {
        await supabase
          .from('printers')
          .update({ is_default: false })
          .eq('tenant_id', tenant_id)
          .eq('branch_id', branch_id)
          .eq('printer_role', input.printer_role);
      }

      const { data, error } = await supabase
        .from('printers')
        .insert(payload)
        .select('*')
        .single();

      if (error) {
        return { data: null, error: 'Unable to save printer configuration.' };
      }

      return { data: data as Printer, error: null };
    }
  } catch {
    return { data: null, error: 'Unable to save printer configuration.' };
  }
}

/**
 * Deletes a printer configuration.
 */
export async function deletePrinter(id: string): Promise<ServiceResult<void>> {
  clearPrinterCache();
  try {
    const { tenant_id, branch_id } = getTenantContext();

    const { error } = await supabase
      .from('printers')
      .delete()
      .eq('id', id)
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id);

    if (error) {
      return { data: null, error: 'Unable to delete printer.' };
    }

    return { data: undefined, error: null };
  } catch {
    return { data: null, error: 'Unable to delete printer.' };
  }
}

/**
 * Synchronizes discovered PrintNode printers with the database.
 * Inserts new ones as disabled and updates names/hostnames of existing ones.
 */
export async function syncPrintNodePrinters(
  pnPrinters: { id: number; name: string; computer?: { name: string } }[]
): Promise<ServiceResult<void>> {
  clearPrinterCache();
  try {
    const { tenant_id, branch_id } = getTenantContext();

    // 1. Fetch existing configured printers from DB
    const { data: existing, error } = await supabase
      .from('printers')
      .select('*')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id);

    if (error) {
      return { data: null, error: 'Failed to fetch existing printers for sync.' };
    }

    const existingPrinters = (existing ?? []) as Printer[];

    // 2. Loop and sync: a printer this branch already has by name is not added again.
    const addable = new Set(newPrintNodePrinters(pnPrinters, existingPrinters).map((p) => p.id));
    for (const p of pnPrinters) {
      const pIdStr = String(p.id);
      const matched = existingPrinters.find(x => x.ip_address === pIdStr);
      if (!matched && !addable.has(p.id)) continue;

      if (matched) {
        // Update name and OS printer hostname if changed
        const { error: updateErr } = await supabase
          .from('printers')
          .update({
            name: p.name,
          })
          .eq('id', matched.id)
          .eq('tenant_id', tenant_id)
          .eq('branch_id', branch_id);

        if (updateErr) {
          console.warn('[Printer DB] Sync update failed for printer ID:', p.id, updateErr);
        }
      } else {
        // Insert new printer configuration (disabled by default)
        const { error: insertErr } = await supabase
          .from('printers')
          .insert({
            tenant_id,
            branch_id,
            name: p.name,
            type: 'epson_thermal',
            connection: 'printnode',
            ip_address: pIdStr,
            port: 9100,
            paper_width: '80mm',
            printer_role: 'bill',
            is_default: false,
            is_active: false,
          });

        if (insertErr) {
          console.warn('[Printer DB] Sync insert failed for printer ID:', p.id, insertErr);
        }
      }
    }

    return { data: undefined, error: null };
  } catch (err) {
    console.error('syncPrintNodePrinters failed', err);
    return { data: null, error: 'Unable to sync PrintNode printers. Please try again.' };
  }
}

/**
 * Task 360: saves the printers the print agent found on this computer, switched
 * off. One that is already listed under the same name (usually from PrintNode)
 * is left alone: it prints through the agent on this computer by itself.
 */
export async function syncAgentPrinters(names: string[]): Promise<ServiceResult<void>> {
  clearPrinterCache();
  try {
    const { tenant_id, branch_id } = getTenantContext();

    const { data, error } = await supabase
      .from('printers')
      .select('name, connection, ip_address')
      .eq('tenant_id', tenant_id)
      .eq('branch_id', branch_id);

    if (error) {
      return { data: null, error: 'Unable to add the printers on this computer.' };
    }

    const known = new Set<string>();
    for (const row of (data ?? []) as Pick<Printer, 'name' | 'connection' | 'ip_address'>[]) {
      known.add(row.name.trim().toLowerCase());
      if (row.connection === 'agent' && row.ip_address) known.add(row.ip_address.trim().toLowerCase());
    }
    const fresh = names.filter((name) => !FILE_PRINTER.test(name.trim()) && !known.has(name.trim().toLowerCase()));
    if (fresh.length === 0) return { data: undefined, error: null };

    const { error: insertError } = await supabase.from('printers').insert(
      fresh.map((name) => ({
        tenant_id,
        branch_id,
        name,
        type: 'epson_thermal',
        connection: 'agent',
        ip_address: name,
        port: 9100,
        paper_width: '80mm',
        printer_role: 'bill',
        is_default: false,
        is_active: false,
      }))
    );
    if (insertError) {
      return { data: null, error: 'Unable to add the printers on this computer.' };
    }

    return { data: undefined, error: null };
  } catch {
    return { data: null, error: 'Unable to add the printers on this computer.' };
  }
}
