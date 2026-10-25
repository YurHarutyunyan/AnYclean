import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';

import { api } from '@/lib/api';

/**
 * Opens the card payment page for an order in an in-app browser.
 * Resolves when the client comes back; the order screen then shows the result from the server.
 */
export async function payForOrder(orderId: number): Promise<void> {
  const returnUrl = Linking.createURL(`/order/${orderId}`);
  const { url } = await api.pay(orderId, returnUrl);
  await WebBrowser.openAuthSessionAsync(url, returnUrl);
}
