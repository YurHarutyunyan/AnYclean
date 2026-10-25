import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { LANGUAGES, setLanguage } from '@/i18n';
import { colors, font, radius } from '@/theme';

const LABELS = { hy: 'ՀՅ', ru: 'RU', en: 'EN' } as const;
// Each language's own name, so a screen reader announces it in a form its speaker recognizes.
const NAMES = { hy: 'Հայերեն', ru: 'Русский', en: 'English' } as const;

export function LanguageToggle() {
  const { i18n } = useTranslation();
  return (
    <View style={styles.wrap}>
      {LANGUAGES.map((lng) => {
        const active = i18n.language === lng;
        return (
          <Pressable
            key={lng}
            accessibilityRole="button"
            accessibilityLabel={NAMES[lng]}
            accessibilityLanguage={lng}
            accessibilityState={{ selected: active }}
            onPress={() => void setLanguage(lng)}
            // The pill is compact to fit tight headers; the slop brings the touch target to ~44pt.
            hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
            style={[styles.item, active && styles.itemActive]}
          >
            <Text style={[styles.text, active && styles.textActive]}>{LABELS[lng]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', backgroundColor: colors.primarySoft, borderRadius: radius.pill, padding: 3 },
  item: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: radius.pill, minWidth: 34, alignItems: 'center' },
  itemActive: { backgroundColor: colors.primary },
  text: { fontSize: font.sm, fontWeight: '600', color: colors.primaryDark },
  textActive: { color: '#fff' },
});
