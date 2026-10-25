// Native map (iOS/Android): the map page runs in a WebView. See lib/mapHtml.ts.
import { type ComponentType, type Ref, useEffect, useMemo, useRef } from 'react';
import { StyleSheet } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';

import type { Location } from '@shared/districts';
import { type MapMessage, mapHtml } from '@/lib/mapHtml';

// react-native-webview 14's class typings resolve to `never` props under React Native 0.88's strict types;
// at runtime it's the same component.
const WebView = RNWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<RNWebView> }>;

export type MapPickerProps = {
  /** Where the map opens. Later changes are ignored; use `recenter` to move it. */
  initial: Location;
  /** Moves the map here whenever a new object is passed. */
  recenter?: Location | null;
  lang: string;
  onMessage: (m: MapMessage) => void;
};

export function MapPicker({ initial, recenter, lang, onMessage }: MapPickerProps) {
  const ref = useRef<RNWebView>(null);
  // Built once: rebuilding would reload the map.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const html = useMemo(() => mapHtml(initial, lang), []);

  useEffect(() => {
    if (recenter) ref.current?.injectJavaScript(`window.setCenter(${recenter.lat}, ${recenter.lng}); true;`);
  }, [recenter]);

  return (
    <WebView
      ref={ref}
      style={styles.map}
      originWhitelist={['*']}
      // A real origin, so a Yandex key restricted to the app's domain accepts the requests.
      source={{ html, baseUrl: 'https://havaqarar.am' }}
      onMessage={(e: WebViewMessageEvent) => {
        try {
          onMessage(JSON.parse(e.nativeEvent.data));
        } catch {}
      }}
      setSupportMultipleWindows={false}
    />
  );
}

const styles = StyleSheet.create({ map: { flex: 1 } });
