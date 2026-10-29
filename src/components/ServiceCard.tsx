// A service as a card. `summary` (Home): a few lines on what we offer. `full` (Services): what is included and the
// add-ons with what they cover.
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { Card, IconBadge } from '@/components/ui';
import { ADDON_INFO, NOT_INCLUDED, type Service } from '@/lib/services';
import { formatAMD } from '@shared/pricing';
import { colors, font, spacing } from '@/theme';

export function ServiceCard({ service, variant }: { service: Service; variant: 'summary' | 'full' }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const full = variant === 'full';
  const title = t(full ? `services.${service.id}.title` : `services.${service.id}.orderTitle`);

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <IconBadge name={service.icon} tone="solid" />
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
      </View>

      {full ? (
        <>
          <Text style={styles.heading}>{t('order.included')}</Text>
          {service.included.map((key) => (
            <View key={key} style={styles.line}>
              <Icon name={key} size={18} color={colors.primary} />
              <Text style={styles.lineText}>{t(`included.${key}`)}</Text>
            </View>
          ))}
          {service.deep ? (
            <>
              <Text style={styles.heading}>{t('services.general.plus')}</Text>
              {ADDON_INFO.deep.map((n) => (
                <View key={n} style={styles.line}>
                  <Icon name="check" size={18} color={colors.primary} />
                  <Text style={styles.lineText}>{t(`order.addonInfo.deep.${n}`)}</Text>
                </View>
              ))}
            </>
          ) : null}
          <Text style={styles.heading}>{t('notIncluded.title')}</Text>
          {NOT_INCLUDED[service.deep ? 'general' : 'cleaning'].map((n) => (
            <View key={n} style={styles.line}>
              <Icon name="close" size={18} color={colors.textMuted} />
              <Text style={styles.lineText}>{t(`notIncluded.${service.deep ? 'general' : 'cleaning'}.${n}`)}</Text>
            </View>
          ))}
          {service.addons.map((id) => (
            <View key={id} style={styles.addon}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('order.addonInfoLabel', { name: t(`order.addons.${id}`) })}
                accessibilityState={{ expanded: open === id }}
                onPress={() => setOpen(open === id ? null : id)}
                style={({ pressed }) => [styles.line, pressed && styles.pressed]}
              >
                <Icon name={id} size={18} color={colors.primary} />
                <Text style={[styles.lineText, styles.addonName]}>{t(`order.addons.${id}`)}</Text>
                <Icon name={open === id ? 'chevronUp' : 'chevronDown'} size={18} color={colors.textMuted} />
              </Pressable>
              {open === id
                ? ADDON_INFO[id].map((n) => (
                    <Text key={n} style={styles.info}>
                      {`• ${t(`order.addonInfo.${id}.${n}`)}`}
                    </Text>
                  ))
                : null}
            </View>
          ))}
        </>
      ) : (
        service.offers.map((n) => (
          <View key={n} style={styles.line}>
            <Icon name="check" size={18} color={colors.primary} />
            <Text style={styles.lineText}>{t(`services.${service.id}.offer${n}`)}</Text>
          </View>
        ))
      )}

      <View style={styles.footer}>
        <Text style={styles.price}>{t('home.fromPrice', { price: formatAMD(service.fromPrice) })}</Text>
        <Button label={t('services.order')} onPress={() => router.push(service.href)} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  title: { flex: 1, fontSize: font.lg, fontWeight: '600', color: colors.text },
  heading: { fontSize: font.sm, fontWeight: '600', color: colors.textMuted },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineText: { flex: 1, fontSize: font.md, lineHeight: 21, color: colors.text },
  addon: { gap: spacing.xs },
  addonName: { fontWeight: '600' },
  info: { fontSize: font.sm, lineHeight: 19, color: colors.textMuted, paddingLeft: spacing.xl },
  pressed: { opacity: 0.7 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  price: { fontSize: font.md, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
});
