// Web "on the way" map: the same page as on phones, in an iframe. See lib/trackMapHtml.ts.
import { useEffect, useMemo, useRef } from 'react';

import { trackMapHtml } from '@/lib/trackMapHtml';
import type { TrackMapProps } from './TrackMap';

export function TrackMap({ home, cleaner, lang }: TrackMapProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const html = useMemo(() => trackMapHtml(home, cleaner, lang), []);

  // The coordinates, not the object: a poll that brings the same position must not reframe the map.
  const lat = cleaner?.lat;
  const lng = cleaner?.lng;
  useEffect(() => {
    if (lat === undefined || lng === undefined) return;
    ref.current?.contentWindow?.postMessage(JSON.stringify({ type: 'cleaner', lat, lng }), '*');
  }, [lat, lng]);

  return <iframe ref={ref} srcDoc={html} title="map" style={{ border: 0, flex: 1, width: '100%', height: '100%' }} />;
}
