// Web map: the same page as on phones, in an iframe. See lib/mapHtml.ts.
import { useEffect, useMemo, useRef } from 'react';

import { mapHtml } from '@/lib/mapHtml';
import type { MapPickerProps } from './MapPicker';

export function MapPicker({ initial, recenter, lang, onMessage }: MapPickerProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const html = useMemo(() => mapHtml(initial, lang), []);
  const handler = useRef(onMessage);
  useEffect(() => {
    handler.current = onMessage;
  });

  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      try {
        handler.current(JSON.parse(e.data));
      } catch {}
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  useEffect(() => {
    if (recenter) ref.current?.contentWindow?.postMessage(JSON.stringify({ type: 'center', ...recenter }), '*');
  }, [recenter]);

  return <iframe ref={ref} srcDoc={html} title="map" style={{ border: 0, flex: 1, width: '100%', height: '100%' }} />;
}
