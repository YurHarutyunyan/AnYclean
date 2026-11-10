import type { District, Location } from './districts';
import type { KitItem } from './kit';
import type { RepeatEvery } from './policy';
import type { ApartmentSize } from './pricing';

export const ORDER_STATUSES = ['searching', 'assigned', 'on_the_way', 'in_progress', 'done', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The happy path, in order. The client can cancel only the first two; the dispatcher until it is done. */
export const STATUS_FLOW: OrderStatus[] = ['searching', 'assigned', 'on_the_way', 'in_progress', 'done'];

/**
 * Status changes the dispatcher and the cleaner can make. The cleaner's steps (CLEANER_JOB_STEPS) never include
 * `cancelled`, and the client's own cancelling is limited to CANCELLABLE. Taking `on_the_way` back to `assigned`
 * is not here: it is its own panel action (revertToAssigned on the server).
 */
export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  searching: ['assigned', 'cancelled'],
  assigned: ['assigned', 'on_the_way', 'cancelled'],
  on_the_way: ['in_progress', 'cancelled'],
  in_progress: ['done', 'cancelled'],
  done: [],
  cancelled: [],
};

/** Orders the client can still cancel or move to another time (see shared/policy.ts). */
export const CANCELLABLE: OrderStatus[] = ['searching', 'assigned'];

/**
 * What the client can change on an order (`POST /orders/:id/edit`). The address text, notes and contact phone change
 * at any time until the order is done or cancelled. The size and window washing change the price and length of the
 * job, so like the time they change only while the order is still CANCELLABLE. So does the area.
 */
export const EDITABLE_FIELDS = ['address', 'notes', 'phone', 'apartmentSize', 'areaM2', 'windows'] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export const JOB_FIELDS: EditableField[] = ['apartmentSize', 'areaM2', 'windows'];

/** What `POST /orders/:id/edit` takes; a field left out stays as it is. */
export type EditOrderBody = {
  address?: string;
  notes?: string;
  phone?: string;
  apartmentSize?: ApartmentSize;
  areaM2?: number;
  /** With `areaM2`: false when it is a picked range's max (see AREA_RANGES). Default true. */
  areaExact?: boolean;
  windows?: boolean;
};

export function isFinal(status: OrderStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

/**
 * `phone` is the contact number (the cleaner and dispatcher call it). `email` + `hasPassword`: the account can also
 * sign in with email + password (null while no email is set). `phone` is null until a password sign-up gives one
 * when ordering. `username` is the login name of an account made by name (null for the others until chosen).
 */
export type User = {
  id: number;
  name: string;
  username: string | null;
  phone: string | null;
  email: string | null;
  hasPassword: boolean;
};
export type AuthResponse = { token: string; user: User };

export type Cleaner = { id: number; name: string; phone: string; rating: number };

/** The longest "about me" a cleaner can save, and how much of it the client sees on her card. */
export const ABOUT_MAX = 200;
export const ABOUT_SHOWN = 140;

/**
 * The cleaner as the client sees her on the order: the trusted card, built from what we already hold. `verified`:
 * approved by the dispatcher after the selfie + ID check (panel-added cleaners without documents are not).
 * `since`: the month she joined (YYYY-MM, Yerevan time), null when unknown. `about` is cut to ABOUT_SHOWN characters.
 */
export type OrderCleaner = Cleaner & { verified: boolean; jobsDone: number; since: string | null; about: string };

/** Working hours per weekday (0 = Sunday), as [from, to] in whole hours, Yerevan time. Missing day = day off. */
export type WeekSchedule = Partial<Record<number, [number, number]>>;

/** `pending`: applied in the app, waiting for a dispatcher; `rejected` can apply again. */
export const CLEANER_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type CleanerStatus = (typeof CLEANER_STATUSES)[number];

/** Photos an applicant takes for verification. The ID's back is optional (a passport has one page). */
export const CLEANER_DOCUMENTS = ['selfie', 'id_front', 'id_back', 'kit'] as const;
export type CleanerDocument = (typeof CLEANER_DOCUMENTS)[number];
/** Needed before a dispatcher can approve the application. */
export const REQUIRED_DOCUMENTS: readonly CleanerDocument[] = ['selfie', 'id_front', 'kit'];

/** Where a cleaner starts from: her home pin and its address, set on the map in the app. */
export type CleanerHome = { location: Location; address: string };

/** A time a cleaner is free: one Yerevan day (YYYY-MM-DD), from–to in whole hours (to 24 = midnight). */
export type FreePeriod = { id: number; date: string; from: number; to: number };

/**
 * The signed-in user's own cleaner record (GET /cleaner). `active` is the office's switch (false while pending or
 * paused by a dispatcher); `onDuty` is hers: whether she takes new jobs. `periods`: her free times from today on;
 * she is booked only inside them.
 */
export type CleanerSelf = {
  status: CleanerStatus;
  /** How many clients have her as a favourite (a count only; she never sees who). Absent in older servers. */
  favouritedBy?: number;
  /** False while the application is a draft: details saved, but the selfie and ID front aren't sent in yet. */
  submitted: boolean;
  active: boolean;
  onDuty: boolean;
  /** Yerevan districts and provinces she works in. */
  districts: District[];
  periods: FreePeriod[];
  /** Null until she sets it; without it she gets no automatic offers. */
  home: CleanerHome | null;
  about: string;
  /** Verification while pending: the photos uploaded so far and the kit items she has. */
  documents: CleanerDocument[];
  kitItems: KitItem[];
};

/** Her answer to an assigned job: `pending` until she confirms or says she can't come (app or SMS 1/2). */
export type JobConfirmation = 'pending' | 'confirmed' | 'declined';

/**
 * A job as the cleaner sees it (GET /cleaner/jobs): where, when and what, but not the client's name, phone or notes
 * (the dispatcher passes those on when needed, as the privacy policy says).
 */
export type CleanerJob = {
  id: number;
  status: OrderStatus;
  /** null: as soon as possible. */
  scheduledAt: string | null;
  hours: number;
  address: string;
  district: District | null;
  location: Location | null;
  apartmentSize: ApartmentSize;
  /** The area the client gave (m²); null on orders made before it was asked, absent from older servers. */
  areaM2?: number | null;
  /** false: `areaM2` is the max of a range the client picked, not a measured figure. */
  areaExact?: boolean;
  deep: boolean;
  windows: boolean;
  confirmation: JobConfirmation | null;
  /** Cash to take from the client at the end; 0 when paid by card. */
  cashToCollect: number;
  /** The order total (what the client pays, after any promo). Older servers omit it. */
  total?: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** After 'done': whether the client has checked the result (null before). Earnings count once 'confirmed'. */
  clientConfirmation: ClientConfirmation | null;
  /** Her before/after photos of the job as signed server paths (empty in offers). */
  photos: WorkPhotos;
};

/** Photos the cleaner takes at the job: before she starts (optional) and after she finishes (at least one). */
export const WORK_PHOTO_KINDS = ['before', 'after'] as const;
export type WorkPhotoKind = (typeof WORK_PHOTO_KINDS)[number];
export const MAX_WORK_PHOTOS = 6;
/** Server paths such as /photos/work/12?exp=...&sig=... (open them as API_URL + path). */
export type WorkPhotos = Record<WorkPhotoKind, string[]>;

/**
 * The client's check of a finished job: 'pending' for CONFIRMATION_HOURS after 'done' (then it confirms by itself),
 * 'confirmed' ("Looks good", or by timeout, or the dispatcher found for the cleaner), 'disputed' (reported a
 * problem, waits for the dispatcher), 'disputed_upheld' (the dispatcher found for the client). null: not done yet.
 */
export const CLIENT_CONFIRMATIONS = ['pending', 'confirmed', 'disputed', 'disputed_upheld'] as const;
export type ClientConfirmation = (typeof CLIENT_CONFIRMATIONS)[number];
export const CONFIRMATION_HOURS = 24;
/** The client is reminded once, this many hours after the job was done. */
export const CONFIRMATION_REMINDER_HOURS = 12;
/** A report of a problem needs this many characters of explanation and takes up to MAX_DISPUTE_PHOTOS photos. */
export const MIN_DISPUTE_TEXT = 10;
export const MAX_DISPUTE_PHOTOS = 4;

/** How the dispatcher settled a dispute. */
export const DISPUTE_OUTCOMES = ['cleaner_right', 'partial', 'client_right'] as const;
export type DisputeOutcome = (typeof DISPUTE_OUTCOMES)[number];

/**
 * A job offered to her automatically (GET /cleaner/offers): she accepts or declines before `expiresAt`, then it
 * goes to the next nearest free cleaner. `distanceKm` is from her home pin.
 */
export type JobOffer = { offerId: number; expiresAt: string; distanceKm: number; job: CleanerJob };

/** What the cleaner can move her job to, in order. */
export const CLEANER_JOB_STEPS = ['on_the_way', 'in_progress', 'done'] as const;
export type CleanerJobStep = (typeof CLEANER_JOB_STEPS)[number];

/** POST /cleaner/apply */
export type CleanerApplication = { districts: District[]; home: CleanerHome; about: string };
/** One range of whole hours within a day (to 24 = midnight). */
export type HourRange = { from: number; to: number };
/** One day (YYYY-MM-DD, Yerevan time) with its own ranges; `replace` swaps the day's existing periods for these. */
export type FreeDay = { date: string; ranges: HourRange[]; replace?: boolean };
/**
 * POST /cleaner/periods: either `days` (each day with its own ranges) or, as older app builds send it, the same
 * hours on each of `dates`.
 */
export type NewFreePeriods = { days: FreeDay[] } | { dates: string[]; from: number; to: number };

export type OrderSummary = {
  id: number;
  status: OrderStatus;
  address: string;
  scheduledAt: string | null;
  district: District | null;
  /** The town or village the map found for the pin. */
  city: string | null;
  /** Estimated length of the job. */
  hours: number;
  total: number;
  createdAt: string;
};

/**
 * What else happened besides a status change: `rescheduled` (moved by the client; `detail` is the old start,
 * or null for "as soon as possible"), `late_cancel` (cancelled less than FREE_CANCEL_HOURS before the start),
 * `repeat` (created by a repeat booking), `repeat_no_capacity` (created by a repeat although no cleaner was free),
 * `by_cleaner` (the cleaner moved her job along in the app: on the way, started, finished), `offer_accepted` (she
 * took an automatic offer; `detail` is the distance in km), `cleaner_declined` (the assigned cleaner can't come;
 * the order went back to searching; `detail` is her name), `expired` (the server cancelled the order; `detail` is
 * `unpaid`: a card order not paid in time, or `no_cleaner`: nobody took it before its start time), `confirmed` (the
 * client confirmed the result), `auto_confirmed` (no answer within CONFIRMATION_HOURS), `disputed` (the client reported
 * a problem), `dispute_resolved` (the dispatcher decided; `detail` is the DisputeOutcome), `edited` (the client changed
 * the order's details; `detail` is JSON `{ field: [old, new] }` for each EditableField that changed).
 */
export const EVENT_KINDS = [
  'rescheduled',
  'late_cancel',
  'repeat',
  'repeat_no_capacity',
  'by_cleaner',
  'offer_accepted',
  'cleaner_declined',
  'expired',
  'confirmed',
  'auto_confirmed',
  'disputed',
  'dispute_resolved',
  'edited',
  'remeasured',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Who made a change: the client herself, our team (a dispatcher in the panel), the cleaner, or the server on its own. */
export type EventActor = 'client' | 'team' | 'cleaner' | 'system';

/** One change in an edited event's detail: the value before and after. */
export type EditChanges = Partial<Record<EditableField, [string | number | boolean | null, string | number | boolean | null]>>;

/**
 * `status` is the order's status after the event. `actor`: who made it (sent to the client; older servers leave it
 * out).
 */
export type OrderEvent = {
  status: OrderStatus;
  at: string;
  kind: EventKind | null;
  detail: string | null;
  actor?: EventActor;
};

/** A repeat booking: a new order is created automatically, REPEAT_CREATE_DAYS_AHEAD days before each cleaning. */
export type Repeat = {
  id: number;
  everyDays: RepeatEvery;
  /** Start of the next cleaning to be created. */
  nextAt: string;
  active: boolean;
};

/**
 * Where the cleaner is while she is on her way: her phone's latest position and the straight-line distance and
 * estimated minutes from there to the address (null without a map pin). The position is kept after her phone stops
 * reporting, until the order leaves "on the way": `stale` is true once it is older than POSITION_FRESH_MINUTES, and
 * the client then shows it (and the minutes) as the last known. `positionAt` equals `updatedAt` (newer name).
 */
export type CleanerOnTheWay = {
  location: Location;
  updatedAt: string;
  positionAt?: string;
  stale?: boolean;
  distanceKm: number | null;
  etaMinutes: number | null;
};

/**
 * While she is on her way but her phone has never reported a position (`cleanerOnTheWay` is null): a time-based
 * guess. `basis` 'home': distance and minutes from her usual starting point (`start`, her home pin rounded to about
 * a kilometre); 'schedule': only `expectedAt` (the booked time) is known; 'none': nothing (an as-soon-as-possible
 * order without her home pin).
 */
export type CleanerEstimate = {
  basis: 'home' | 'schedule' | 'none';
  start: Location | null;
  distanceKm: number | null;
  etaMinutes: number | null;
  expectedAt: string | null;
};

/** Where an arrival time comes from: Yandex's driving time with traffic, or the straight-line estimate. */
export type EtaSource = 'yandex' | 'estimate';

/**
 * The arrival time the server computed when she set off and recomputes every 5 minutes while she is on her way.
 * `distanceM` is the route length (road for yandex, straight line for estimate). Absent in older servers.
 */
export type OrderEta = {
  minutes: number;
  distanceM: number | null;
  source: EtaSource;
  /** When it was computed. */
  updatedAt: string;
};

export type OrderDetail = OrderSummary & {
  /**
   * After the price was recalculated on site on a paid card order: the difference paid to the cleaner in cash
   * (higher price), or refunded to the card (lower price; `partialRefundedAt` once sent). Older servers omit them.
   */
  extraCash?: number;
  refundOwed?: number;
  partialRefundedAt?: string | null;
  apartmentSize: ApartmentSize;
  /** The area the client gave (m²); null on orders made before it was asked, absent from older servers. */
  areaM2?: number | null;
  /** false: `areaM2` is the max of a range the client picked, not a measured figure. */
  areaExact?: boolean;
  deep: boolean;
  windows: boolean;
  notes: string;
  location: Location | null;
  basePrice: number;
  deepPrice: number;
  windowsPrice: number;
  weekendSurcharge: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  cleaner: OrderCleaner | null;
  events: OrderEvent[];
  /** Server paths such as /photos/12?exp=...&sig=... (signed for a few hours; open them as API_URL + path) */
  photos: string[];
  rating: number | null;
  ratingComment: string | null;
  /** The repeat booking this order belongs to, if any. */
  repeat: Repeat | null;
  /** The promo code the order was booked with, if any; `total` is already after the discount. */
  promo?: { code: string; discount: number; originalTotal: number } | null;
  /** While the cleaner is on her way and her phone shares where she is; null otherwise. */
  cleanerOnTheWay: CleanerOnTheWay | null;
  /** On the way but no position reported yet: an estimate instead; null otherwise. Absent in older servers. */
  cleanerEstimate?: CleanerEstimate | null;
  /** The stored arrival time while she is on her way, once computed; null otherwise. Absent in older servers. */
  eta?: OrderEta | null;
  /** Automatic dispatch found nobody free; a dispatcher is looking for a cleaner by hand. */
  searchingManually: boolean;
  /** Nobody was found near the client: a worker from the reserve is being asked, or one took the order. Absent in older servers. */
  fromReserve?: boolean;
  /** The favourite cleaner the client asked for, if any. */
  preferredCleanerId?: number | null;
  /** Once done: the client's check of the result (null before). Absent in older servers. */
  clientConfirmation?: ClientConfirmation | null;
  /** When a pending check ends by itself. */
  confirmationDueAt?: string | null;
  /** The cleaner's before/after photos, once the job is done. Absent in older servers. */
  workPhotos?: WorkPhotos;
  /** The client's report of a problem, once made. */
  dispute?: OrderDispute | null;
};

/** The client's report of a problem, and the dispatcher's decision once made (`outcome` null while open). */
export type OrderDispute = {
  text: string;
  photos: string[];
  at: string;
  outcome: DisputeOutcome | null;
  /** The dispatcher's note for the client's report (shown to the client as the answer). */
  note: string | null;
};

/** Cash to the cleaner after the job, or card in the app before it. */
export const PAYMENT_METHODS = ['cash', 'card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/**
 * `not_required` for cash orders. `refund_due`: paid by card, but the order was cancelled.
 * `refunded`: the dispatcher has sent that money back.
 */
export type PaymentStatus = 'not_required' | 'pending' | 'paid' | 'failed' | 'refund_due' | 'refunded';

export type CreateOrderBody = {
  address: string;
  /** The map pin, if the client set one. */
  location: Location | null;
  district: District | null;
  /** The town or village the map found for the pin, e.g. "Yerevan", "Abovyan". */
  city?: string | null;
  scheduledAt: string | null;
  apartmentSize: ApartmentSize;
  /** The apartment's area in m² (MIN_AREA_M2..MAX_AREA_M2). The app always sends it; older builds don't. */
  areaM2?: number | null;
  /** false: `areaM2` is the max of a range the client picked (see AREA_RANGES). Default true. */
  areaExact?: boolean;
  deep: boolean;
  windows: boolean;
  notes: string;
  paymentMethod: PaymentMethod;
  /** Book the same cleaning again every 7 or 14 days (needs a scheduled time). */
  repeatEvery?: RepeatEvery | null;
  /** One of the client's favourites, offered the job first (dispatch goes on without her if she can't). */
  preferredCleanerId?: number | null;
  /** A promo code to apply; the server checks it again and the order's total is the discounted one. */
  promoCode?: string | null;
  /** The contact number for this order (Armenian). Required unless the account already has a phone. */
  phone?: string | null;
};

/** A client can keep this many favourite cleaners. */
export const FAVOURITES_MAX = 5;

/** A favourite cleaner as the client's list shows her: only what the order's cleaner card already shows. */
export type FavouriteCleaner = { id: number; name: string; rating: number };

/** POST /orders/promo: a code checked against the current price. */
export type PromoCheckBody = Pick<CreateOrderBody, 'apartmentSize' | 'areaM2' | 'deep' | 'windows' | 'scheduledAt'> & {
  promoCode: string;
};

/** What the code takes off: `total` is what the client will pay. */
export type PromoCheck = { code: string; discount: number; originalTotal: number; total: number };

/** POST /orders/:id/reschedule */
export type RescheduleBody = { scheduledAt: string };

/** What the app needs to know about the server's setup. */
export type AppConfig = { cardPayments: boolean };

export type CardBrand = 'visa' | 'mastercard' | 'arca' | 'other';

/** The client's saved card as the app sees it: never the full number. */
export type SavedCard = { brand: CardBrand; last4: string; expMonth: number; expYear: number };

export type ApiErrorBody = { error: string };

/** GET /slots: the day's start times (Yerevan) and whether a cleaner is free for the whole job. */
export type SlotsResponse = {
  date: string;
  /** Estimated length of the job the slots were checked for. */
  hours: number;
  slots: { time: string; available: boolean }[];
};

/** One line of the cleaner's ledger (GET /cleaner/balance). `price`, `fee` and `share` are set for entries about an order. */
export type LedgerEntry = {
  id: number;
  orderId: number | null;
  payoutId: number | null;
  kind: 'card_credit' | 'cash_fee' | 'payout' | 'payout_reversal' | 'cash_handover' | 'adjustment';
  /** Signed dram: plus adds to her balance. */
  amount: number;
  note: string;
  at: string;
  price: number | null;
  fee: number | null;
  share: number | null;
};

/** GET /cleaner/balance, and what the payout calls answer with. */
export type CleanerBalance = {
  balance: number;
  /** Net effect of her done orders the client has not confirmed yet. */
  pending: number;
  minPayout: number;
  canWithdraw: boolean;
  /** Masked, e.g. AM**************1234; null until she adds one. */
  payoutAccount: string | null;
  entries: LedgerEntry[];
};
