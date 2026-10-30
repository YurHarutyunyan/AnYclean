
import { CleanerVerification } from '@/components/CleanerVerification';
import { api } from '@/lib/api';
import { render } from '@/test/render';
import type { CleanerSelf } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  CameraType: { front: 'front', back: 'back' },
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ selectionFeedback: jest.fn(), successFeedback: jest.fn() }));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { uploadCleanerDocument: jest.fn(), setKit: jest.fn(), submitApplication: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;

const cleaner = (over: Partial<CleanerSelf> = {}): CleanerSelf => ({
  status: 'pending',
  submitted: true,
  active: true,
  onDuty: false,
  districts: [],
  periods: [],
  home: null,
  about: '',
  documents: [],
  kitItems: [],
  ...over,
});

const draft = (over: Partial<CleanerSelf> = {}) =>
  cleaner({
    submitted: false,
    districts: ['kentron'],
    home: { location: { lat: 40.18, lng: 44.51 }, address: 'x' },
    ...over,
  });

beforeEach(() => jest.clearAllMocks());

describe('application progress card', () => {
  it('starts at the first step the draft lacks and offers it as the one action', async () => {
    const screen = await render(<CleanerVerification cleaner={draft()} onChange={jest.fn()} />);
    expect(screen.text()).toContain('verify.steps.progressTitle');
    expect(screen.has('verify.steps.nextSelfie')).toBe(true);
    expect(screen.has('1. verify.steps.stepDetails, verify.steps.stepDoneA11y')).toBe(true);
    expect(screen.has('3. verify.steps.stepSelfie')).toBe(true);
  });

  it('moves on to the ID, then to submitting, as photos arrive', async () => {
    const withSelfie = await render(
      <CleanerVerification cleaner={draft({ documents: ['selfie'] })} onChange={jest.fn()} />,
    );
    expect(withSelfie.has('verify.steps.nextId')).toBe(true);
    const ready = await render(
      <CleanerVerification cleaner={draft({ documents: ['selfie', 'id_front'] })} onChange={jest.fn()} />,
    );
    expect(ready.has('verify.steps.nextSubmit')).toBe(true);
  });

  it('jumps to a step when its row is tapped', async () => {
    const onJump = jest.fn();
    const screen = await render(
      <CleanerVerification cleaner={draft({ home: null })} onChange={jest.fn()} onJump={onJump} />,
    );
    await screen.press('2. verify.steps.stepHome');
    expect(onJump).toHaveBeenCalledWith('home');
    await screen.press('4. verify.steps.stepId');
    expect(onJump).toHaveBeenCalledWith('documents');
    await screen.press('verify.steps.nextHome');
    expect(onJump).toHaveBeenCalledTimes(3);
  });

  it('submits from the card, keeping the selfie and ID rules', async () => {
    const next = cleaner({ documents: ['selfie', 'id_front'] });
    mocked.submitApplication.mockResolvedValue({ cleaner: next });
    const onChange = jest.fn();
    const screen = await render(
      <CleanerVerification cleaner={draft({ documents: ['selfie', 'id_front'] })} onChange={onChange} />,
    );
    await screen.press('verify.steps.nextSubmit');
    expect(mocked.submitApplication).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith(next);
  });

  it('is gone once submitted with the kit photo, and shows only the kit step before that', async () => {
    const waiting = await render(
      <CleanerVerification
        cleaner={draft({ submitted: true, documents: ['selfie', 'id_front'] })}
        onChange={jest.fn()}
      />,
    );
    expect(waiting.has('verify.steps.nextKit')).toBe(true);
    const kitted = await render(
      <CleanerVerification
        cleaner={draft({ submitted: true, documents: ['selfie', 'id_front', 'kit'] })}
        onChange={jest.fn()}
      />,
    );
    expect(kitted.text()).not.toContain('verify.steps.progressDone');
    expect(kitted.has('verify.steps.nextKit')).toBe(false);
  });
});
