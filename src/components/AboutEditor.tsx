import { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { ABOUT_MAX, ABOUT_SHOWN, type CleanerSelf } from '@shared/types';
import { Button } from '@/components/Button';
import { ErrorNotice, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Field } from '@/components/ui';
import { api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { font, makeStyles, spacing } from '@/theme';

/** A few words about herself that clients see on her card (the first ABOUT_SHOWN characters), with a counter. */
export function AboutEditor({ cleaner, onChange }: { cleaner: CleanerSelf; onChange: (c: CleanerSelf) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [about, setAbout] = useState(cleaner.about.slice(0, ABOUT_MAX));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const changed = about.trim() !== cleaner.about;

  const save = async () => {
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      const { cleaner: next } = await api.setCleanerAbout(about.trim());
      onChange(next);
      setAbout(next.about);
      setSaved(true);
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.box}>
      <Field
        label={t('cleaner.aboutTitle')}
        hint={t('cleaner.aboutEditHint', { count: ABOUT_SHOWN })}
        value={about}
        onChangeText={(text) => {
          setSaved(false);
          setAbout(text);
        }}
        multiline
        maxLength={ABOUT_MAX}
      />
      <Text style={styles.counter} accessibilityLabel={t('cleaner.aboutCounter', { count: about.length, max: ABOUT_MAX })}>
        {about.length}/{ABOUT_MAX}
      </Text>
      <ErrorNotice error={error} />
      {saved ? <Notice tone="quiet" icon="checkCircle" text={t('cleaner.aboutSaved')} /> : null}
      <Button label={t('cleaner.aboutSave')} onPress={save} disabled={!changed} loading={saving} />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  box: { gap: spacing.sm },
  counter: { fontSize: font.sm, color: colors.textMuted, textAlign: 'right' },
}));
