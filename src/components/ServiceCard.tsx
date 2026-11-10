// A service as a card. `summary` (Home): a few lines on what we offer. `full` (Services): what is included and the
// add-ons with what they cover. Every section starts closed; the client opens the ones she wants.
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { Card, IconBadge } from '@/components/ui';
import { ADDON_INFO, NOT_INCLUDED, type Service } from '@/lib/services';
import { formatAMD } from '@shared/pricing';
import { font, makeStyles, spacing, useColors } from '@/theme';

export function ServiceCard({ service, variant }: { service: Service; variant: 'summary' | 'full' }) {
  const colors = useColors();
  const styles = useStyles();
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

      {full ? <Footer service={service} /> : null}

      {full ? (
        <>
          <Collapsible title={t('order.included')}>
            {service.included.map((key) => (
              <View key={key} style={styles.line}>
                <Icon name="check" size={18} color={colors.primary} />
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
          </Collapsible>
          <Collapsible title={t('notIncluded.title')}>
            {NOT_INCLUDED[service.deep ? 'general' : 'cleaning'].map((n) => (
              <View key={n} style={styles.line}>
                <Icon name="close" size={18} color={colors.textMuted} />
                <Text style={styles.lineText}>{t(`notIncluded.${service.deep ? 'general' : 'cleaning'}.${n}`)}</Text>
              </View>
            ))}
          </Collapsible>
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

      {full ? null : <Footer service={service} />}
    </Card>
  );
}

// "from <price>" and the Order button; on the full card they sit right under the title.
function Footer({ service }: { service: Service }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.footer}>
      <Text style={styles.price}>{t('home.fromPrice', { price: formatAMD(service.fromPrice) })}</Text>
      <Button label={t('services.order')} onPress={() => router.push(service.href)} />
    </View>
  );
}

// A titled section of the card that expands and collapses.
function Collapsible({ title, initiallyOpen = false, children }: { title: string; initiallyOpen?: boolean; children: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View style={styles.section}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => [styles.line, pressed && styles.pressed]}
      >
        <Text style={[styles.heading, styles.flex]}>{title}</Text>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={18} color={colors.textMuted} />
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  card: { gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  title: { flex: 1, fontSize: font.lg, fontWeight: '600', color: colors.text },
  heading: { fontSize: font.sm, fontWeight: '600', color: colors.textMuted },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineText: { flex: 1, fontSize: font.md, lineHeight: 21, color: colors.text },
  section: { gap: spacing.sm },
  flex: { flex: 1 },
  addon: { gap: spacing.xs },
  addonName: { fontWeight: '600' },
  info: { fontSize: font.sm, lineHeight: 19, color: colors.textMuted, paddingLeft: spacing.xl },
  pressed: { opacity: 0.7 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  price: { fontSize: font.md, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
}));
