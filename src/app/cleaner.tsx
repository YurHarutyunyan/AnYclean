// Working as a cleaner: apply with the areas she works in, add the days and hours she is free, and (once the office
// approves) go on and off duty.
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { District } from '@shared/districts';
import type { CleanerSelf } from '@shared/types';
import { AreaPicker } from '@/components/AreaPicker';
import { Button } from '@/components/Button';
import { CleanerJobs } from '@/components/CleanerJobs';
import { CleanerVerification } from '@/components/CleanerVerification';
import { FreeTimeEditor } from '@/components/FreeTimeEditor';
import { DetailSkeleton, ErrorNotice, ErrorState, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, IconBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { useAuth } from '@/store/authStore';
import { colors, font, spacing } from '@/theme';

export default function CleanerScreen() {
  const { t } = useTranslation();
  // undefined while loading; null when the user never applied.
  const [cleaner, setCleaner] = useState<CleanerSelf | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setCleaner((await api.cleaner()).cleaner);
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  // Again when the screen comes back into view: the office may have approved the application meanwhile.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: t('cleaner.title') }} />
      {cleaner === undefined ? (
        loadError ? (
          <ErrorState error={loadError} onRetry={load} />
        ) : (
          <DetailSkeleton />
        )
      ) : !cleaner || cleaner.status === 'rejected' ? (
        <Apply rejected={!!cleaner} onApplied={setCleaner} />
      ) : (
        <Working cleaner={cleaner} onChange={setCleaner} />
      )}
    </ScrollView>
  );
}

/** The application: where she works and a few words about herself. Free times come right after. */
function Apply({ rejected, onApplied }: { rejected: boolean; onApplied: (c: CleanerSelf) => void }) {
  const { t } = useTranslation();
  const [districts, setDistricts] = useState<District[]>([]);
  const [about, setAbout] = useState('');
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setError(null);
    try {
      const { cleaner } = await api.applyAsCleaner({ districts, about: about.trim() });
      successFeedback();
      onApplied(cleaner);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <>
      <Card style={styles.intro}>
        <IconBadge name="sparkles" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.introTitle} accessibilityRole="header">
            {t('cleaner.applyTitle')}
          </Text>
          <Text style={styles.introText}>{t('cleaner.applyText')}</Text>
        </View>
      </Card>
      {rejected ? <Notice tone="quiet" icon="info" text={t('cleaner.rejected')} /> : null}

      <AreaPicker value={districts} onChange={setDistricts} />

      <Field
        label={t('cleaner.about')}
        hint={t('cleaner.aboutHint')}
        value={about}
        onChangeText={setAbout}
        multiline
        maxLength={1000}
      />

      <View style={styles.submit}>
        <ErrorNotice error={error} />
        <Button label={t('cleaner.apply')} onPress={submit} />
      </View>
    </>
  );
}

/** Pending or approved: the duty switch (approved only), her free times and her areas. */
function Working({ cleaner, onChange }: { cleaner: CleanerSelf; onChange: (c: CleanerSelf) => void }) {
  const { t } = useTranslation();
  const phone = useAuth((s) => s.user?.phone);
  const [districts, setDistricts] = useState(cleaner.districts);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dutyError, setDutyError] = useState<unknown>(null);
  const [switching, setSwitching] = useState(false);
  const approved = cleaner.status === 'approved';
  const changed = [...districts].sort().join() !== [...cleaner.districts].sort().join();

  const toggleDuty = async (onDuty: boolean) => {
    setDutyError(null);
    setSwitching(true);
    try {
      onChange((await api.setOnDuty(onDuty)).cleaner);
      successFeedback();
    } catch (err) {
      setDutyError(err);
    } finally {
      setSwitching(false);
    }
  };

  const save = async () => {
    setError(null);
    setSaved(false);
    try {
      const { cleaner: next } = await api.setCleanerDistricts(districts);
      onChange(next);
      setDistricts(next.districts);
      setSaved(true);
      successFeedback();
    } catch (err) {
      setError(err);
    }
  };

  return (
    <>
      {approved ? (
        <Card style={[styles.duty, cleaner.onDuty && styles.dutyOn]}>
          <View style={styles.dutyRow}>
            <IconBadge name="bolt" tone={cleaner.onDuty ? 'solid' : 'soft'} />
            <View style={styles.flex}>
              <Text style={styles.dutyTitle}>{t(cleaner.onDuty ? 'cleaner.onDuty' : 'cleaner.offDuty')}</Text>
              <Text style={styles.dutyHint}>
                {t(cleaner.onDuty ? 'cleaner.onDutyHint' : 'cleaner.offDutyHint')}
              </Text>
            </View>
            <Switch
              value={cleaner.onDuty}
              disabled={switching}
              onValueChange={toggleDuty}
              trackColor={{ true: colors.primary, false: colors.border }}
              thumbColor={colors.surface}
              {...{ activeThumbColor: colors.surface }}
              accessibilityLabel={t('cleaner.readyForDuty')}
            />
          </View>
          <ErrorNotice error={dutyError} />
        </Card>
      ) : (
        <Card style={styles.intro}>
          <IconBadge name="clock" />
          <View style={styles.flex}>
            <Text style={styles.introTitle} accessibilityRole="header">
              {t('cleaner.pendingTitle')}
            </Text>
            <Text style={styles.introText}>{t('cleaner.pendingText', { phone })}</Text>
          </View>
        </Card>
      )}
      {approved && !cleaner.active ? <Notice tone="quiet" icon="info" text={t('cleaner.paused')} /> : null}

      {cleaner.status === 'pending' ? <CleanerVerification cleaner={cleaner} onChange={onChange} /> : null}
      {approved ? <CleanerJobs /> : null}

      <FreeTimeEditor
        periods={cleaner.periods}
        onAdd={async (dates, from, to) => {
          onChange((await api.addFreePeriods({ dates, from, to })).cleaner);
          successFeedback();
        }}
        onRemove={async (id) => onChange((await api.removeFreePeriod(id)).cleaner)}
      />

      <AreaPicker
        value={districts}
        onChange={(next) => {
          setSaved(false);
          setDistricts(next);
        }}
      />

      <View style={styles.submit}>
        <ErrorNotice error={error} />
        {saved && !changed ? <Notice tone="quiet" icon="checkCircle" text={t('cleaner.saved')} /> : null}
        <Button label={t('cleaner.saveAreas')} onPress={save} disabled={!changed} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl },
  intro: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  introTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  introText: { fontSize: font.md, lineHeight: 21, color: colors.textMuted, marginTop: spacing.xs },
  duty: { gap: spacing.md },
  dutyOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  dutyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  dutyTitle: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  dutyHint: { fontSize: font.sm, lineHeight: 18, color: colors.textMuted, marginTop: 2 },
  submit: { gap: spacing.md },
});
