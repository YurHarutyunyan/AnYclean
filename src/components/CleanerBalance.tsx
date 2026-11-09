// The cleaner's money: balance, what is still waiting for clients, the last ledger entries, her payout account
// and the withdraw button.
import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { formatAMD } from '@shared/pricing';
import type { CleanerBalance as Balance, LedgerEntry } from '@shared/types';
import { Button } from '@/components/Button';
import { ErrorNotice, ErrorState, Notice } from '@/components/states';
import { Text } from '@/components/Text';
import { Card, Field, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { FEE_PERCENT, normalizeIban, withdrawBlock } from '@/lib/earnings';
import { successFeedback } from '@/lib/haptics';
import { formatDateTime } from '@/lib/orderFormat';
import { usePolling } from '@/lib/usePolling';
import { font, makeStyles, spacing } from '@/theme';

/** A signed amount with a real minus sign; `plus` forces the + on positive amounts. */
export const signedAMD = (n: number, plus = false) =>
  n < 0 ? `−${formatAMD(-n)}` : `${plus && n > 0 ? '+' : ''}${formatAMD(n)}`;

/** How often the balance is fetched again while the screen is open. */
const POLL_MS = 60_000;

/** How many ledger lines the card lists. */
const SHOWN_ENTRIES = 10;

export function CleanerBalance() {
  const styles = useStyles();
  const { t } = useTranslation();
  const [data, setData] = useState<Balance | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.cleanerBalance());
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  usePolling(load, POLL_MS);

  return (
    <Section title={t('earnings.title')}>
      {!data ? (
        loadError ? (
          <ErrorState error={loadError} onRetry={load} />
        ) : (
          <Text style={styles.muted}>{t('earnings.loading')}</Text>
        )
      ) : (
        <>
          <Card style={styles.card}>
            <Text style={styles.label}>{t('earnings.balance')}</Text>
            <Text style={[styles.amount, data.balance > 0 && styles.positive, data.balance < 0 && styles.negative]}>
              {signedAMD(data.balance)}
            </Text>
            {data.pending !== 0 ? (
              <Text style={styles.muted}>{t('earnings.pending', { amount: signedAMD(data.pending, true) })}</Text>
            ) : null}
            {loadError ? <ErrorNotice error={loadError} /> : null}
            <Button label={t('earnings.refresh')} variant="secondary" icon="refresh" onPress={refresh} loading={refreshing} />
          </Card>

          <Withdraw data={data} onChange={setData} />

          {data.entries.length ? (
            <Card style={styles.card}>
              {data.entries.slice(0, SHOWN_ENTRIES).map((e) => (
                <EntryRow key={e.id} entry={e} />
              ))}
            </Card>
          ) : (
            <Notice tone="quiet" icon="info" text={t('earnings.empty')} />
          )}
        </>
      )}
    </Section>
  );
}

/** The payout account and the withdraw button with its confirmation step. */
function Withdraw({ data, onChange }: { data: Balance; onChange: (b: Balance) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [iban, setIban] = useState('');
  const [ibanError, setIbanError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<number | null>(null);
  const busy = useRef(false);
  const block = withdrawBlock(data);

  const saveIban = async () => {
    const normal = normalizeIban(iban);
    if (!normal) return setIbanError(t('earnings.ibanInvalid'));
    setIbanError(null);
    setError(null);
    try {
      onChange(await api.setPayoutAccount(normal));
      setEditing(false);
      setIban('');
      successFeedback();
    } catch (err) {
      setError(err);
    }
  };

  const withdraw = async () => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      const { payout, ...next } = await api.requestPayout();
      onChange(next);
      setDone(payout.amount);
      successFeedback();
    } catch (err) {
      setError(err);
    } finally {
      busy.current = false;
      setConfirming(false);
    }
  };

  return (
    <Card style={styles.card}>
      <Text style={styles.label}>{t('earnings.account')}</Text>
      {editing || !data.payoutAccount ? (
        <>
          <Field
            label={t('earnings.iban')}
            hint={t('earnings.ibanHint')}
            value={iban}
            onChangeText={(v) => {
              setIban(v);
              setIbanError(null);
            }}
            error={ibanError ?? undefined}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="AM00 0000 0000 0000 0000"
          />
          <Button label={t('earnings.saveAccount')} onPress={saveIban} />
          {data.payoutAccount ? (
            <Button label={t('earnings.cancel')} variant="secondary" onPress={() => setEditing(false)} />
          ) : null}
        </>
      ) : (
        <>
          <Text style={styles.account}>{data.payoutAccount}</Text>
          <Button label={t('earnings.changeAccount')} variant="secondary" onPress={() => setEditing(true)} />
        </>
      )}

      {done !== null ? (
        <Notice tone="quiet" icon="checkCircle" text={t('earnings.requested', { amount: formatAMD(done) })} />
      ) : null}
      <ErrorNotice error={error} />

      {confirming ? (
        <View style={styles.card}>
          <Text style={styles.line}>
            {t('earnings.confirm', { amount: formatAMD(data.balance), account: data.payoutAccount })}
          </Text>
          <Button label={t('earnings.confirmWithdraw')} onPress={withdraw} />
          <Button label={t('earnings.cancel')} variant="secondary" onPress={() => setConfirming(false)} />
        </View>
      ) : (
        <>
          <Button
            label={t('earnings.withdraw')}
            onPress={() => {
              setDone(null);
              setError(null);
              setConfirming(true);
            }}
            // Unavailable: the quiet look, so it is not mistaken for the main "Save account" button above it.
            variant={block !== null ? 'secondary' : 'primary'}
            disabled={block !== null}
          />
          {block ? (
            <Text style={styles.muted}>{t(`earnings.block.${block}`, { amount: formatAMD(data.minPayout) })}</Text>
          ) : null}
        </>
      )}
    </Card>
  );
}

function EntryRow({ entry: e }: { entry: LedgerEntry }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const hasOrder = e.price !== null && e.fee !== null && e.share !== null;
  return (
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={styles.rowTitle}>{t(`earnings.kind.${e.kind}`)}</Text>
        <Text style={styles.muted}>{formatDateTime(t, e.at)}</Text>
        {hasOrder ? (
          <>
            <Text style={styles.muted}>{t('earnings.price', { amount: formatAMD(e.price!) })}</Text>
            <Text style={styles.muted}>
              {t(e.kind === 'cash_fee' ? 'earnings.cashFee' : 'earnings.fee', {
                amount: formatAMD(e.fee!),
                percent: FEE_PERCENT,
              })}
            </Text>
            {e.kind === 'card_credit' ? (
              <Text style={styles.muted}>{t('earnings.share', { amount: formatAMD(e.share!) })}</Text>
            ) : null}
          </>
        ) : e.note ? (
          <Text style={styles.muted}>{e.note}</Text>
        ) : null}
      </View>
      <Text style={[styles.rowAmount, e.amount < 0 && styles.negative, e.amount > 0 && styles.positive]}>
        {signedAMD(e.amount, true)}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  card: { gap: spacing.md },
  label: { fontSize: font.sm, color: colors.textMuted },
  amount: { fontSize: font.xxl, fontWeight: '700', color: colors.text },
  positive: { color: colors.freshDark },
  negative: { color: colors.danger },
  muted: { fontSize: font.sm, lineHeight: 18, color: colors.textMuted },
  line: { fontSize: font.md, lineHeight: 21, color: colors.text },
  account: { fontSize: font.lg, fontWeight: '600', color: colors.text },
  row: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  rowTitle: { fontSize: font.md, fontWeight: '600', color: colors.text },
  rowAmount: { fontSize: font.md, fontWeight: '600', color: colors.text },
}));
