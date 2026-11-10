// The apartment's area on the order form: range buttons on the left (one per price, so a tap is enough), and the exact
// m² on the right for a client who knows it. Above the last range only the exact figure will do (priced per m²).
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  type ApartmentSize,
  AREA_CAPS,
  AREA_RANGES,
  areaText,
  MAX_AREA_M2,
  MIN_AREA_M2,
  parseAreaM2,
  rangeOf,
} from '@shared/pricing';
import { Text } from '@/components/Text';
import { Chip, Field } from '@/components/ui';
import { font, makeStyles, spacing } from '@/theme';

/** A picked range (by the size it prices as), or "over" the last one. */
export type AreaRange = ApartmentSize | 'over';

export type AreaValue = {
  /** What is sent: the exact area, or the picked range's max; null while nothing usable is given. */
  areaM2: number | null;
  exact: boolean;
  /** The exact field holds something that isn't a whole number in range. */
  invalid: boolean;
  /** The chip shown selected. */
  selected: AreaRange | null;
};

/** Reads the picker: a valid exact figure wins over the range; "over" needs the exact figure. */
export function areaValue(range: AreaRange | null, exactText: string): AreaValue {
  const exact = parseAreaM2(exactText);
  if (exact !== null) return { areaM2: exact, exact: true, invalid: false, selected: rangeOf(exact)?.size ?? 'over' };
  const invalid = exactText.trim() !== '';
  if (range && range !== 'over') return { areaM2: AREA_CAPS[range], exact: false, invalid, selected: range };
  return { areaM2: null, exact: true, invalid, selected: range };
}

/** The picker's state for an area already given (an order being edited or booked again). */
export function areaInitial(areaM2: number | null | undefined, exact = true): { range: AreaRange | null; text: string } {
  if (!areaM2) return { range: null, text: '' };
  if (exact) return { range: null, text: String(areaM2) };
  return { range: rangeOf(areaM2)?.size ?? 'over', text: '' };
}

export function FlatAreaPicker({
  range,
  text,
  onRange,
  onText,
  disabled,
}: {
  range: AreaRange | null;
  text: string;
  onRange: (r: AreaRange) => void;
  onText: (t: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const styles = useStyles();
  const v = areaValue(range, text);
  const lastCap = AREA_CAPS['4plus'];
  const chips: { key: AreaRange; label: string }[] = [
    ...AREA_RANGES.map((r) => ({ key: r.size as AreaRange, label: areaText(r.max, false) })),
    { key: 'over', label: `${lastCap}+` },
  ];
  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <View style={styles.side}>
          <Text style={styles.label}>{t('order.area')}</Text>
          <View style={styles.chips}>
            {chips.map((c) => (
              <View key={c.key} style={styles.chipCell}>
                <Chip
                  label={c.label}
                  accessibilityLabel={t('order.areaRangeLabel', { range: c.label })}
                  selected={v.selected === c.key}
                  disabled={disabled}
                  onPress={() => {
                    onRange(c.key);
                    onText(''); // a picked range replaces a typed figure
                  }}
                />
              </View>
            ))}
          </View>
        </View>
        <View style={styles.exact}>
          <Field
            label={t('order.areaExact')}
            placeholder={range === 'over' ? `${lastCap + 1}+` : t('order.areaExactPlaceholder')}
            value={text}
            onChangeText={onText}
            editable={!disabled}
            keyboardType="number-pad"
            inputMode="numeric"
            maxLength={4}
            inputStyle={styles.exactInput}
          />
        </View>
      </View>
      {v.invalid ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {t('order.areaInvalid', { min: MIN_AREA_M2, max: MAX_AREA_M2 })}
        </Text>
      ) : range === 'over' && v.areaM2 === null ? (
        <Text style={styles.error}>{t('order.areaOverNeedsExact', { cap: lastCap })}</Text>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { gap: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  side: { flex: 1, gap: spacing.xs },
  label: { fontSize: font.sm, color: colors.textMuted, fontWeight: '500' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs + 2 },
  chipCell: { width: '30%', flexGrow: 1 },
  exact: { width: 96 },
  exactInput: { textAlign: 'center' },
  error: { color: colors.danger, fontSize: font.sm },
}));
