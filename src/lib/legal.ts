import * as WebBrowser from 'expo-web-browser';

import { currentLanguage } from '@/i18n';
import { API_URL } from '@/lib/api';

export type LegalDoc = 'terms' | 'privacy';

/** The server's support page (also at /legal/support), in the app's language. */
export const supportUrl = () => `${API_URL}/support?lang=${currentLanguage()}`;

/** The server's page for the terms or the privacy policy, in the app's language. */
export function legalUrl(doc: LegalDoc): string {
  return `${API_URL}/legal/${doc}?lang=${currentLanguage()}`;
}

/** Opens the terms or the privacy policy in an in-app browser (a new tab on the web). */
export function openLegal(doc: LegalDoc) {
  WebBrowser.openBrowserAsync(legalUrl(doc)).catch(console.warn);
}

/** Opens the support page (how to get help and how to reach us) in an in-app browser. */
export function openSupport() {
  WebBrowser.openBrowserAsync(supportUrl()).catch(console.warn);
}
