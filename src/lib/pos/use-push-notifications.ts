/**
 * Task 349: records the phone once someone is signed in, shows alerts that arrive while the app is
 * open, and opens the right screen when one is tapped (also when the tap started the app).
 */
import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { loadNotifications, registerForPush } from '@/lib/pos/push-service';
import { pushHref } from '@/lib/pos/push-utils';
import { useSessionStore } from '@/lib/pos/use-session-store';

export function usePushNotifications(ready: boolean): void {
  const session = useSessionStore((state) => state.session);
  const login = session ? `${session.tenantId}:${session.branchId}:${session.userId}` : null;
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (ready && login) void registerForPush();
  }, [ready, login]);

  useEffect(() => {
    const notifications = loadNotifications();
    if (!notifications) return;
    notifications.setNotificationHandler({
      handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
    });
    const opened = notifications.getLastNotificationResponse();
    if (opened) {
      setPending(pushHref(opened.notification.request.content.data));
      notifications.clearLastNotificationResponse();
    }
    const tapped = notifications.addNotificationResponseReceivedListener((response) => {
      setPending(pushHref(response.notification.request.content.data));
      notifications.clearLastNotificationResponse();
    });
    return () => tapped.remove();
  }, []);

  // After the start-up redirect has placed the person, so it does not replace the tapped screen.
  useEffect(() => {
    if (!ready || !login || !pending) return;
    const timer = setTimeout(() => {
      router.push(pending as never);
      setPending(null);
    }, 400);
    return () => clearTimeout(timer);
  }, [ready, login, pending]);
}
