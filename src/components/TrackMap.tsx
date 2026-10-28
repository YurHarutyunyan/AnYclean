// Native "on the way" map (iOS/Android) in a WebView. See lib/trackMapHtml.ts.
import { type ComponentType, type Ref, useEffect, useMemo, useRef } from 'react';
import { StyleSheet } from 'react-native';
import { WebView as RNWebView, type WebViewProps } from 'react-native-webview';

import type { Location } from '@shared/districts';
import { trackMapHtml } from '@/lib/trackMapHtml';

// Same typing workaround as MapPicker.
const WebView = RNWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<RNWebView> }>;

export type TrackMapProps = { home: Location | null; cleaner: Location | null; lang: string };

export function TrackMap({ home, cleaner, lang }: TrackMapProps) {
  const ref = useRef<RNWebView>(null);
  // Built once with the first position; later ones move the dot without reloading the map.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const html = useMemo(() => trackMapHtml(home, cleaner, lang), []);

  // The coordinates, not the object: a poll that brings the same position must not reframe the map.
  const lat = cleaner?.lat;
  const lng = cleaner?.lng;
  useEffect(() => {
    if (lat === undefined || lng === undefined) return;
    ref.current?.injectJavaScript(
      `window.postMessage(${JSON.stringify(JSON.stringify({ type: 'cleaner', lat, lng }))}, '*'); true;`,
    );
  }, [lat, lng]);

  return (
    <WebView
      ref={ref}
      style={styles.map}
      originWhitelist={['*']}
      source={{ html, baseUrl: 'https://havaqarar.am' }}
      scrollEnabled={false}
      setSupportMultipleWindows={false}
    />
  );
}

const styles = StyleSheet.create({ map: { flex: 1 } });
