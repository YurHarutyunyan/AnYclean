import CleanerScreen from '@/app/cleaner';
import { rangesProblem } from '@/components/FreeTimeEditor';
import { ApiError, api } from '@/lib/api';
import { usePickedPlace } from '@/store/pickedPlace';
import { flush, render } from '@/test/render';
import { todayKey } from '@/lib/dates';
import { dayStartMs } from '@shared/booking';
import { YEREVAN_DISTRICTS } from '@shared/districts';
import type { CleanerSelf } from '@shared/types';

const mockTitles: string[] = [];
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  Stack: {
    Screen: ({ options }: { options: { title: string } }) => {
      mockTitles.push(options.title);
      return null;
    },
  },
  useFocusEffect: (effect: () => void) => {
    // The screen is always in focus in a test: run the effect once per callback, like the real hook.
    return jest.requireActual('react').useEffect(effect, [effect]);
  },
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({
  selectionFeedback: jest.fn(),
  successFeedback: jest.fn(),
}));
// The jobs and verification sections have their own tests.
jest.mock('@/components/CleanerJobs', () => ({ CleanerJobs: () => null }));
jest.mock('@/components/CleanerVerification', () => ({
  CleanerVerification: ({ cleaner }: { cleaner: { submitted: boolean } }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text>{cleaner.submitted ? 'verification:submitted' : 'verification:draft'}</Text>;
  },
}));
jest.mock('@/store/authStore', () => ({
  useAuth: (select: (s: object) => unknown) => select({ user: { phone: '+37491123456' } }),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: {
    cleaner: jest.fn(),
    applyAsCleaner: jest.fn(),
    setOnDuty: jest.fn(),
    setCleanerDistricts: jest.fn(),
    setCleanerHome: jest.fn(),
    addFreePeriods: jest.fn(),
    removeFreePeriod: jest.fn(),
  },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const cleaner = (over: Partial<CleanerSelf> = {}): CleanerSelf => ({
  status: 'approved',
  submitted: true,
  active: true,
  onDuty: false,
  districts: [],
  periods: [],
  home: { location: { lat: 40.18, lng: 44.51 }, address: 'Abovyan 1' },
  about: '',
  documents: [],
  kitItems: [],
  ...over,
});

const place = { location: { lat: 40.18, lng: 44.51 }, address: 'Abovyan 1', district: null, city: null };

beforeEach(() => {
  jest.clearAllMocks();
  usePickedPlace.setState({ place: null, home: null });
});

describe('cleaner screen: loading', () => {
  it('shows the error with a retry when the first load fails, then the screen', async () => {
    mocked.cleaner.mockRejectedValueOnce(new ApiError('network', 0)).mockResolvedValueOnce({ cleaner: cleaner() });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('errors.network');
    await screen.press('common.retry');
    expect(screen.text()).not.toContain('errors.network');
    expect(screen.has('cleaner.readyForDuty')).toBe(true);
  });
});

describe('cleaner screen: applying', () => {
  beforeEach(() => mocked.cleaner.mockResolvedValue({ cleaner: null }));

  it('needs the home pin before sending', async () => {
    const screen = await render(<CleanerScreen />);
    await screen.press('cleaner.apply');
    expect(mocked.applyAsCleaner).not.toHaveBeenCalled();
    expect(screen.text()).toContain('cleaner.homeRequired');
  });

  it('sends the application with the home, areas and trimmed text, then shows it as pending', async () => {
    mocked.applyAsCleaner.mockResolvedValue({ cleaner: cleaner({ status: 'pending', submitted: false }) });
    usePickedPlace.setState({ home: place });
    const screen = await render(<CleanerScreen />);
    await screen.pressText('cleaner.wholeYerevan');
    await screen.type('cleaner.about', '  Five years of experience ');
    await screen.press('cleaner.apply');
    expect(mocked.applyAsCleaner).toHaveBeenCalledWith({
      districts: [...YEREVAN_DISTRICTS],
      home: { location: place.location, address: 'Abovyan 1' },
      about: 'Five years of experience',
    });
    // Saved as a draft: the selfie and ID step comes next, it is not "sent" yet.
    expect(screen.text()).toContain('cleaner.draftTitle');
    expect(screen.text()).toContain('verification:draft');
    expect(screen.text()).not.toContain('cleaner.pendingTitle');
    expect(usePickedPlace.getState().home).toBeNull();
  });

  it('shows why the application failed and keeps the form', async () => {
    mocked.applyAsCleaner.mockRejectedValue(new ApiError('areas_required', 400));
    usePickedPlace.setState({ home: place });
    const screen = await render(<CleanerScreen />);
    await screen.press('cleaner.apply');
    expect(screen.text()).toContain('errors.areas_required');
    expect(screen.has('cleaner.apply')).toBe(true);
  });

  it('lets a rejected cleaner apply again, with a note', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ status: 'rejected' }) });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('cleaner.rejected');
    expect(screen.has('cleaner.apply')).toBe(true);
  });
});

describe('cleaner screen: working', () => {
  beforeEach(() => mocked.cleaner.mockResolvedValue({ cleaner: cleaner() }));

  it('resumes a half-finished draft at the photos step', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ status: 'pending', submitted: false, documents: ['selfie'] }) });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('cleaner.draftTitle');
    expect(screen.text()).toContain('verification:draft');
    expect(screen.has('cleaner.readyForDuty')).toBe(false);
  });

  it('shows pending applications without the duty switch', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ status: 'pending' }) });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('cleaner.pendingTitle');
    expect(screen.has('cleaner.readyForDuty')).toBe(false);
  });

  it('titles the screen "My work" once she is approved, and keeps the apply title for applicants', async () => {
    mockTitles.length = 0;
    await render(<CleanerScreen />);
    expect(mockTitles.at(-1)).toBe('cleaner.workTitle');
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ status: 'pending' }) });
    mockTitles.length = 0;
    await render(<CleanerScreen />);
    expect(mockTitles.at(-1)).toBe('cleaner.title');
  });

  it('goes on duty', async () => {
    mocked.setOnDuty.mockResolvedValue({ cleaner: cleaner({ onDuty: true }) });
    const screen = await render(<CleanerScreen />);
    await screen.toggle('cleaner.readyForDuty', true);
    expect(mocked.setOnDuty).toHaveBeenCalledWith(true);
    expect(screen.text()).toContain('cleaner.onDutyHint');
  });

  it('keeps the old duty state and shows the error when switching fails', async () => {
    mocked.setOnDuty.mockRejectedValue(new ApiError('network', 0));
    const screen = await render(<CleanerScreen />);
    await screen.toggle('cleaner.readyForDuty', true);
    expect(screen.text()).toContain('errors.network');
    expect(screen.text()).toContain('cleaner.offDutyHint');
  });

  it('saves changed areas only when something changed', async () => {
    mocked.setCleanerDistricts.mockResolvedValue({ cleaner: cleaner({ districts: [...YEREVAN_DISTRICTS] }) });
    const screen = await render(<CleanerScreen />);
    expect(screen.isDisabled('cleaner.saveAreas')).toBe(true);
    await screen.pressText('cleaner.wholeYerevan');
    await screen.press('cleaner.saveAreas');
    expect(mocked.setCleanerDistricts).toHaveBeenCalledWith([...YEREVAN_DISTRICTS]);
    expect(screen.text()).toContain('cleaner.saved');
    expect(screen.isDisabled('cleaner.saveAreas')).toBe(true);
  });

  it('shows the server error when the areas cannot be saved', async () => {
    mocked.setCleanerDistricts.mockRejectedValue(new ApiError('areas_required', 400));
    const screen = await render(<CleanerScreen />);
    await screen.pressText('cleaner.wholeYerevan');
    await screen.press('cleaner.saveAreas');
    expect(screen.text()).toContain('errors.areas_required');
  });

  it('saves a home pin picked on the map right away', async () => {
    mocked.setCleanerHome.mockResolvedValue({ cleaner: cleaner({ home: { location: place.location, address: 'New 5' } }) });
    usePickedPlace.setState({ home: { ...place, address: 'New 5' } });
    const screen = await render(<CleanerScreen />);
    await flush();
    expect(mocked.setCleanerHome).toHaveBeenCalledWith({ location: place.location, address: 'New 5' });
    expect(screen.text()).toContain('New 5');
  });

  it('asks for the home pin of an approved cleaner who has none', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ home: null }) });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('cleaner.homeNeeded');
  });
});

describe('cleaner screen: free time', () => {
  const periods = [{ id: 7, date: '2030-01-05', from: 9, to: 18 }];

  // 07:00 in Yerevan, so today's default hours are not "already over" whenever the tests run.
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(dayStartMs(todayKey()) + 7 * 3_600_000);
  });
  afterEach(() => jest.restoreAllMocks());

  it('says when nothing is added yet', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    const screen = await render(<CleanerScreen />);
    expect(screen.text()).toContain('cleaner.noFreeTime');
    expect(screen.isDisabled('cleaner.addFreeTime')).toBe(true);
  });

  it('adds the picked days with the chosen hours', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    // The first day chip is today.
    await screen.pressText('time.today');
    await screen.press('cleaner.addDays');
    expect(mocked.addFreePeriods).toHaveBeenCalledTimes(1);
    const body = mocked.addFreePeriods.mock.calls[0][0];
    expect(body.days).toHaveLength(1);
    expect(body.days[0].ranges).toEqual([{ from: 9, to: 18 }]);
    expect(body.days[0].replace).toBeUndefined();
    expect(screen.text()).toContain('09:00');
  });

  it('gives several days the same hours by default', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    await screen.pressText('time.today');
    await screen.pressText('time.tomorrow');
    await screen.pressText('cleaner.preset.evening');
    await screen.press('cleaner.addDays');
    const { days } = mocked.addFreePeriods.mock.calls[0][0];
    expect(days.map((d: { ranges: unknown }) => d.ranges)).toEqual([[{ from: 17, to: 21 }], [{ from: 17, to: 21 }]]);
  });

  it('lets each day have its own hours', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    await screen.pressText('time.today');
    await screen.pressText('time.tomorrow');
    await screen.pressText('cleaner.eachDayOwn');
    // The first preset chip on screen belongs to the first day.
    await screen.pressText('cleaner.preset.morning');
    await screen.press('cleaner.addDays');
    const { days } = mocked.addFreePeriods.mock.calls[0][0];
    expect(days.map((d: { ranges: unknown }) => d.ranges)).toEqual([[{ from: 8, to: 12 }], [{ from: 9, to: 18 }]]);
  });

  it('copies one day\'s hours to the other days', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    await screen.pressText('time.today');
    await screen.pressText('time.tomorrow');
    await screen.pressText('cleaner.eachDayOwn');
    await screen.pressText('cleaner.preset.afternoon');
    await screen.pressText('cleaner.copyToOthers');
    await screen.press('cleaner.addDays');
    const { days } = mocked.addFreePeriods.mock.calls[0][0];
    expect(days.map((d: { ranges: unknown }) => d.ranges)).toEqual([[{ from: 12, to: 17 }], [{ from: 12, to: 17 }]]);
  });

  it('adds a second range on a day', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    await screen.pressText('time.tomorrow');
    await screen.press('cleaner.addRange');
    await screen.press('cleaner.addDays');
    expect(mocked.addFreePeriods.mock.calls[0][0].days[0].ranges).toEqual([
      { from: 9, to: 18 },
      { from: 19, to: 22 },
    ]);
  });

  it('edits a day by replacing it', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ periods }) });
    mocked.addFreePeriods.mockResolvedValue({ cleaner: cleaner({ periods }) });
    const screen = await render(<CleanerScreen />);
    await screen.press('cleaner.editDay');
    expect(screen.text()).toContain('cleaner.editingDay');
    await screen.pressText('cleaner.preset.morning');
    await screen.press('cleaner.saveDay');
    expect(mocked.addFreePeriods).toHaveBeenCalledWith({
      days: [{ date: '2030-01-05', ranges: [{ from: 8, to: 12 }], replace: true }],
    });
    expect(screen.text()).not.toContain('cleaner.editingDay');
  });

  it('finds overlaps and hours already over', () => {
    const r = (from: number, to: number) => ({ from, to });
    expect(rangesProblem('2030-01-05', [r(9, 13), r(12, 16)], '2030-01-04', 10)).toBe('overlap');
    expect(rangesProblem('2030-01-05', [r(9, 12), r(12, 16)], '2030-01-04', 10)).toBeNull();
    expect(rangesProblem('2030-01-04', [r(9, 12)], '2030-01-04', 12)).toBe('over');
    expect(rangesProblem('2030-01-04', [r(9, 12), r(14, 16)], '2030-01-04', 11)).toBeNull();
    expect(rangesProblem('2030-01-05', [r(9, 12)], '2030-01-04', 23)).toBeNull();
  });

  it('shows why a period could not be added', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner() });
    mocked.addFreePeriods.mockRejectedValue(new ApiError('period_over', 400));
    const screen = await render(<CleanerScreen />);
    await screen.pressText('time.today');
    await screen.press('cleaner.addDays');
    expect(screen.text()).toContain('errors.period_over');
  });

  it('removes a period', async () => {
    mocked.cleaner.mockResolvedValue({ cleaner: cleaner({ periods }) });
    mocked.removeFreePeriod.mockResolvedValue({ cleaner: cleaner() });
    const screen = await render(<CleanerScreen />);
    await screen.press('cleaner.removePeriod');
    expect(mocked.removeFreePeriod).toHaveBeenCalledWith(7);
    expect(screen.text()).toContain('cleaner.noFreeTime');
  });
});
