import { getLocales } from 'expo-localization';
import i18n, { changeLanguage } from 'i18next';
import { initReactI18next } from 'react-i18next';

import { loadLanguage, loadLanguageSync, saveLanguage } from '@/lib/languageStorage';
import en from './en.json';
import hy from './hy.json';
import ru from './ru.json';

export const LANGUAGES = ['hy', 'ru', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language);

const deviceLang = getLocales()[0]?.languageCode;
const savedLang = loadLanguageSync(); // web only; native loads it in restoreLanguage()

// eslint-disable-next-line import/no-named-as-default-member -- .use() on the default instance is i18next's documented setup
i18n.use(initReactI18next).init({
  resources: { hy: { translation: hy }, ru: { translation: ru }, en: { translation: en } },
  lng: isLanguage(savedLang) ? savedLang : isLanguage(deviceLang) ? deviceLang : 'hy',
  fallbackLng: 'hy',
  supportedLngs: LANGUAGES,
  interpolation: { escapeValue: false },
});

/** Applies the language saved on this device, if any. The root layout waits for it before rendering. */
export async function restoreLanguage(): Promise<void> {
  const saved = await loadLanguage();
  if (isLanguage(saved) && saved !== i18n.language) await changeLanguage(saved);
}

/** Switches the language and remembers the choice for the next launch. */
export async function setLanguage(lang: Language): Promise<void> {
  await changeLanguage(lang);
  await saveLanguage(lang);
}

/** The current language, narrowed to one the app supports. */
export function currentLanguage(): Language {
  return isLanguage(i18n.language) ? i18n.language : 'hy';
}

export default i18n;
