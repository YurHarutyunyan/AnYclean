// Where a cleaner works: all of Yerevan or some of its districts, and/or provinces outside Yerevan.
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { DISTRICT_NAMES, type District, PROVINCES, YEREVAN_DISTRICTS } from '@shared/districts';
import { Chip, Section } from '@/components/ui';
import { spacing } from '@/theme';

export function AreaPicker({ value, onChange }: { value: District[]; onChange: (next: District[]) => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'hy' | 'ru';
  const name = (d: District) => DISTRICT_NAMES[d][lang] ?? DISTRICT_NAMES[d].en;
  const wholeYerevan = YEREVAN_DISTRICTS.every((d) => value.includes(d));

  const toggle = (d: District) => onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d]);
  const toggleYerevan = () => {
    const others = value.filter((d) => !(YEREVAN_DISTRICTS as readonly District[]).includes(d));
    onChange(wholeYerevan ? others : [...others, ...YEREVAN_DISTRICTS]);
  };

  return (
    <>
      <Section title={t('cleaner.yerevanTitle')} hint={t('cleaner.yerevanHint')}>
        <View style={styles.chips}>
          <Chip label={t('cleaner.wholeYerevan')} selected={wholeYerevan} onPress={toggleYerevan} />
          {YEREVAN_DISTRICTS.map((d) => (
            <Chip key={d} label={name(d)} selected={value.includes(d)} onPress={() => toggle(d)} />
          ))}
        </View>
      </Section>
      <Section title={t('cleaner.provincesTitle')} hint={t('cleaner.provincesHint')}>
        <View style={styles.chips}>
          {PROVINCES.map((d) => (
            <Chip key={d} label={name(d)} selected={value.includes(d)} onPress={() => toggle(d)} />
          ))}
        </View>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
