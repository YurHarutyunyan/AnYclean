// Push notifications through the Expo push service: to the client when an order changes, to a cleaner using the
// app about her jobs, and to an applicant when her application is decided.
// The app registers its Expo push token (with its language) per session; signing out or an expired session
// drops it. The transport is injectable: tests use a fake, production talks to exp.host.
import { YEREVAN_OFFSET_MS } from '../../../shared/booking';
import { SESSION_DAYS } from '../auth';
import type { DB } from '../db';

export const PUSH_LANGUAGES = ['hy', 'ru', 'en'] as const;
export type PushLanguage = (typeof PUSH_LANGUAGES)[number];

/**
 * What happened to the order. Status changes made by the dispatcher, the card payment's outcome, and
 * `repeat_pay`: a repeat booking created the next card-paid order, which the client still has to pay, and
 * `cleaner_cancelled`: the assigned cleaner can't come, so the order is searching again, and `expired_unpaid` /
 * `expired_no_cleaner`: the server cancelled an unpaid card order, or one nobody took before its time, and
 * `not_left_yet`: the dispatcher took "on the way" back, the cleaner hasn't left, and
 * `no_worker_nearby`: nobody was found near the client, so a cleaner from the reserve is being asked (sent once per search), and
 * `done` asks the client to check the result; `confirm_reminder` repeats it 12 h later, `dispute_resolved` tells her the
 * dispatcher answered her report, `remeasured`: the price changed after measuring on site.
 */
export type PushEvent =
  | 'assigned'
  | 'on_the_way'
  | 'in_progress'
  | 'done'
  | 'cancelled'
  | 'rescheduled'
  | 'paid'
  | 'payment_failed'
  | 'repeat_pay'
  | 'cleaner_cancelled'
  | 'expired_unpaid'
  | 'expired_no_cleaner'
  | 'not_left_yet'
  | 'confirm_reminder'
  | 'dispute_resolved'
  | 'remeasured'
  | 'no_worker_nearby';

/** The app's Android notification channel (created in src/lib/push.ts). */
export const ANDROID_CHANNEL = 'orders';

/** Expo push tokens look like ExponentPushToken[xxxx] (older) or ExpoPushToken[xxxx]. */
export const isExpoPushToken = (token: string) => /^Expo(nent)?PushToken\[[^\]\s]{1,200}\]$/.test(token);

export type PushMessage = {
  to: string;
  title: string;
  body: string;
  /** `url` is the app route the notification opens; `orderId` is set for a client's order. */
  data: { url: string; orderId?: number };
  sound: 'default';
  channelId: string;
  priority: 'high';
};

type PushError = { status: 'error'; message?: string; details?: { error?: string } };
export type PushTicket = { status: 'ok'; id: string } | PushError;
export type PushReceipt = { status: 'ok' } | PushError;

export type PushTransport = {
  /** Sends at most SEND_BATCH messages; returns one ticket per message, in order. */
  send: (messages: PushMessage[]) => Promise<PushTicket[]>;
  /** Delivery receipts for at most RECEIPT_BATCH ticket ids; ids without a receipt yet are missing. */
  receipts: (ids: string[]) => Promise<Record<string, PushReceipt>>;
};

/** Limits of the Expo push API. */
export const SEND_BATCH = 100;
export const RECEIPT_BATCH = 1000;
/** Receipts are ready about 15 minutes after sending and kept for 24 hours. */
export const RECEIPT_DELAY_MS = 15 * 60_000;
const RECEIPT_TTL_MS = 24 * 3_600_000;

/** Each request to Expo gets this long; a hung one would otherwise sit in the pending list for minutes. */
export const EXPO_TIMEOUT_MS = 15_000;

const EXPO_API = 'https://exp.host/--/api/v2/push';

/**
 * The Expo push service. `accessToken` is needed once "enhanced push security" is on in the Expo dashboard.
 * 429 and 5xx answers are retried with backoff; other failures throw.
 */
export function expoTransport({
  accessToken,
  fetch: doFetch = globalThis.fetch,
  retryDelayMs = 1000,
  timeoutMs = EXPO_TIMEOUT_MS,
}: { accessToken?: string; fetch?: typeof globalThis.fetch; retryDelayMs?: number; timeoutMs?: number } = {}): PushTransport {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(`${EXPO_API}${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return ((await res.json()) as { data: T }).data;
      const retry = res.status === 429 || res.status >= 500;
      if (!retry || attempt >= 2) throw new Error(`Expo push ${path}: HTTP ${res.status} ${await res.text()}`);
      await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** attempt));
    }
  };
  return {
    send: (messages) => post<PushTicket[]>('/send', messages),
    receipts: (ids) => post<Record<string, PushReceipt>>('/getReceipts', { ids }),
  };
}

// ---- Texts ----

/** `date` and `time` are the order's start in Yerevan (DD.MM.YYYY and HH:MM), empty for "as soon as possible". */
type TextArgs = {
  id: number;
  cleaner: string | null;
  refund: boolean;
  date: string;
  time: string;
  amount?: number;
  /** Application steps still to do. */
  steps?: number;
};
type Text = { title: string; body: (a: TextArgs) => string };

const TEXTS: Record<PushLanguage, Record<PushEvent, Text>> = {
  hy: {
    assigned: {
      title: 'Հավաքարարը նշանակված է',
      body: (a) => (a.cleaner ? `Ձեր հավաքարարը՝ ${a.cleaner} (պատվեր #${a.id})։` : `Պատվեր #${a.id}`),
    },
    on_the_way: {
      title: 'Հավաքարարը ճանապարհին է',
      body: () => 'Խնդրում ենք համոզվել, որ դուռը բացող կա։',
    },
    not_left_yet: {
      title: 'Հավաքարարը դեռ չի դուրս եկել',
      body: (a) => `Պատվեր #${a.id}՝ հավաքարարը դեռ ճանապարհ չի ընկել։ Երբ դուրս գա, կտեղեկացնենք։`,
    },
    in_progress: { title: 'Մաքրումը սկսվել է', body: (a) => `Պատվեր #${a.id}՝ հավաքարարը սկսել է աշխատանքը։` },
    done: {
      title: 'Խնդրում ենք ստուգել արդյունքը',
      body: (a) => `Պատվեր #${a.id}՝ մաքրումն ավարտված է։ Նայեք լուսանկարներին, հաստատեք և գնահատեք։`,
    },
    confirm_reminder: {
      title: 'Խնդրում ենք ստուգել արդյունքը',
      body: (a) => `Պատվեր #${a.id}՝ մենք սպասում ենք ձեր հաստատմանը։ Առանց պատասխանի այն ինքնաբերաբար կհաստատվի։`,
    },
    dispute_resolved: {
      title: 'Ձեր դիմումին պատասխանել են',
      body: (a) => `Պատվեր #${a.id}՝ օպերատորը քննել է ձեր դիմումը։ Բացեք՝ պատասխանը տեսնելու համար։`,
    },
    cancelled: {
      title: 'Պատվերը չեղարկված է',
      body: (a) =>
        `Ստիպված ենք եղել չեղարկել #${a.id} պատվերը։` +
        (a.refund ? ' Քարտով վճարած գումարը կվերադարձնենք։' : ' Կարող եք նոր պատվեր կատարել ցանկացած պահի։'),
    },
    rescheduled: {
      title: 'Ժամը փոխված է',
      body: (a) =>
        a.cleaner
          ? `Պատվեր #${a.id}՝ հավաքարարը (${a.cleaner}) կգա նոր ժամին։`
          : `Պատվեր #${a.id}՝ նոր ժամի համար հավաքարար ենք փնտրում։`,
    },
    paid: { title: 'Վճարումը ստացված է', body: (a) => `#${a.id} պատվերը վճարված է քարտով։ Շնորհակալություն։` },
    payment_failed: {
      title: 'Վճարումը չանցավ',
      body: (a) => `Պատվեր #${a.id}՝ քարտային վճարումը չանցավ։ Բացեք պատվերը՝ կրկին փորձելու համար։`,
    },
    repeat_pay: {
      title: 'Հաջորդ մաքրումն ամրագրված է',
      body: (a) => `Պատվեր #${a.id}՝ ${a.date}, ժամը ${a.time}։ Խնդրում ենք վճարել քարտով հավելվածում։`,
    },
    remeasured: {
      title: 'Գինը վերահաշվարկվել է',
      body: (a) => `Պատվեր #${a.id}՝ տեղում չափելուց հետո նոր գինը ${dram(a.amount)} է։ Մանրամասները՝ հավելվածում։`,
    },
    no_worker_nearby: {
      title: 'Մոտակայքում հավաքարար չգտանք',
      body: (a) => `Պատվեր #${a.id}՝ ձեր մոտ հավաքարար չգտանք։ Մենք ձեզ կուղարկենք հավաքարար մեր պահուստից։`,
    },
    cleaner_cancelled: {
      title: 'Փնտրում ենք նոր հավաքարար',
      body: (a) => `Պատվեր #${a.id}՝ նախորդ հավաքարարը չի կարող գալ։ Մենք ձեզ համար այլ հավաքարար ենք փնտրում, օպերատորը կարող է զանգահարել ձեզ։`,
    },
    expired_unpaid: {
      title: 'Պատվերը չեղարկված է՝ չվճարված',
      body: (a) => `Պատվեր #${a.id}՝ քարտային վճարումը 30 րոպեի ընթացքում չկատարվեց, ուստի պատվերը չեղարկվել է։ Կարող եք նոր պատվեր կատարել։`,
    },
    expired_no_cleaner: {
      title: 'Հավաքարար չգտանք',
      body: (a) =>
        `Պատվեր #${a.id}՝ մինչև նշանակված ժամը հավաքարար չգտնվեց, ուստի պատվերը չեղարկվել է։` +
        (a.refund ? ' Քարտով վճարած գումարը կվերադարձնենք։' : ' Կարող եք նոր պատվեր կատարել ուրիշ ժամի։'),
    },
  },
  ru: {
    assigned: {
      title: 'Клинер назначен',
      body: (a) => (a.cleaner ? `Ваш клинер: ${a.cleaner} (заказ №${a.id}).` : `Заказ №${a.id}`),
    },
    on_the_way: { title: 'Клинер едет к вам', body: () => 'Пожалуйста, убедитесь, что кто-то сможет открыть дверь.' },
    not_left_yet: {
      title: 'Клинер ещё не выехал',
      body: (a) => `Заказ №${a.id}: клинер ещё не выехал. Мы сообщим, когда он отправится.`,
    },
    in_progress: { title: 'Уборка началась', body: (a) => `Заказ №${a.id}: клинер приступил к работе.` },
    done: {
      title: 'Проверьте результат',
      body: (a) => `Заказ №${a.id}: уборка завершена. Посмотрите фото, подтвердите и оцените.`,
    },
    confirm_reminder: {
      title: 'Проверьте результат',
      body: (a) => `Заказ №${a.id}: мы ждём вашего подтверждения. Без ответа оно произойдёт автоматически.`,
    },
    dispute_resolved: {
      title: 'Ответ на вашу жалобу',
      body: (a) => `Заказ №${a.id}: оператор рассмотрел вашу жалобу. Откройте, чтобы увидеть ответ.`,
    },
    cancelled: {
      title: 'Заказ отменён',
      body: (a) =>
        `Нам пришлось отменить заказ №${a.id}.` +
        (a.refund ? ' Оплату картой мы вернём.' : ' Вы можете оформить новый заказ в любое время.'),
    },
    rescheduled: {
      title: 'Время изменено',
      body: (a) =>
        a.cleaner
          ? `Заказ №${a.id}: ${a.cleaner} придёт в новое время.`
          : `Заказ №${a.id}: ищем клинера на новое время.`,
    },
    paid: { title: 'Оплата получена', body: (a) => `Заказ №${a.id} оплачен картой. Спасибо!` },
    payment_failed: {
      title: 'Оплата не прошла',
      body: (a) => `Заказ №${a.id}: оплата картой не прошла. Откройте заказ, чтобы попробовать снова.`,
    },
    repeat_pay: {
      title: 'Следующая уборка забронирована',
      body: (a) => `Заказ №${a.id} на ${a.date} в ${a.time}. Пожалуйста, оплатите картой в приложении.`,
    },
    remeasured: {
      title: 'Цена пересчитана',
      body: (a) => `Заказ №${a.id}: после замера на месте новая цена — ${dram(a.amount)}. Подробности в приложении.`,
    },
    no_worker_nearby: {
      title: 'Рядом с вами клинер не найден',
      body: (a) => `Заказ №${a.id}: рядом с вами клинера нет. Мы отправим вам клинера из нашего резерва.`,
    },
    cleaner_cancelled: {
      title: 'Ищем другого клинера',
      body: (a) => `Заказ №${a.id}: клинер не сможет приехать. Мы ищем вам другого, оператор может вам позвонить.`,
    },
    expired_unpaid: {
      title: 'Заказ отменён: не оплачен',
      body: (a) => `Заказ №${a.id}: оплата картой не поступила за 30 минут, поэтому заказ отменён. Вы можете оформить новый.`,
    },
    expired_no_cleaner: {
      title: 'Клинер не найден',
      body: (a) =>
        `Заказ №${a.id}: до назначенного времени мы не нашли клинера, поэтому заказ отменён.` +
        (a.refund ? ' Оплату картой мы вернём.' : ' Вы можете оформить новый заказ на другое время.'),
    },
  },
  en: {
    assigned: {
      title: 'Cleaner assigned',
      body: (a) => (a.cleaner ? `${a.cleaner} will clean your home (order #${a.id}).` : `Order #${a.id}`),
    },
    on_the_way: { title: 'Your cleaner is on the way', body: () => 'Please make sure someone can open the door.' },
    not_left_yet: {
      title: 'Your cleaner has not left yet',
      body: (a) => `Order #${a.id}: the cleaner has not left yet. We will tell you when she does.`,
    },
    in_progress: { title: 'Cleaning has started', body: (a) => `Order #${a.id}: the cleaner has started work.` },
    done: {
      title: 'Please check the result',
      body: (a) => `Order #${a.id}: the cleaning is done. Look at the photos, confirm and rate it.`,
    },
    confirm_reminder: {
      title: 'Please check the result',
      body: (a) => `Order #${a.id}: we are waiting for your confirmation. Without an answer it is confirmed automatically.`,
    },
    dispute_resolved: {
      title: 'Your report was answered',
      body: (a) => `Order #${a.id}: the operator has looked at your report. Open it to see the answer.`,
    },
    cancelled: {
      title: 'Order cancelled',
      body: (a) =>
        `We had to cancel order #${a.id}.` +
        (a.refund ? " We'll refund your card payment." : ' You can book again at any time.'),
    },
    rescheduled: {
      title: 'Time changed',
      body: (a) =>
        a.cleaner
          ? `Order #${a.id}: ${a.cleaner} will come at the new time.`
          : `Order #${a.id}: we're finding a cleaner for the new time.`,
    },
    paid: { title: 'Payment received', body: (a) => `Order #${a.id} is paid by card. Thank you!` },
    payment_failed: {
      title: "Payment didn't go through",
      body: (a) => `Order #${a.id}: the card payment failed. Open the order to try again.`,
    },
    repeat_pay: {
      title: 'Next cleaning booked',
      body: (a) => `Order #${a.id} on ${a.date} ${a.time}. Please pay by card in the app.`,
    },
    remeasured: {
      title: 'Price recalculated',
      body: (a) => `Order #${a.id}: after measuring on site, the new price is ${dram(a.amount)}. See the details in the app.`,
    },
    no_worker_nearby: {
      title: 'No cleaner found near you',
      body: (a) => `Order #${a.id}: no cleaner found near you. We are sending you a cleaner from our reserve.`,
    },
    cleaner_cancelled: {
      title: 'Finding you another cleaner',
      body: (a) => `Order #${a.id}: your cleaner can't come. We are finding you another cleaner; an operator may call you.`,
    },
    expired_unpaid: {
      title: 'Order cancelled: not paid',
      body: (a) => `Order #${a.id}: the card payment wasn't made within 30 minutes, so the order was cancelled. You can book again.`,
    },
    expired_no_cleaner: {
      title: 'No cleaner found',
      body: (a) =>
        `Order #${a.id}: we couldn't find a cleaner before the booked time, so the order was cancelled.` +
        (a.refund ? ' Your card payment will be refunded.' : ' You can book again for another time.'),
    },
  },
};

/** Russian plural of "step" (шаг, шага, шагов). */
const ruSteps = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'шаг' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'шага' : 'шагов');

const dram = (n?: number) => `${(n ?? 0).toLocaleString('en-US').replace(/,/g, ' ')} ֏`;

/** What a cleaner using the app hears: about her jobs, and the decision on her application. */
export type StaffEvent =
  | 'job_offer'
  | 'job_offer_preferred'
  | 'job_assigned'
  | 'job_cancelled'
  | 'job_moved'
  | 'job_changed'
  | 'job_remeasured'
  | 'job_removed'
  | 'job_confirmed'
  | 'job_disputed'
  | 'application_approved'
  | 'application_rejected'
  | 'application_reminder'
  | 'payout_paid'
  | 'payout_rejected';

const STAFF_TEXTS: Record<PushLanguage, Record<StaffEvent, Text>> = {
  hy: {
    job_offer_preferred: {
      title: 'Հաճախորդը ձեզ է ընտրել',
      body: (a) => `Պատվեր #${a.id}՝ ${a.date ? `${a.date}, ժամը ${a.time}` : 'հնարավորինս շուտ'}։ Հաճախորդը հենց ձեզ է խնդրել։ Բացեք՝ ընդունելու համար։`,
    },
    job_offer: {
      title: 'Աշխատանքի առաջարկ',
      body: (a) => `Պատվեր #${a.id}՝ ${a.date ? `${a.date}, ժամը ${a.time}` : 'հնարավորինս շուտ'}։ Բացեք՝ ընդունելու համար։`,
    },
    job_assigned: {
      title: 'Նոր աշխատանք',
      body: (a) => `Պատվեր #${a.id}՝ ${a.date ? `${a.date}, ժամը ${a.time}` : 'հնարավորինս շուտ'}։ Բացեք՝ հաստատելու համար։`,
    },
    job_cancelled: { title: 'Աշխատանքը չեղարկված է', body: (a) => `Պատվեր #${a.id}-ը չեղարկվել է։ Չգնաք։` },
    job_removed: { title: 'Աշխատանքը հանված է', body: (a) => `Պատվեր #${a.id}-ն այլևս ձերը չէ։ Չգնաք։` },
    job_confirmed: { title: 'Աշխատանքը հաստատված է', body: (a) => `Պատվեր #${a.id}՝ հաճախորդը հաստատեց արդյունքը։ Գումարը հաշվվում է։` },
    job_disputed: {
      title: 'Հաճախորդը բողոք է ներկայացրել',
      body: (a) => `Պատվեր #${a.id}՝ օպերատորը կքննի այն։ Գումարը կհաշվվի լուծումից հետո։`,
    },
    job_moved: {
      title: 'Աշխատանքի ժամը փոխվել է',
      body: (a) => `Պատվեր #${a.id}՝ նոր ժամը ${a.date ? `${a.date}, ${a.time}` : 'հնարավորինս շուտ'}։ Խնդրում ենք նորից հաստատել։`,
    },
    job_changed: {
      title: 'Պատվերը փոխվել է',
      body: (a) => `Պատվեր #${a.id}՝ հաճախորդը փոխել է մանրամասները։ Բացեք՝ տեսնելու համար։`,
    },
    application_approved: {
      title: 'Բարի գալուստ AnYclean',
      body: () => 'Ձեր հայտը հաստատված է։ Ավելացրեք ձեր ազատ ժամերը, և մենք աշխատանք կուղարկենք։',
    },
    application_rejected: { title: 'Ձեր հայտի մասին', body: () => 'Այս անգամ չենք կարող ընդունել ձեր հայտը։' },
    application_reminder: {
      title: 'Ավարտեք ձեր հայտը',
      body: (a) => `AnYclean-ով վաստակելը սկսելուն ձեզ մնացել է ${a.steps} քայլ։ Ավարտեք հայտը։`,
    },
    payout_paid: { title: 'Վճարումը կատարված է', body: (a) => `${dram(a.amount)} գումարը փոխանցվել է ձեր հաշվեհամարին։` },
    job_remeasured: {
      title: 'Գինը վերահաշվարկվել է',
      body: (a) => `Պատվեր #${a.id}՝ չափումից հետո նոր գինը ${dram(a.amount)} է։ Բացեք՝ տեսնելու, թե որքան կանխիկ վերցնել։`,
    },
    payout_rejected: { title: 'Վճարման հայտը մերժված է', body: (a) => `${dram(a.amount)} գումարը վերադարձվել է ձեր մնացորդին։ Զանգահարեք մեզ։` },
  },
  ru: {
    job_offer_preferred: {
      title: 'Клиент просит вас',
      body: (a) => `Заказ №${a.id}: ${a.date ? `${a.date} в ${a.time}` : 'как можно скорее'}. Клиент попросил именно вас. Откройте, чтобы принять.`,
    },
    job_offer: {
      title: 'Предложение работы',
      body: (a) => `Заказ №${a.id}: ${a.date ? `${a.date} в ${a.time}` : 'как можно скорее'}. Откройте, чтобы принять.`,
    },
    job_assigned: {
      title: 'Новая работа',
      body: (a) => `Заказ №${a.id}: ${a.date ? `${a.date} в ${a.time}` : 'как можно скорее'}. Откройте, чтобы подтвердить.`,
    },
    job_cancelled: { title: 'Работа отменена', body: (a) => `Заказ №${a.id} отменён. Ехать не нужно.` },
    job_removed: { title: 'Работа снята', body: (a) => `Заказ №${a.id} больше не ваш. Ехать не нужно.` },
    job_confirmed: { title: 'Работа подтверждена', body: (a) => `Заказ №${a.id}: клиент подтвердил результат. Заработок засчитан.` },
    job_disputed: {
      title: 'Клиент сообщил о проблеме',
      body: (a) => `Заказ №${a.id}: оператор разберётся. Заработок засчитают после решения.`,
    },
    job_moved: {
      title: 'Время работы изменено',
      body: (a) => `Заказ №${a.id}: новое время ${a.date ? `${a.date} в ${a.time}` : 'как можно скорее'}. Подтвердите ещё раз.`,
    },
    job_changed: {
      title: 'Заказ изменён',
      body: (a) => `Заказ №${a.id}: клиент изменил детали. Откройте, чтобы посмотреть.`,
    },
    application_approved: {
      title: 'Добро пожаловать в AnYclean',
      body: () => 'Ваша заявка одобрена. Добавьте своё свободное время, и мы будем присылать вам работу.',
    },
    application_rejected: { title: 'О вашей заявке', body: () => 'К сожалению, сейчас мы не можем принять вашу заявку.' },
    application_reminder: {
      title: 'Завершите заявку',
      body: (a) => `До начала заработка с AnYclean вам осталось ${a.steps} ${ruSteps(a.steps ?? 0)}. Завершите заявку.`,
    },
    payout_paid: { title: 'Выплата отправлена', body: (a) => `${dram(a.amount)} переведено на ваш счёт.` },
    job_remeasured: {
      title: 'Цена пересчитана',
      body: (a) => `Заказ №${a.id}: после замера новая цена — ${dram(a.amount)}. Откройте, чтобы увидеть, сколько взять наличными.`,
    },
    payout_rejected: { title: 'Выплата отклонена', body: (a) => `${dram(a.amount)} вернулись на ваш баланс. Позвоните нам.` },
  },
  en: {
    job_offer_preferred: {
      title: 'A client asked for you',
      body: (a) => `Order #${a.id}: ${a.date ? `${a.date} at ${a.time}` : 'as soon as possible'}. A client asked for you. Open the app to accept.`,
    },
    job_offer: {
      title: 'Job offer',
      body: (a) => `Order #${a.id}: ${a.date ? `${a.date} at ${a.time}` : 'as soon as possible'}. Open the app to accept.`,
    },
    job_assigned: {
      title: 'New job',
      body: (a) => `Order #${a.id}: ${a.date ? `${a.date} at ${a.time}` : 'as soon as possible'}. Open it to confirm.`,
    },
    job_cancelled: { title: 'Job cancelled', body: (a) => `Order #${a.id} was cancelled. No need to go.` },
    job_removed: { title: 'Job taken off your list', body: (a) => `Order #${a.id} is no longer yours. No need to go.` },
    job_confirmed: { title: 'Job confirmed', body: (a) => `Order #${a.id}: the client confirmed the result. Your earnings count.` },
    job_disputed: {
      title: 'The client reported a problem',
      body: (a) => `Order #${a.id}: the operator will look into it. Your earnings count after the decision.`,
    },
    job_moved: {
      title: 'Job time changed',
      body: (a) => `Order #${a.id}: new time ${a.date ? `${a.date} at ${a.time}` : 'as soon as possible'}. Please confirm again.`,
    },
    job_changed: {
      title: 'Job details changed',
      body: (a) => `Order #${a.id}: the client changed the details. Open it to see them.`,
    },
    application_approved: {
      title: 'Welcome to AnYclean',
      body: () => 'Your application is approved. Add your free time and we will send you jobs.',
    },
    application_rejected: { title: 'About your application', body: () => "We can't take your application this time." },
    application_reminder: {
      title: 'Finish your application',
      body: (a) => `You are ${a.steps} ${a.steps === 1 ? 'step' : 'steps'} from starting to earn with AnYclean. Finish your application.`,
    },
    payout_paid: { title: 'Payout sent', body: (a) => `${dram(a.amount)} was transferred to your account.` },
    job_remeasured: {
      title: 'Price recalculated',
      body: (a) => `Order #${a.id}: after measuring, the new price is ${dram(a.amount)}. Open the app to see how much cash to take.`,
    },
    payout_rejected: { title: 'Payout rejected', body: (a) => `${dram(a.amount)} is back in your balance. Please call us.` },
  },
};

/** The start in Yerevan time as DD.MM.YYYY and HH:MM; empty for "as soon as possible". */
export function yerevanDateTime(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const local = new Date(Date.parse(iso) + YEREVAN_OFFSET_MS).toISOString();
  return { date: `${local.slice(8, 10)}.${local.slice(5, 7)}.${local.slice(0, 4)}`, time: local.slice(11, 16) };
}

export function pushText(language: PushLanguage, event: PushEvent, args: TextArgs) {
  const text = TEXTS[language][event];
  return { title: text.title, body: text.body(args) };
}

// ---- Tokens ----

/** Registers (or moves) a device's token to this session. One device = one token = one signed-in client. */
export function registerToken(db: DB, userId: number, sessionHash: string, token: string, language: PushLanguage) {
  db.prepare(
    `INSERT INTO push_tokens (token, user_id, session_hash, language) VALUES (?, ?, ?, ?)
     ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, session_hash = excluded.session_hash,
       language = excluded.language, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(token, userId, sessionHash, language);
}

/** Removes the token if it belongs to this client (another client's token is left alone). */
export function unregisterToken(db: DB, userId: number, token: string) {
  db.prepare('DELETE FROM push_tokens WHERE token = ? AND user_id = ?').run(token, userId);
}

function removeToken(db: DB, token: string) {
  db.prepare('DELETE FROM push_tokens WHERE token = ?').run(token);
}

// ---- Sending ----

/** The transport per database, set by createApp; none means push is off (most tests, scripts). */
const transports = new WeakMap<DB, { transport: PushTransport; pending: Set<Promise<void>> }>();

export function setPushTransport(db: DB, transport: PushTransport | null) {
  if (transport) transports.set(db, { transport, pending: new Set() });
  else transports.delete(db);
}

/** Resolves when every notification started so far has been sent (tests, and the CLI before exiting). */
export async function pushIdle(db: DB) {
  const entry = transports.get(db);
  while (entry?.pending.size) await Promise.all(entry.pending);
}

type OrderInfo = {
  client_id: number;
  cleaner_name: string | null;
  cleaner_user_id: number | null;
  payment_status: string;
  scheduled_at: string | null;
  total: number;
};

/** What a change to the order means for the cleaner on it, if she uses the app. */
const CLEANER_EVENTS: Partial<Record<PushEvent, StaffEvent>> = {
  assigned: 'job_assigned',
  cancelled: 'job_cancelled',
  rescheduled: 'job_moved',
  remeasured: 'job_remeasured',
};

/**
 * Sends to every device signed in to the account, each in its own language. Never throws and never waits for the
 * network: sending runs in the background, and a failed push is only logged.
 */
function sendToUser(
  db: DB,
  userId: number,
  text: (language: PushLanguage) => { title: string; body: string },
  data: PushMessage['data'],
) {
  const entry = transports.get(db);
  if (!entry) return;
  const cutoff = new Date(Date.now() - SESSION_DAYS * 86_400_000).toISOString();
  const tokens = db
    .prepare(
      `SELECT push_tokens.token, push_tokens.language FROM push_tokens
       JOIN sessions ON sessions.token_hash = push_tokens.session_hash
       WHERE push_tokens.user_id = ? AND sessions.created_at >= ?`,
    )
    .all(userId, cutoff) as { token: string; language: PushLanguage }[];
  if (!tokens.length) return;
  const messages = tokens.map(({ token, language }): PushMessage => ({
    to: token,
    ...text(PUSH_LANGUAGES.includes(language) ? language : 'hy'),
    data,
    sound: 'default',
    channelId: ANDROID_CHANNEL,
    priority: 'high',
  }));
  const job = sendMessages(db, entry.transport, messages)
    .catch((err) => console.error('Push failed', err))
    .finally(() => entry.pending.delete(job));
  entry.pending.add(job);
}

/**
 * Tells the order's client what happened, on every device signed in to the account, each in its own language;
 * when the job is given to, moved for or taken from a cleaner who uses the app, she hears too. Call after the
 * change is committed. Never throws and never waits for the network (a failed push is only logged; the app still
 * shows the status when opened).
 */
export function notifyOrder(db: DB, orderId: number, event: PushEvent, { skipCleaner = false } = {}) {
  if (!transports.get(db)) return;
  try {
    const order = db
      .prepare(
        `SELECT orders.client_id, orders.payment_status, orders.scheduled_at, orders.total, cleaners.name AS cleaner_name,
           cleaners.user_id AS cleaner_user_id
         FROM orders LEFT JOIN cleaners ON cleaners.id = orders.cleaner_id WHERE orders.id = ?`,
      )
      .get(orderId) as OrderInfo | undefined;
    if (!order) return;
    const args = {
      id: orderId,
      cleaner: order.cleaner_name,
      refund: order.payment_status === 'refund_due',
      amount: order.total,
      ...yerevanDateTime(order.scheduled_at),
    };
    sendToUser(db, order.client_id, (lang) => pushText(lang, event, args), { url: `/order/${orderId}`, orderId });
    const staffEvent = CLEANER_EVENTS[event];
    if (staffEvent && order.cleaner_user_id !== null && !skipCleaner) {
      sendToUser(db, order.cleaner_user_id, staffText(staffEvent, args), { url: '/cleaner' });
    }
  } catch (err) {
    console.error('Push failed', err);
  }
}

const staffText = (event: StaffEvent, args: TextArgs) => (lang: PushLanguage) => ({
  title: STAFF_TEXTS[lang][event].title,
  body: STAFF_TEXTS[lang][event].body(args),
});

/**
 * Tells a cleaner who uses the app about a job offered to her, or one she is no longer on (the client cancelled
 * it, a move or the dispatcher gave it to someone else), a change the client made to its details (`job_changed`), or
 * the client's verdict on her work. The order's own
 * changes reach her through notifyOrder.
 * Never throws.
 */
export function notifyCleaner(
  db: DB,
  cleanerId: number,
  orderId: number,
  event:
    | 'job_offer'
    | 'job_offer_preferred'
    | 'job_cancelled'
    | 'job_changed'
    | 'job_removed'
    | 'job_confirmed'
    | 'job_disputed',
) {
  if (!transports.get(db)) return;
  try {
    const row = db.prepare('SELECT user_id FROM cleaners WHERE id = ?').get(cleanerId) as
      | { user_id: number | null }
      | undefined;
    if (!row?.user_id) return;
    const order = db.prepare('SELECT scheduled_at FROM orders WHERE id = ?').get(orderId) as
      | { scheduled_at: string | null }
      | undefined;
    const args = { id: orderId, cleaner: null, refund: false, ...yerevanDateTime(order?.scheduled_at ?? null) };
    sendToUser(db, row.user_id, staffText(event, args), { url: '/cleaner' });
  } catch (err) {
    console.error('Push failed', err);
  }
}

/** Tells an applicant that her application was approved or rejected. Never throws. */
export function notifyApplicant(db: DB, cleanerId: number, event: 'application_approved' | 'application_rejected') {
  if (!transports.get(db)) return;
  try {
    const row = db.prepare('SELECT user_id FROM cleaners WHERE id = ?').get(cleanerId) as
      | { user_id: number | null }
      | undefined;
    if (!row?.user_id) return;
    const args = { id: 0, cleaner: null, refund: false, date: '', time: '' };
    sendToUser(db, row.user_id, staffText(event, args), { url: '/cleaner' });
  } catch (err) {
    console.error('Push failed', err);
  }
}

/** Nudges a draft applicant to finish: `steps` application steps are left. Never throws. */
export function notifyApplicationReminder(db: DB, userId: number, steps: number) {
  if (!transports.get(db)) return;
  try {
    const args = { id: 0, cleaner: null, refund: false, date: '', time: '', steps };
    sendToUser(db, userId, staffText('application_reminder', args), { url: '/cleaner' });
  } catch (err) {
    console.error('Push failed', err);
  }
}

/** Tells a cleaner who uses the app that her payout request was paid or rejected. Never throws. */
export function notifyPayout(db: DB, cleanerId: number, event: 'payout_paid' | 'payout_rejected', amount: number) {
  if (!transports.get(db)) return;
  try {
    const row = db.prepare('SELECT user_id FROM cleaners WHERE id = ?').get(cleanerId) as
      | { user_id: number | null }
      | undefined;
    if (!row?.user_id) return;
    const args = { id: 0, cleaner: null, refund: false, date: '', time: '', amount };
    sendToUser(db, row.user_id, staffText(event, args), { url: '/cleaner' });
  } catch (err) {
    console.error('Push failed', err);
  }
}

/** Sends in batches. A token Expo calls DeviceNotRegistered is dropped; others wait for their receipt. */
export async function sendMessages(db: DB, transport: PushTransport, messages: PushMessage[], now = Date.now()) {
  for (let i = 0; i < messages.length; i += SEND_BATCH) {
    const batch = messages.slice(i, i + SEND_BATCH);
    const tickets = await transport.send(batch);
    tickets.forEach((ticket, j) => {
      const token = batch[j].to;
      if (ticket.status === 'ok') {
        db.prepare('INSERT OR IGNORE INTO push_receipts (id, token, sent_at) VALUES (?, ?, ?)').run(
          ticket.id,
          token,
          now,
        );
      } else if (ticket.details?.error === 'DeviceNotRegistered') {
        removeToken(db, token);
      } else {
        console.error('Push not accepted', token, ticket.details?.error ?? ticket.message);
      }
    });
  }
}

/**
 * Reads delivery receipts at least 15 minutes old and drops tokens of uninstalled apps (DeviceNotRegistered).
 * Receipts Expo no longer keeps (after 24 hours) are forgotten. Run every few minutes.
 */
export async function checkReceipts(db: DB, transport = transports.get(db)?.transport, now = Date.now()) {
  if (!transport) return;
  db.prepare('DELETE FROM push_receipts WHERE sent_at < ?').run(now - RECEIPT_TTL_MS);
  const due = db
    .prepare('SELECT id, token FROM push_receipts WHERE sent_at <= ? ORDER BY sent_at')
    .all(now - RECEIPT_DELAY_MS) as { id: string; token: string }[];
  for (let i = 0; i < due.length; i += RECEIPT_BATCH) {
    const batch = due.slice(i, i + RECEIPT_BATCH);
    const receipts = await transport.receipts(batch.map((r) => r.id));
    for (const { id, token } of batch) {
      const receipt = receipts[id];
      if (!receipt) continue; // not ready yet: asked again next time, until it expires
      if (receipt.status === 'error') {
        if (receipt.details?.error === 'DeviceNotRegistered') removeToken(db, token);
        else console.error('Push not delivered', token, receipt.details?.error ?? receipt.message);
      }
      db.prepare('DELETE FROM push_receipts WHERE id = ?').run(id);
    }
  }
}
