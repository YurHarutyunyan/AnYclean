import * as ImagePicker from 'expo-image-picker';

import { CleanerJobs } from '@/components/CleanerJobs';
import { ApiError, api } from '@/lib/api';
import { syncTracking } from '@/lib/tracking';
import { flush, render } from '@/test/render';
import type { CleanerJob, JobOffer } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) => {
    // The screen is always in focus in a test: run the effect once per callback, like the real hook.
    return jest.requireActual('react').useEffect(effect, [effect]);
  },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/tracking', () => ({ syncTracking: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: {
    cleanerOffers: jest.fn(),
    cleanerJobs: jest.fn(),
    answerOffer: jest.fn(),
    answerJob: jest.fn(),
    advanceJob: jest.fn(),
    uploadWorkPhoto: jest.fn(),
  },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const sync = syncTracking as jest.Mock;
const picker = ImagePicker as unknown as Record<string, jest.Mock>;
const AFTER = { before: [], after: ['/photos/work/1?exp=1&sig=a'] };

const job = (over: Partial<CleanerJob> = {}): CleanerJob => ({
  id: 11,
  status: 'assigned',
  scheduledAt: '2030-01-05T08:00:00.000Z',
  hours: 3,
  address: 'Abovyan 1',
  district: null,
  location: null,
  apartmentSize: '2',
  deep: false,
  windows: false,
  confirmation: 'confirmed',
  cashToCollect: 0,
  startedAt: null,
  finishedAt: null,
  clientConfirmation: null,
  photos: { before: [], after: [] },
  ...over,
});

const offer = (expiresInMs = 120_000): JobOffer => ({
  offerId: 5,
  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
  distanceKm: 2.34,
  job: job({ id: 12, confirmation: null }),
});

const load = (jobs: CleanerJob[], offers: JobOffer[] = []) => {
  mocked.cleanerJobs.mockResolvedValue({ jobs });
  mocked.cleanerOffers.mockResolvedValue({ offers });
};

beforeEach(() => {
  jest.clearAllMocks();
  sync.mockResolvedValue('off');
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  picker.launchCameraAsync.mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///after.jpg', mimeType: 'image/jpeg', fileName: 'after.jpg' }],
  });
});

describe('cleaner jobs', () => {
  it('says there are no jobs yet', async () => {
    load([]);
    const screen = await render(<CleanerJobs />);
    expect(screen.text()).toContain('jobs.empty');
    expect(screen.text()).not.toContain('offers.title');
  });

  it('shows the error when loading fails, and loads again on Refresh', async () => {
    mocked.cleanerOffers.mockRejectedValueOnce(new ApiError('network', 0));
    mocked.cleanerJobs.mockResolvedValue({ jobs: [job()] });
    const screen = await render(<CleanerJobs />);
    expect(screen.text()).toContain('errors.network');
    mocked.cleanerOffers.mockResolvedValue({ offers: [] });
    await screen.pressText('jobs.refresh');
    expect(screen.text()).not.toContain('errors.network');
    expect(screen.text()).toContain('Abovyan 1');
  });

  it('keeps the jobs on screen when a later refresh fails', async () => {
    load([job()]);
    const screen = await render(<CleanerJobs />);
    mocked.cleanerJobs.mockRejectedValue(new ApiError('network', 0));
    await screen.pressText('jobs.refresh');
    expect(screen.text()).toContain('errors.network');
    expect(screen.text()).toContain('Abovyan 1');
  });

  it('accepts an offer and moves on to the lists the server returns', async () => {
    load([], [offer()]);
    mocked.answerOffer.mockResolvedValue({ offers: [], jobs: [job({ id: 12 })] });
    const screen = await render(<CleanerJobs />);
    expect(screen.text()).toContain('offers.answerWithin');
    await screen.press('offers.accept');
    expect(mocked.answerOffer).toHaveBeenCalledWith(5, 'accept');
    expect(screen.text()).not.toContain('offers.title');
    expect(screen.text()).toContain('Abovyan 1');
  });

  it('declines an offer', async () => {
    load([], [offer()]);
    mocked.answerOffer.mockResolvedValue({ offers: [], jobs: [] });
    const screen = await render(<CleanerJobs />);
    await screen.press('offers.decline');
    expect(mocked.answerOffer).toHaveBeenCalledWith(5, 'decline');
  });

  it('does not allow answering an offer whose time is up', async () => {
    load([], [offer(-1000)]);
    const screen = await render(<CleanerJobs />);
    expect(screen.text()).toContain('offers.timeUp');
    expect(screen.isDisabled('offers.accept')).toBe(true);
    expect(screen.isDisabled('offers.decline')).toBe(true);
  });

  it('holds both offer buttons while one answer is being sent', async () => {
    load([], [offer()]);
    let finish!: (v: object) => void;
    mocked.answerOffer.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const screen = await render(<CleanerJobs />);
    await screen.press('offers.accept');
    expect(screen.isDisabled('offers.decline')).toBe(true);
    expect(mocked.answerOffer).toHaveBeenCalledTimes(1);
    finish({ offers: [], jobs: [] });
    await flush();
  });

  it('confirms an assigned job that waits for an answer', async () => {
    load([job({ confirmation: 'pending' })]);
    mocked.answerJob.mockResolvedValue({ job: job({ confirmation: 'confirmed' }) });
    const screen = await render(<CleanerJobs />);
    await screen.press('jobs.confirm');
    expect(mocked.answerJob).toHaveBeenCalledWith(11, 'confirmed');
    expect(screen.has('jobs.confirm')).toBe(false);
    expect(screen.has('jobs.step.on_the_way')).toBe(true);
  });

  it('can say she cannot come', async () => {
    load([job({ confirmation: 'pending' })]);
    mocked.answerJob.mockResolvedValue({ job: job({ confirmation: 'declined' }) });
    const screen = await render(<CleanerJobs />);
    await screen.press('jobs.cantCome');
    expect(mocked.answerJob).toHaveBeenCalledWith(11, 'declined');
    expect(screen.text()).toContain('jobs.declinedNote');
  });

  it('goes on the way and starts sharing the position', async () => {
    load([job()]);
    mocked.advanceJob.mockResolvedValue({ job: job({ status: 'on_the_way' }) });
    sync.mockResolvedValue('foreground');
    const screen = await render(<CleanerJobs />);
    await screen.press('jobs.step.on_the_way');
    expect(mocked.advanceJob).toHaveBeenCalledWith(11, 'on_the_way');
    expect(sync).toHaveBeenLastCalledWith(true);
    expect(screen.text()).toContain('tracking.foreground');
  });

  it('warns that the client sees no position without the location permission', async () => {
    load([job({ status: 'on_the_way' })]);
    const screen = await render(<CleanerJobs />);
    expect(screen.text()).toContain('tracking.off');
  });

  it('asks twice before finishing a job', async () => {
    load([job({ status: 'in_progress', startedAt: new Date().toISOString(), photos: AFTER })]);
    mocked.advanceJob.mockResolvedValue({ job: job({ status: 'done' }) });
    const screen = await render(<CleanerJobs />);
    await screen.press('jobs.step.done');
    expect(mocked.advanceJob).not.toHaveBeenCalled();
    // "Not yet" goes back.
    await screen.press('jobs.notYet');
    expect(screen.has('jobs.step.done')).toBe(true);
    await screen.press('jobs.step.done');
    await screen.press('jobs.finishNow');
    expect(mocked.advanceJob).toHaveBeenCalledWith(11, 'done');
    expect(screen.text()).toContain('jobs.recentlyDone');
  });

  it('shows the server error on the job card when a step fails', async () => {
    load([job()]);
    mocked.advanceJob.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<CleanerJobs />);
    await screen.press('jobs.step.on_the_way');
    expect(screen.text()).toContain('errors.network');
    expect(screen.has('jobs.step.on_the_way')).toBe(true);
  });

  describe('work photos', () => {
    const working = (over: Partial<CleanerJob> = {}) =>
      job({ status: 'in_progress', startedAt: new Date().toISOString(), ...over });

    it('offers optional before photos on the way, and no after photos yet', async () => {
      load([job({ status: 'on_the_way' })]);
      const screen = await render(<CleanerJobs />);
      expect(screen.text()).toContain('jobs.photos.beforeTitle');
      expect(screen.text()).not.toContain('jobs.photos.afterTitle');
      expect(screen.has('jobs.step.in_progress')).toBe(true);
    });

    it('takes an after photo with the camera, uploads it and then allows finishing', async () => {
      load([working()]);
      mocked.uploadWorkPhoto.mockResolvedValue({ path: '/photos/work/9?exp=1&sig=b' });
      const screen = await render(<CleanerJobs />);
      // Finishing waits for an after photo.
      expect(screen.isDisabled('jobs.step.done')).toBe(true);
      expect(screen.text()).toContain('jobs.photos.needAfter');
      await screen.pressText('jobs.photos.take');
      expect(picker.launchCameraAsync).toHaveBeenCalled();
      expect(mocked.uploadWorkPhoto).toHaveBeenCalledWith(11, 'before', expect.anything());
    });

    it('uploads to the after kind from the after section', async () => {
      load([working()]);
      mocked.uploadWorkPhoto.mockResolvedValue({ path: '/photos/work/9?exp=1&sig=b' });
      const screen = await render(<CleanerJobs />);
      await screen.pressText('jobs.photos.takeAfter');
      expect(mocked.uploadWorkPhoto).toHaveBeenCalledWith(11, 'after', expect.anything());
      expect(screen.isDisabled('jobs.step.done')).toBe(false);
    });

    it('keeps a photo that did not go through, with a retry', async () => {
      load([working({ photos: AFTER })]);
      mocked.uploadWorkPhoto.mockRejectedValueOnce(new ApiError('network', 0));
      const screen = await render(<CleanerJobs />);
      await screen.pressText('jobs.photos.takeMore');
      expect(screen.text()).toContain('errors.network');
      expect(screen.text()).toContain('jobs.photos.failed');
      mocked.uploadWorkPhoto.mockResolvedValue({ path: '/photos/work/10?exp=1&sig=c' });
      await screen.pressText('jobs.photos.retry');
      expect(mocked.uploadWorkPhoto).toHaveBeenCalledTimes(2);
      expect(screen.text()).not.toContain('jobs.photos.failed');
    });

    it('explains a denied camera permission', async () => {
      picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
      load([working({ photos: AFTER })]);
      const screen = await render(<CleanerJobs />);
      await screen.pressText('jobs.photos.takeMore');
      expect(screen.text()).toContain('jobs.photos.permissionDenied');
      expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    });

    it('shows the client\'s verdict on finished jobs', async () => {
      load([
        job({ id: 21, status: 'done', finishedAt: new Date().toISOString(), clientConfirmation: 'pending' }),
        job({ id: 22, status: 'done', finishedAt: new Date().toISOString(), clientConfirmation: 'confirmed' }),
        job({ id: 23, status: 'done', finishedAt: new Date().toISOString(), clientConfirmation: 'disputed' }),
      ]);
      const screen = await render(<CleanerJobs />);
      for (const key of ['pending', 'confirmed', 'disputed']) expect(screen.text()).toContain(`jobs.quality.${key}`);
    });
  });
});
