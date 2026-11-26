import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getExpoPushToken } from './fcm-service';
import { supabase } from './supabase';

const scope = '/shop-alerts/';

async function getShopPushRegistration() {
  const registration = await navigator.serviceWorker.register('/shop-alerts-sw.js', { scope });
  if (registration.active) return registration;
  const worker = registration.installing ?? registration.waiting;
  if (!worker) throw new Error('Could not start the notification service.');
  await new Promise<void>((resolve, reject) => {
    const onStateChange = () => {
      if (worker.state === 'activated') finish();
      if (worker.state === 'redundant') finish(new Error('Could not start the notification service.'));
    };
    const timeout = setTimeout(() => finish(new Error('Notification setup timed out. Try again.')), 8000);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', onStateChange);
      if (error) reject(error);
      else resolve();
    };
    worker.addEventListener('statechange', onStateChange);
    onStateChange();
  });
  return registration;
}

async function subscribeOnWeb() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Open the installed UniLink app or a browser that supports push notifications.');
  }
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error('Allow UniLink notifications in your browser or phone settings.');
  }
  const registration = await getShopPushRegistration();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const response = await fetch(`${url}/functions/v1/shop-weekly-reports`);
    if (!response.ok) throw new Error('The notification service is unavailable. Try again.');
    const { publicKey } = await response.json();
    const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/');
    const applicationServerKey = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  }
  return JSON.stringify(subscription);
}

export async function enableShopReportNotifications(shopId: string) {
  const token = Platform.OS === 'web' ? await subscribeOnWeb() : await getExpoPushToken();
  if (!token) throw new Error('Allow UniLink notifications in your phone settings and try again.');
  const { error } = await supabase.from('shop_report_devices').upsert({
    shop_id: shopId, token, platform: Platform.OS,
  }, { onConflict: 'shop_id,token', ignoreDuplicates: true });
  if (error) throw new Error('This device could not be linked to your shop. Sign in and try again.');
}

export async function removeShopReportNotifications(shopId: string) {
  let token: string | undefined;
  if (Platform.OS === 'web') {
    if (!('serviceWorker' in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration(scope);
    if (registration?.scope !== new URL(scope, window.location.origin).href) return;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) token = JSON.stringify(subscription);
  } else if ((await Notifications.getPermissionsAsync()).granted) {
    token = (await getExpoPushToken()) ?? undefined;
  }
  if (token) await supabase.from('shop_report_devices').delete().eq('shop_id', shopId).eq('token', token);
}
