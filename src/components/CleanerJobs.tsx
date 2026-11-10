// An approved cleaner's job offers and jobs. Offers (automatic dispatch) are accepted or declined before they
// expire; jobs are confirmed or declined, then On my way → Start → Finish. The client's order screen and
// notifications follow each step. Loads when the screen comes into view and every 15 s while it stays open.
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { DISTRICT_NAMES } from '@shared/districts';
import { formatAMD, areaText } from '@shared/pricing';
import type { CleanerJob, CleanerJobStep, JobOffer, WorkPhotoKind } from '@shared/types';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { ErrorNotice, ListSkeleton, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { WorkPhotoSection } from '@/components/WorkPhotoSection';
import { Card, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { FEE_PERCENT, jobEarnings } from '@/lib/earnings';
import { successFeedback } from '@/lib/haptics';
import { formatDateTime, formatElapsed, formatWhen, STATUS_ICONS } from '@/lib/orderFormat';
import { syncTracking, type TrackingMode } from '@/lib/tracking';
import { usePolling } from '@/lib/usePolling';
import { font, makeStyles, radius, spacing, statusColorsFor, TOUCH_TARGET, useColors } from '@/theme';

const NEXT_STEP: Partial<Record<CleanerJob['status'], CleanerJobStep>> = {
  assigned: 'on_the_way',
  on_the_way: 'in_progress',
  in_progress: 'done',
};

/** The address on the map: the pin if the client set one, else a search for the address. */
const mapUrl = (job: CleanerJob) =>
  job.location
    ? `https://yandex.com/maps/?pt=${job.location.lng},${job.location.lat}&z=17&l=map`
    : `https://yandex.com/maps/?text=${encodeURIComponent(job.address)}`;

/** New offers show up within this long while the screen is open (a push also announces them). */
const POLL_MS = 15_000;

export function CleanerJobs() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [jobs, setJobs] = useState<CleanerJob[] | null>(null);
  const [offers, setOffers] = useState<JobOffer[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [tracking, setTracking] = useState<TrackingMode>('off');

  // Her position is shared while one of her jobs is on the way, and only then.
  const track = useCallback(async (list: CleanerJob[]) => {
    setTracking(await syncTracking(list.some((j) => j.status === 'on_the_way')));
  }, []);

  const load = useCallback(async () => {
    try {
      const [o, j] = await Promise.all([api.cleanerOffers(), api.cleanerJobs()]);
      setOffers(o.offers);
      setJobs(j.jobs);
      setError(null);
      track(j.jobs);
    } catch (err) {
      setError(err);
    }
  }, [track]);

  usePolling(load, POLL_MS);

  const answered = ({ offers: o, jobs: j }: { offers: JobOffer[]; jobs: CleanerJob[] }) => {
    setOffers(o);
    setJobs(j);
  };

  const replace = (job: CleanerJob) => {
    const next = (jobs ?? []).map((j) => (j.id === job.id ? job : j));
    setJobs(next);
    track(next);
  };

  const open = jobs?.filter((j) => j.status !== 'done') ?? [];
  const done = jobs?.filter((j) => j.status === 'done') ?? [];

  return (
    <>
      {offers.length ? (
        <Section title={t('offers.title')} hint={t('offers.hint')}>
          {offers.map((offer) => (
            <OfferCard key={offer.offerId} offer={offer} onAnswered={answered} onGone={load} />
          ))}
        </Section>
      ) : null}
      <Section title={t('jobs.title')} hint={t('jobs.hint')}>
        <ErrorNotice error={error} />
        {jobs === null ? (
          error ? null : (
            <ListSkeleton rows={1} />
          )
        ) : open.length === 0 ? (
          <Text style={styles.empty}>{t('jobs.empty')}</Text>
        ) : (
          open.map((job) => <JobCard key={job.id} job={job} onChange={replace} tracking={tracking} />)
        )}
        {done.length ? (
          <View style={styles.doneList}>
            <Text style={styles.doneTitle}>{t('jobs.recentlyDone')}</Text>
            {done.map((job) => (
              <Text key={job.id} style={styles.doneLine}>
                #{job.id} · {job.address}
                {job.finishedAt ? ` · ${formatDateTime(t, job.finishedAt)}` : ''}
                {job.clientConfirmation
                  ? ` · ${t(`jobs.quality.${job.clientConfirmation === 'disputed_upheld' ? 'disputed' : job.clientConfirmation}`)}`
                  : ''}
              </Text>
            ))}
          </View>
        ) : null}
        {jobs !== null || error ? (
          <Pressable accessibilityRole="button" onPress={load} style={styles.refresh} hitSlop={6}>
            <Icon name="refresh" size={16} color={colors.primary} />
            <Text style={styles.refreshText}>{t('jobs.refresh')}</Text>
          </Pressable>
        ) : null}
      </Section>
    </>
  );
}

/** "1:45": minutes and seconds left, ticking. */
function useCountdown(until: string) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1000));
  return { left, text: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` };
}

function OfferCard({
  offer,
  onAnswered,
  onGone,
}: {
  offer: JobOffer;
  onAnswered: (r: { offers: JobOffer[]; jobs: CleanerJob[] }) => void;
  /** The offer was taken or ran out meanwhile: reload. */
  onGone: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [error, setError] = useState<unknown>(null);
  // Accept and Decline are one choice: while one is being sent, the other waits.
  const [sending, setSending] = useState(false);
  const countdown = useCountdown(offer.expiresAt);
  const { job } = offer;

  const answer = async (a: 'accept' | 'decline') => {
    setError(null);
    setSending(true);
    try {
      onAnswered(await api.answerOffer(offer.offerId, a));
      if (a === 'accept') successFeedback();
    } catch (err) {
      setError(err);
      setTimeout(onGone, 2500);
    } finally {
      setSending(false);
    }
  };

  return (
    <Card style={[styles.card, styles.offer]}>
      <View style={styles.head}>
        <Text style={styles.when}>{formatWhen(t, job.scheduledAt)}</Text>
        <Text style={styles.distance}>{t('offers.distance', { km: offer.distanceKm.toFixed(1) })}</Text>
      </View>
      <JobDetails job={job} />
      <View style={styles.countdown} accessibilityLiveRegion="polite">
        <Icon name="timer" size={18} color={countdown.left < 30 ? colors.danger : colors.primaryDark} />
        <Text style={[styles.countdownText, countdown.left < 30 && { color: colors.danger }]}>
          {countdown.left ? t('offers.answerWithin', { time: countdown.text }) : t('offers.timeUp')}
        </Text>
      </View>
      <ErrorNotice error={error} />
      <View style={styles.buttons}>
        <Button
          label={t('offers.decline')}
          variant="secondary"
          disabled={!countdown.left || sending}
          onPress={() => answer('decline')}
          style={styles.flex}
        />
        <Button
          label={t('offers.accept')}
          icon="check"
          disabled={!countdown.left || sending}
          onPress={() => answer('accept')}
          style={styles.flex}
        />
      </View>
    </Card>
  );
}

/** Where, what and how much: the same for an offer and a job. */
function JobDetails({ job }: { job: CleanerJob }) {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'hy' | 'ru';
  const earnings = jobEarnings(job);
  const extras = [job.deep && t('order.addons.deep'), job.windows && t('order.addons.windows')].filter(Boolean);
  return (
    <>
      <Pressable
        accessibilityRole="link"
        accessibilityHint={t('jobs.openMap')}
        onPress={() => Linking.openURL(mapUrl(job))}
        style={({ pressed }) => [styles.address, pressed && styles.pressed]}
      >
        <Icon name="location" size={20} color={colors.primary} />
        <View style={styles.flex}>
          <Text style={styles.addressText}>{job.address}</Text>
          {job.district ? (
            <Text style={styles.muted}>{DISTRICT_NAMES[job.district][lang] ?? DISTRICT_NAMES[job.district].en}</Text>
          ) : null}
        </View>
        <Icon name="chevronRight" size={20} color={colors.textMuted} />
      </Pressable>
      <Text style={styles.line}>
        {t(`jobs.size.${job.apartmentSize}`)}
        {job.areaM2 ? ` · ${t('order.areaText', { area: areaText(job.areaM2, job.areaExact !== false) })}` : ''} · {t('order.durationValue', { count: job.hours })}
        {extras.length ? ` · ${extras.join(', ')}` : ''}
      </Text>
      <Text style={styles.line}>
        {earnings.cash
          ? t('jobs.collectCashFee', { amount: formatAMD(earnings.price), fee: formatAMD(earnings.fee), percent: FEE_PERCENT })
          : earnings.extraCash > 0
            ? t('jobs.cardPlusCash', {
                cash: formatAMD(earnings.extraCash),
                amount: formatAMD(earnings.share),
                percent: 100 - FEE_PERCENT,
              })
            : t('jobs.cardEarn', { amount: formatAMD(earnings.share), percent: 100 - FEE_PERCENT })}
      </Text>
    </>
  );
}

function JobCard({
  job,
  onChange,
  tracking,
}: {
  job: CleanerJob;
  onChange: (job: CleanerJob) => void;
  tracking: TrackingMode;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [error, setError] = useState<unknown>(null);
  // The buttons of a card are alternatives: while one request is out, the others wait.
  const [sending, setSending] = useState(false);
  // Finishing tells the client the job is done and asks for a rating, so it takes a second tap.
  const [confirmFinish, setConfirmFinish] = useState(false);
  const status = statusColorsFor(colors)[job.status];
  const next = NEXT_STEP[job.status];
  const declined = job.confirmation === 'declined';
  const needsAnswer = job.status === 'assigned' && job.confirmation === 'pending';
  const photos = job.photos ?? { before: [], after: [] };

  // A photo is on the server: show it on the card now, without waiting for the next refresh.
  const added = (kind: WorkPhotoKind) => (path: string) =>
    onChange({ ...job, photos: { ...photos, [kind]: [...photos[kind], path] } });

  const act = async (fn: () => Promise<{ job: CleanerJob }>) => {
    setError(null);
    setSending(true);
    try {
      onChange((await fn()).job);
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      setSending(false);
    }
  };

  return (
    <Card style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.when}>{formatWhen(t, job.scheduledAt)}</Text>
        <View style={[styles.pill, { backgroundColor: status.bg }]}>
          <Icon name={STATUS_ICONS[job.status]} size={14} color={status.fg} />
          <Text style={[styles.pillText, { color: status.fg }]}>{t(`jobs.status.${job.status}`)}</Text>
        </View>
      </View>

      <JobDetails job={job} />

      {job.status === 'in_progress' && job.startedAt ? <Elapsed since={job.startedAt} /> : null}
      {declined ? <Notice tone="quiet" icon="info" text={t('jobs.declinedNote')} /> : null}
      {job.status === 'on_the_way' ? (
        <Notice
          tone={tracking === 'off' ? 'danger' : 'quiet'}
          icon="location"
          text={t(`tracking.${tracking}`)}
        />
      ) : null}
      <ErrorNotice error={error} />

      {(job.status === 'on_the_way' || job.status === 'in_progress') && !declined ? (
        <WorkPhotoSection jobId={job.id} kind="before" paths={photos.before} onUploaded={added('before')} />
      ) : null}
      {job.status === 'in_progress' && !declined ? (
        <WorkPhotoSection jobId={job.id} kind="after" paths={photos.after} required onUploaded={added('after')} />
      ) : null}

      {needsAnswer ? (
        <View style={styles.buttons}>
          <Button
            label={t('jobs.cantCome')}
            variant="secondary"
            disabled={sending}
            onPress={() => act(() => api.answerJob(job.id, 'declined'))}
            style={styles.flex}
          />
          <Button
            label={t('jobs.confirm')}
            icon="check"
            disabled={sending}
            onPress={() => act(() => api.answerJob(job.id, 'confirmed'))}
            style={styles.flex}
          />
        </View>
      ) : next && !declined ? (
        next === 'done' && !confirmFinish ? (
          <>
            {photos.after.length === 0 ? <Text style={styles.muted}>{t('jobs.photos.needAfter')}</Text> : null}
            <Button
              label={t('jobs.step.done')}
              icon="checkCircle"
              disabled={photos.after.length === 0}
              onPress={() => setConfirmFinish(true)}
            />
          </>
        ) : (
          <View style={styles.buttons}>
            {next === 'done' ? (
              <Button
                label={t('jobs.notYet')}
                variant="secondary"
                disabled={sending}
                onPress={() => setConfirmFinish(false)}
                style={styles.flex}
              />
            ) : null}
            <Button
              label={next === 'done' ? t('jobs.finishNow') : t(`jobs.step.${next}`)}
              icon={next === 'on_the_way' ? 'car' : next === 'in_progress' ? 'clean' : 'checkCircle'}
              onPress={() => act(() => api.advanceJob(job.id, next))}
              style={styles.flex}
            />
          </View>
        )
      ) : null}
    </Card>
  );
}

/** Time since she started, ticking every second. */
function Elapsed({ since }: { since: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <View style={styles.elapsed} accessibilityLabel={t('jobs.elapsed')}>
      <Icon name="timer" size={18} color={colors.primaryDark} />
      <Text style={styles.elapsedText}>{formatElapsed(now - new Date(since).getTime())}</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  empty: { fontSize: font.md, color: colors.textMuted, lineHeight: 21 },
  card: { gap: spacing.md },
  offer: { borderColor: colors.primary, borderWidth: 1.5 },
  distance: { fontSize: font.sm, fontWeight: '600', color: colors.primaryDark },
  countdown: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  countdownText: { fontSize: font.md, fontWeight: '600', color: colors.primaryDark, fontVariant: ['tabular-nums'] },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  when: { flex: 1, fontSize: font.lg, fontWeight: '600', color: colors.text },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
  },
  pillText: { fontSize: font.sm, fontWeight: '600' },
  address: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: TOUCH_TARGET },
  addressText: { fontSize: font.md, fontWeight: '500', color: colors.text },
  muted: { fontSize: font.sm, color: colors.textMuted, marginTop: 2 },
  line: { fontSize: font.md, color: colors.text },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  elapsed: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  elapsedText: { fontSize: font.xl, fontWeight: '600', color: colors.primaryDark, fontVariant: ['tabular-nums'] },
  doneList: { gap: spacing.xs },
  doneTitle: { fontSize: font.sm, fontWeight: '600', color: colors.textMuted },
  doneLine: { fontSize: font.sm, color: colors.textMuted },
  refresh: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    minHeight: TOUCH_TARGET,
  },
  refreshText: { fontSize: font.sm, fontWeight: '600', color: colors.primary },
}));
