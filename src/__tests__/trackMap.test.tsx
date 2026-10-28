import { act } from 'react';

import { TrackMap } from '@/components/TrackMap';
import { render } from '@/test/render';

const mockInject = jest.fn();
jest.mock('react-native-webview', () => {
  const { forwardRef, useImperativeHandle } = jest.requireActual('react');
  return {
    WebView: forwardRef((_props: unknown, ref: unknown) => {
      useImperativeHandle(ref, () => ({ injectJavaScript: mockInject }));
      return null;
    }),
  };
});

const home = { lat: 40.18, lng: 44.51 };

describe('on-the-way map', () => {
  beforeEach(() => mockInject.mockClear());

  it('moves the dot only when the position changes, not on every poll', async () => {
    const screen = await render(<TrackMap home={home} cleaner={{ lat: 40.2, lng: 44.5 }} lang="en" />);
    expect(mockInject).toHaveBeenCalledTimes(1);
    // A poll brings a new object with the same coordinates.
    await act(async () => screen.root.render(<TrackMap home={home} cleaner={{ lat: 40.2, lng: 44.5 }} lang="en" />));
    expect(mockInject).toHaveBeenCalledTimes(1);
    await act(async () => screen.root.render(<TrackMap home={home} cleaner={{ lat: 40.21, lng: 44.5 }} lang="en" />));
    expect(mockInject).toHaveBeenCalledTimes(2);
  });
});
