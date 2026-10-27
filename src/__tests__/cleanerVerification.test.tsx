import * as ImagePicker from 'expo-image-picker';

import { CleanerVerification } from '@/components/CleanerVerification';
import { ApiError, api } from '@/lib/api';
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
  api: { uploadCleanerDocument: jest.fn(), setKit: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const picker = ImagePicker as unknown as Record<string, jest.Mock>;

const cleaner = (over: Partial<CleanerSelf> = {}): CleanerSelf => ({
  status: 'pending',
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

const SELFIE = 'verify.take: verify.takeSelfie';

beforeEach(() => {
  jest.clearAllMocks();
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  picker.launchCameraAsync.mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///selfie.jpg', mimeType: 'image/jpeg', fileName: 'selfie.jpg' }],
  });
});

describe('cleaner verification', () => {
  it('gives each photo button its own accessibility label', async () => {
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={jest.fn()} />);
    expect(screen.has(SELFIE)).toBe(true);
    expect(screen.has('verify.take: verify.idFront')).toBe(true);
    expect(screen.has('verify.take: verify.kitPhoto')).toBe(true);
  });

  it('takes a selfie with the front camera and uploads it', async () => {
    const onChange = jest.fn();
    const next = cleaner({ documents: ['selfie'] });
    mocked.uploadCleanerDocument.mockResolvedValue({ cleaner: next });
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={onChange} />);
    await screen.press(SELFIE);
    expect(picker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ cameraType: 'front' }));
    expect(mocked.uploadCleanerDocument).toHaveBeenCalledWith('selfie', {
      uri: 'file:///selfie.jpg',
      mimeType: 'image/jpeg',
      fileName: 'selfie.jpg',
    });
    expect(onChange).toHaveBeenCalledWith(next);
  });

  it('explains a denied camera permission and does not open the camera', async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    expect(screen.text()).toContain('verify.cameraDenied');
  });

  it('does nothing when the camera is closed without a photo', async () => {
    picker.launchCameraAsync.mockResolvedValue({ canceled: true, assets: null });
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    expect(mocked.uploadCleanerDocument).not.toHaveBeenCalled();
    expect(screen.isDisabled(SELFIE)).toBe(false);
  });

  it('shows an error instead of crashing when the camera fails to open', async () => {
    picker.launchCameraAsync.mockRejectedValue(new Error('camera unavailable'));
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    expect(screen.text()).toContain('errors.server_error');
    expect(screen.isDisabled(SELFIE)).toBe(false);
  });

  it('shows the upload error and lets her take the photo again', async () => {
    mocked.uploadCleanerDocument.mockRejectedValueOnce(new ApiError('network', 0));
    const onChange = jest.fn();
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={onChange} />);
    await screen.press(SELFIE);
    expect(screen.text()).toContain('errors.network');
    expect(onChange).not.toHaveBeenCalled();
    mocked.uploadCleanerDocument.mockResolvedValue({ cleaner: cleaner({ documents: ['selfie'] }) });
    await screen.press(SELFIE);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('ticks a kit item at once and puts it back when the server refuses', async () => {
    mocked.setKit.mockRejectedValue(new ApiError('network', 0));
    const onChange = jest.fn();
    const screen = await render(<CleanerVerification cleaner={cleaner()} onChange={onChange} />);
    await screen.pressText('kit.broom');
    expect(mocked.setKit).toHaveBeenCalledWith(['broom']);
    expect(onChange).toHaveBeenNthCalledWith(1, expect.objectContaining({ kitItems: ['broom'] }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ kitItems: [] }));
    expect(screen.text()).toContain('errors.network');
  });

  it('shows the progress and the completion note', async () => {
    const done = cleaner({ documents: ['selfie', 'id_front', 'kit'] });
    const screen = await render(<CleanerVerification cleaner={done} onChange={jest.fn()} />);
    expect(screen.text()).toContain('verify.complete');
  });
});
