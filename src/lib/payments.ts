import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { api } from '@/lib/api';

/**
 * Where the payment page sends the client back. A route of its own (app/payment-return.tsx) rather than the
 * order screen, so a deep link on Android can't open a second copy of the order screen on top of the first.
 */
export function paymentReturnUrl(orderId: number): string {
  return Linking.createURL('/payment-return', { queryParams: { order: String(orderId) } });
}

/**
 * Pays an order by card: with a saved card it is charged at once, otherwise the payment page opens.
 * On phones it opens in an in-app browser and resolves when the client comes back; the order screen then shows
 * the result from the server. On the web it leaves for the payment page in the same tab (a popup opened after
 * the request would be blocked) and the payment page brings the client back to the order.
 */
export async function payForOrder(orderId: number): Promise<void> {
  const returnUrl = paymentReturnUrl(orderId);
  // A saved card pays in one tap, with no page. If it can't be read, the payment page is used as before.
  const saved = await api.getCard().catch(() => null);
  const { url } = await api.pay(orderId, returnUrl, !!saved?.card);
  if (!url) return;
  if (Platform.OS === 'web') {
    window.location.assign(url);
    return;
  }
  await WebBrowser.openAuthSessionAsync(url, returnUrl);
}
