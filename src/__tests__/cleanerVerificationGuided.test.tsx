// The selfie in a build that has the face detector: the guided screen opens instead of the system camera.
import * as ImagePicker from 'expo-image-picker';

import { CleanerVerification } from '@/components/CleanerVerification';
import { api } from '@/lib/api';
import { flush, render } from '@/test/render';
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
jest.mock('@/lib/faceKit', () => ({ loadFaceKit: () => ({ fake: true }) }));
// The guided screen itself is tested on its own; here it only hands back what a finished check gives.
let guided: { onResult: (r: unknown) => void; onPlain: (note: string) => void; onClose: () => void } | null;
jest.mock('@/components/FaceCapture', () => ({
  FaceCapture: (props: NonNullable<typeof guided>) => {
    guided = props;
    return null;
  },
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { uploadCleanerDocument: jest.fn(), setKit: jest.fn(), submitApplication: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const picker = ImagePicker as unknown as Record<string, jest.Mock>;
const cleaner: CleanerSelf = {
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
};
const SELFIE = 'verify.take: verify.takeSelfie';
const ID = 'verify.take: verify.idFront';

beforeEach(() => {
  jest.clearAllMocks();
  guided = null;
  picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: true });
  picker.launchCameraAsync.mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///plain.jpg', mimeType: 'image/jpeg', fileName: 'plain.jpg' }],
  });
  mocked.uploadCleanerDocument.mockResolvedValue({ cleaner });
});

describe('guided selfie', () => {
  it('opens the guided screen, not the system camera, and uploads its photo with the steps', async () => {
    const screen = await render(<CleanerVerification cleaner={cleaner} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    expect(guided).not.toBeNull();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    expect(screen.text()).not.toContain('face.unavailable');

    const how = { guided: '1', steps: 'face,clear,left,right,up,down,photo' };
    await (async () => guided!.onResult({ uri: 'file:///guided.jpg', how }))();
    await flush();
    expect(mocked.uploadCleanerDocument).toHaveBeenCalledWith(
      'selfie',
      { uri: 'file:///guided.jpg', mimeType: 'image/jpeg', fileName: 'selfie.jpg' },
      how,
    );
  });

  it('takes the plain photo flagged with the reason when she can not do the poses', async () => {
    const screen = await render(<CleanerVerification cleaner={cleaner} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    guided!.onPlain('cannot');
    await flush();
    expect(picker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ cameraType: 'front' }));
    expect(mocked.uploadCleanerDocument).toHaveBeenCalledWith(
      'selfie',
      { uri: 'file:///plain.jpg', mimeType: 'image/jpeg', fileName: 'plain.jpg' },
      { note: 'cannot' },
    );
  });

  it('uploads nothing when the guided screen is closed', async () => {
    const screen = await render(<CleanerVerification cleaner={cleaner} onChange={jest.fn()} />);
    await screen.press(SELFIE);
    guided!.onClose();
    await flush();
    expect(mocked.uploadCleanerDocument).not.toHaveBeenCalled();
    expect(screen.isDisabled(SELFIE)).toBe(false);
  });

  it('leaves the ID photos on the system camera, with no guide fields', async () => {
    const screen = await render(<CleanerVerification cleaner={cleaner} onChange={jest.fn()} />);
    await screen.press(ID);
    expect(guided).toBeNull();
    expect(mocked.uploadCleanerDocument).toHaveBeenCalledWith('id_front', expect.any(Object), {});
  });
});
