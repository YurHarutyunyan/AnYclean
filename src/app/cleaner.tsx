// Working as a cleaner: apply with the areas she works in, add the days and hours she is free, and (once the office
// approves) go on and off duty.
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { type LayoutChangeEvent, ScrollView, type ScrollViewInstance, Switch, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { District } from '@shared/districts';
import { ABOUT_MAX, type CleanerSelf } from '@shared/types';
import { AboutEditor } from '@/components/AboutEditor';
import { AreaPicker } from '@/components/AreaPicker';
import { Button } from '@/components/Button';
import { CleanerBalance } from '@/components/CleanerBalance';
import { CleanerJobs } from '@/components/CleanerJobs';
import { type ApplicationTarget, CleanerVerification } from '@/components/CleanerVerification';
import { FreeTimeEditor } from '@/components/FreeTimeEditor';
import { HomeBase } from '@/components/HomeBase';
import { DetailSkeleton, ErrorNotice, ErrorState, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, IconBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { successFeedback } from '@/lib/haptics';
import { useAuth } from '@/store/authStore';
import { usePickedPlace } from '@/store/pickedPlace';
import { font, makeStyles, spacing, useColors } from '@/theme';

export default function CleanerScreen() {
  const styles = useStyles();
  const { t } = useTranslation();
  // undefined while loading; null when the user never applied.
  const [cleaner, setCleaner] = useState<CleanerSelf | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<unknown>(null);
  const scroll = useRef<ScrollViewInstance>(null);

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
    <ScrollView
      ref={scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <Stack.Screen options={{ title: t(cleaner?.status === 'approved' ? 'cleaner.workTitle' : 'cleaner.title') }} />
      {cleaner === undefined ? (
        loadError ? (
          <ErrorState error={loadError} onRetry={load} />
        ) : (
          <DetailSkeleton />
        )
      ) : !cleaner || cleaner.status === 'rejected' ? (
        <Apply rejected={!!cleaner} onApplied={setCleaner} />
      ) : (
        <Working
          cleaner={cleaner}
          onChange={setCleaner}
          scrollTo={(y) => scroll.current?.scrollTo({ y, animated: true })}
        />
      )}
    </ScrollView>
  );
}

/** The application: her home pin, where she works and a few words about herself. Free times come right after. */
function Apply({ rejected, onApplied }: { rejected: boolean; onApplied: (c: CleanerSelf) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const picked = usePickedPlace((s) => s.home);
  const setPicked = usePickedPlace((s) => s.setHome);
  const home = picked ? { location: picked.location, address: picked.address } : null;
  const [districts, setDistricts] = useState<District[]>([]);
  const [about, setAbout] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setSubmitted(true);
    setError(null);
    if (!home) return;
    try {
      const { cleaner } = await api.applyAsCleaner({ districts, home, about: about.trim() });
      setPicked(null);
      successFeedback();
      onApplied(cleaner);
    } catch (err) {
      setError(err);
    }
  };

  return (
    <>
      <Card style={styles.intro}>
        <IconBadge name="clean" tone="solid" />
        <View style={styles.flex}>
          <Text style={styles.introTitle} accessibilityRole="header">
            {t('cleaner.applyTitle')}
          </Text>
          <Text style={styles.introText}>{t('cleaner.applyText')}</Text>
        </View>
      </Card>
      {rejected ? <Notice tone="quiet" icon="info" text={t('cleaner.rejected')} /> : null}

      <HomeBase home={home} error={submitted && !home ? t('cleaner.homeRequired') : undefined} />
      <AreaPicker value={districts} onChange={setDistricts} />

      <Field
        label={t('cleaner.about')}
        hint={t('cleaner.aboutHint')}
        value={about}
        onChangeText={setAbout}
        multiline
        maxLength={ABOUT_MAX}
      />

      <View style={styles.submit}>
        <ErrorNotice error={error} />
        <Button label={t('cleaner.apply')} onPress={submit} />
      </View>
    </>
  );
}

/** Pending or approved: the duty switch (approved only), her free times and her areas. */
function Working({
  cleaner,
  onChange,
  scrollTo,
}: {
  cleaner: CleanerSelf;
  onChange: (c: CleanerSelf) => void;
  scrollTo: (y: number) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const phone = useAuth((s) => s.user?.phone);
  const [districts, setDistricts] = useState(cleaner.districts);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dutyError, setDutyError] = useState<unknown>(null);
  const [switching, setSwitching] = useState(false);
  const approved = cleaner.status === 'approved';
  // Where the blocks the progress card jumps to begin (set when they are laid out).
  const [places, setPlaces] = useState<Record<ApplicationTarget, number>>({ details: 0, home: 0, documents: 0 });
  const [verifyY, setVerifyY] = useState(0);
  const place = (target: ApplicationTarget) => (e: LayoutChangeEvent) => {
    const y = e.nativeEvent.layout.y;
    setPlaces((p) => (p[target] === y ? p : { ...p, [target]: y }));
  };
  const jump = (target: ApplicationTarget) => scrollTo(Math.max(0, places[target] - spacing.md));
  const changed = [...districts].sort().join() !== [...cleaner.districts].sort().join();

  // Back from the map with a new home pin: save it right away.
  const pickedHome = usePickedPlace((s) => s.home);
  const setPickedHome = usePickedPlace((s) => s.setHome);
  const [homeError, setHomeError] = useState<unknown>(null);
  useFocusEffect(
    useCallback(() => {
      if (!pickedHome) return;
      setPickedHome(null);
      api
        .setCleanerHome({ location: pickedHome.location, address: pickedHome.address })
        .then(({ cleaner: next }) => {
          setHomeError(null);
          onChange(next);
        })
        .catch(setHomeError);
    }, [pickedHome, setPickedHome, onChange]),
  );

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
              <Text style={styles.dutyHint}>{t(cleaner.onDuty ? 'cleaner.onDutyHint' : 'cleaner.offDutyHint')}</Text>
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
          {cleaner.favouritedBy ? (
            <Text style={styles.dutyHint}>{t('cleaner.askedForYou', { count: cleaner.favouritedBy })}</Text>
          ) : null}
        </Card>
      ) : (
        <Card style={styles.intro}>
          <IconBadge name={cleaner.submitted ? 'clock' : 'camera'} />
          <View style={styles.flex}>
            <Text style={styles.introTitle} accessibilityRole="header">
              {t(cleaner.submitted ? 'cleaner.pendingTitle' : 'cleaner.draftTitle')}
            </Text>
            <Text style={styles.introText}>
              {cleaner.submitted ? t('cleaner.pendingText', { phone }) : t('cleaner.draftText')}
            </Text>
          </View>
        </Card>
      )}
      {approved && !cleaner.active ? <Notice tone="quiet" icon="info" text={t('cleaner.paused')} /> : null}

      {cleaner.status === 'pending' ? (
        <View style={styles.stack} onLayout={(e) => setVerifyY(e.nativeEvent.layout.y)}>
          <CleanerVerification
            cleaner={cleaner}
            onChange={onChange}
            onJump={jump}
            onDocumentsY={(y) => setPlaces((p) => (p.documents === verifyY + y ? p : { ...p, documents: verifyY + y }))}
          />
        </View>
      ) : null}
      {approved ? <CleanerJobs /> : null}
      {approved ? <CleanerBalance /> : null}

      <View onLayout={place('home')}>
        <HomeBase home={cleaner.home} error={approved && !cleaner.home ? t('cleaner.homeNeeded') : undefined} />
      </View>
      <ErrorNotice error={homeError} />

      <FreeTimeEditor
        periods={cleaner.periods}
        onAdd={async (body) => {
          onChange((await api.addFreePeriods(body)).cleaner);
          successFeedback();
        }}
        onRemove={async (id) => onChange((await api.removeFreePeriod(id)).cleaner)}
      />

      <AboutEditor cleaner={cleaner} onChange={onChange} />

      <View onLayout={place('details')}>
        <AreaPicker
          value={districts}
          onChange={(next) => {
            setSaved(false);
            setDistricts(next);
          }}
        />
      </View>

      <View style={styles.submit}>
        <ErrorNotice error={error} />
        {saved && !changed ? <Notice tone="quiet" icon="checkCircle" text={t('cleaner.saved')} /> : null}
        <Button label={t('cleaner.saveAreas')} onPress={save} disabled={!changed} />
      </View>
    </>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  stack: { gap: spacing.xl },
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
}));
