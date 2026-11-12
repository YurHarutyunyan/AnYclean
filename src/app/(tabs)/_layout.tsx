// The bottom menu: Home, Services, Orders and Profile. Every other screen (order, map, cleaner...) is a stack screen
// above these tabs (see the root layout), so the bar is hidden there.
import { Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ScreenBackdrop } from '@/components/CleanerBackdrop';
import { Icon, type IconName } from '@/components/Icon';
import { LanguageToggle } from '@/components/LanguageToggle';
import { cyrillicFonts, fonts, useColors } from '@/theme';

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
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const ru = i18n.language === 'ru';
  const labelStyle = { fontFamily: ru ? cyrillicFonts[fonts.medium] : fonts.medium, fontSize: TAB_LABEL_SIZE, lineHeight: 18 };
  return (
    <Tabs
      screenLayout={({ children }) => <ScreenBackdrop>{children}</ScreenBackdrop>}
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
        tabBarLabelStyle: labelStyle,
        headerStyle: { backgroundColor: colors.bg },
        headerShadowVisible: false,
        headerTintColor: colors.text,
        headerTitleStyle: { fontFamily: ru ? cyrillicFonts[fonts.semibold] : fonts.semibold, fontSize: 17 },
        headerRight: () => <LanguageToggle inHeader />,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      {TABS.map(({ name, icon }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: t(`tabs.${name}`),
            // Shrinks rather than cut: the Armenian "Services" is wider than a tab on a 360 dp phone.
            tabBarLabel: ({ color }) => (
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[labelStyle, { color }]}>
                {t(`tabs.${name}`)}
              </Text>
            ),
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
