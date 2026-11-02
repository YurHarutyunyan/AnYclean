// The bottom menu: Home, Services, History and Profile. Every other screen (order, map, cleaner...) is a stack screen
// above these tabs (see the root layout), so the bar is hidden there.
import { Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, type IconName } from '@/components/Icon';
import { HEADER_RIGHT_STYLE, LanguageToggle } from '@/components/LanguageToggle';
import { colors, cyrillicFonts, fonts } from '@/theme';

export const TABS: { name: string; icon: IconName }[] = [
  { name: 'index', icon: 'home' },
  { name: 'services', icon: 'grid' },
  { name: 'history', icon: 'clock' },
  { name: 'profile', icon: 'person' },
];

// Icon (24) + label line (12pt text, 18 line height, taller for Armenian/Cyrillic glyphs) + padding; the bottom safe-area
// inset is added on top so the label is never cut off by the bar's edge or the home indicator.
export const TAB_BAR_CONTENT_HEIGHT = 60;
export const TAB_LABEL_SIZE = 12;

export default function TabLayout() {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const ru = i18n.language === 'ru';
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          height: TAB_BAR_CONTENT_HEIGHT + insets.bottom,
          paddingTop: 6,
          paddingBottom: insets.bottom + 4,
        },
        tabBarLabelStyle: { fontFamily: ru ? cyrillicFonts[fonts.medium] : fonts.medium, fontSize: TAB_LABEL_SIZE, lineHeight: 18 },
        headerStyle: { backgroundColor: colors.bg },
        headerShadowVisible: false,
        headerTintColor: colors.text,
        headerTitleStyle: { fontFamily: ru ? cyrillicFonts[fonts.semibold] : fonts.semibold, fontSize: 17 },
        headerRight: () => <LanguageToggle />,
        headerRightContainerStyle: HEADER_RIGHT_STYLE,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      {TABS.map(({ name, icon }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: t(`tabs.${name}`),
            tabBarLabel: t(`tabs.${name}`),
            tabBarAccessibilityLabel: t(`tabs.${name}`),
            // Home draws its own top bar (greeting and language).
            headerShown: name !== 'index',
            tabBarIcon: ({ focused }) => <Icon name={icon} size={24} color={focused ? colors.primary : colors.textMuted} />,
          }}
        />
      ))}
    </Tabs>
  );
}
