import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { FavouriteCleaner } from '@shared/types';
import { Icon } from '@/components/Icon';
import { ErrorNotice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card } from '@/components/ui';
import { api } from '@/lib/api';
import { selectionFeedback } from '@/lib/haptics';
import { font, makeStyles, spacing, TOUCH_TARGET, useColors } from '@/theme';

/**
 * The heart on a finished job: keep her as a favourite (and take her off again), so the next order can ask for
 * her first. Hidden until the list is known; the server refuses a sixth favourite (`favourites_full`).
 */
export function FavouriteHeart({ cleaner }: { cleaner: { id: number; name: string } }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [favourites, setFavourites] = useState<FavouriteCleaner[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let current = true;
    api
      .favourites()
      .then((list) => current && setFavourites(list))
      .catch(() => {}); // No heart rather than a broken one; the next visit asks again.
    return () => {
      current = false;
    };
  }, []);

  if (!favourites) return null;
  const on = favourites.some((f) => f.id === cleaner.id);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      setFavourites(await (on ? api.removeFavourite(cleaner.id) : api.addFavourite(cleaner.id)));
      selectionFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text style={styles.label}>{on ? t('favourites.isFavourite') : t('favourites.askAgain')}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: on, busy }}
          accessibilityLabel={t(on ? 'favourites.remove' : 'favourites.add', { name: cleaner.name })}
          disabled={busy}
          onPress={toggle}
          style={styles.heart}
        >
          <Icon name={on ? 'heart' : 'heartEmpty'} size={26} color={on ? colors.danger : colors.textMuted} />
        </Pressable>
      </View>
      <ErrorNotice error={error} />
    </Card>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  card: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  label: { fontSize: font.md, fontWeight: '600', color: colors.text },
  heart: { width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
}));
