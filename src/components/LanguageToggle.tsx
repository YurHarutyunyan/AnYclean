import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Text } from '@/components/Text';
import { LANGUAGES } from '@/i18n';
import { colors, font, radius } from '@/theme';

const LABELS = { hy: 'ՀՅ', en: 'EN' } as const;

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
            accessibilityState={{ selected: active }}
            onPress={() => i18n.changeLanguage(lng)}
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
  item: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill },
  itemActive: { backgroundColor: colors.primary },
  text: { fontSize: font.sm, fontWeight: '600', color: colors.primaryDark },
  textActive: { color: '#fff' },
});
