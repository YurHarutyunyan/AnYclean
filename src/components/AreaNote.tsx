// Under the area field: says when the area, not the rooms, sets the price (a 2-room flat of 92 m² is priced as 3 rooms).
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AREA_CAPS, type ApartmentSize, pricedSize } from '@shared/pricing';
import { Icon } from '@/components/Icon';
import { Text } from '@/components/Text';
import { font, makeStyles, spacing, useColors } from '@/theme';

export function AreaNote({ size, areaM2 }: { size: ApartmentSize; areaM2: number }) {
  const { t } = useTranslation();
  const colors = useColors();
  const styles = useStyles();
  const pricedAs = pricedSize(size, areaM2);
  const cap = AREA_CAPS['4plus'];
  const text =
    areaM2 > cap
      ? t('order.areaPricedLarge', { extra: areaM2 - cap, cap })
      : pricedAs !== size
        ? t('order.areaPricedAs', { size: t(`order.sizesLong.${pricedAs}`) })
        : null;
  if (!text) return null;
  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      <Icon name="info" size={18} color={colors.primary} />
      <Text style={styles.text}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  text: { flex: 1, fontSize: font.sm, color: colors.text, lineHeight: 18 },
}));
