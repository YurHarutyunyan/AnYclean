import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { FavouriteCleaner } from '@shared/types';
import { Text } from '@/components/Text';
import { Chip } from '@/components/ui';
import { font, makeStyles, spacing } from '@/theme';

/**
 * "Prefer: [Anna] [Mariam] [Any cleaner]" on the order form: which favourite is offered the job first.
 * Nothing when the client has no favourites. `value` null = any cleaner (the default).
 */
export function PreferredCleaner({
  favourites,
  value,
  onChange,
}: {
  favourites: FavouriteCleaner[];
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (favourites.length === 0) return null;
  return (
    <View style={styles.box}>
      <View style={styles.row}>
        {favourites.map((f) => (
          <Chip key={f.id} label={f.name} selected={value === f.id} onPress={() => onChange(f.id)} />
        ))}
        <Chip label={t('favourites.any')} selected={value === null} onPress={() => onChange(null)} />
      </View>
      {value !== null ? <Text style={styles.note}>{t('favourites.hint')}</Text> : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: spacing.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  note: { fontSize: font.sm, color: colors.textMuted, lineHeight: 18 },
}));
