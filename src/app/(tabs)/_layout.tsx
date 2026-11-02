// The bottom menu: Home, Services, Orders and Profile. Every other screen (order, map, cleaner...) is a stack screen
// above these tabs (see the root layout), so the bar is hidden there.
import { Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Icon, type IconName } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { colors, cyrillicFonts, font, fonts } from '@/theme';

export const TABS: { name: string; icon: IconName }[] = [
  { name: 'index', icon: 'home' },
  { name: 'services', icon: 'grid' },
  { name: 'history', icon: 'clock' },
  { name: 'profile', icon: 'person' },
];

export default function TabLayout() {
  const { t, i18n } = useTranslation();
  const ru = i18n.language === 'ru';
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarLabelStyle: { fontFamily: ru ? cyrillicFonts[fonts.medium] : fonts.medium, fontSize: font.xs },
        headerStyle: { backgroundColor: colors.bg },
        headerShadowVisible: false,
        headerTintColor: colors.text,
        headerTitleStyle: { fontFamily: ru ? cyrillicFonts[fonts.semibold] : fonts.semibold, fontSize: 17 },
        headerRight: () => <LanguageToggle />,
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
