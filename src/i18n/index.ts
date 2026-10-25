import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './en.json';
import hy from './hy.json';

export const LANGUAGES = ['hy', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

const deviceLang = getLocales()[0]?.languageCode;

// eslint-disable-next-line import/no-named-as-default-member -- .use() on the default instance is i18next's documented setup
i18n.use(initReactI18next).init({
  resources: { hy: { translation: hy }, en: { translation: en } },
  lng: deviceLang === 'en' ? 'en' : 'hy',
  fallbackLng: 'hy',
  interpolation: { escapeValue: false },
});

export default i18n;
