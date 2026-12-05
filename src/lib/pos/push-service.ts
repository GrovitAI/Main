/**
 * Task 349: phone notifications, the app's side. A signed-in phone records its push address so the
 * database's hourly job can reach it, and removes it on sign-out. Browsers have none.
 */
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo';
import { supabase } from '@/lib/pos/supabase';
import { getTenantContext } from '@/lib/pos/tenant-context';
import type { PushScreen } from '@/lib/pos/push-utils';

type Notifications = typeof import('expo-notifications');
export type PushResult = { data: string | null; error: string | null };

/** The address this phone last recorded, to remove at sign-out. */
let registered: string | null = null;

/**
 * The notifications library, or null where it cannot run: a browser, or an installed app built
 * without it (loading it there would close the app).
 */
export function loadNotifications(): Notifications | null {
  if (Platform.OS === 'web') return null;
  try {
    if (!requireOptionalNativeModule('ExpoPushTokenManager')) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- only loaded where its native half exists.
    return require('expo-notifications') as Notifications;
  } catch {
    return null;
  }
}

/** Asks for permission if it has not been answered, then records this phone for whoever is signed in. */
export async function registerForPush(): Promise<PushResult> {
  try {
    const notifications = loadNotifications();
    if (!notifications) return { data: null, error: null };
    // Android shows the permission question only once a channel exists.
    if (Platform.OS === 'android') {
      await notifications.setNotificationChannelAsync('default', { name: 'Alerts', importance: notifications.AndroidImportance.HIGH });
    }
    let permission = await notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) permission = await notifications.requestPermissionsAsync();
    if (!permission.granted) return { data: null, error: null };
    const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
    if (typeof projectId !== 'string') return { data: null, error: 'Notifications are not set up in this build.' };
    const { data: token } = await notifications.getExpoPushTokenAsync({ projectId });
    const { tenant_id, branch_id } = getTenantContext();
    const { error } = await supabase.rpc('push_register', { p_tenant_id: tenant_id, p_branch_id: branch_id, p_token: token, p_platform: Platform.OS });
    if (error) return { data: null, error: 'Notifications could not be turned on.' };
    registered = token;
    return { data: token, error: null };
  } catch {
    return { data: null, error: 'Notifications could not be turned on.' };
  }
}

/** Before signing out: this phone stops getting that login's alerts. Never holds up the sign-out for long. */
export async function unregisterPush(): Promise<PushResult> {
  const token = registered;
  if (!token) return { data: null, error: null };
  registered = null;
  try {
    const { tenant_id, branch_id } = getTenantContext();
    const removal = supabase.rpc('push_unregister', { p_tenant_id: tenant_id, p_branch_id: branch_id, p_token: token });
    const { error } = await Promise.race([removal, new Promise<{ error: Error }>((done) => setTimeout(() => done({ error: new Error('timeout') }), 3000))]);
    return error ? { data: null, error: 'This phone may still get alerts.' } : { data: token, error: null };
  } catch {
    return { data: null, error: 'This phone may still get alerts.' };
  }
}

export type { PushScreen };
