import { useEffect, useState, type CSSProperties } from 'react';
import { composeSymbol } from '@/milstd/SymbolPackage';

/**
 * One MIL-STD-2525 symbol thumbnail.
 *
 * Shared by the symbology cascade and the scenario asset library so both draw a code exactly the
 * way the globe will. That matters more than it sounds: the panel and the map once disagreed about
 * what a code meant, because they used two different renderers.
 *
 * Composing real artwork needs a canvas and image loads, so it is asynchronous. **Nothing is
 * drawn until the real image is ready.** Standing in with the built-in vector renderer was worse
 * than showing nothing — the panel displayed a different symbol from the map for a moment, and
 * wherever the compose failed it stayed different.
 *
 * A tactical symbol is drawn in black ink for a light map, so on a dark panel the echelon bars,
 * the headquarters staff and the frame outline all disappear into the background. Every thumbnail
 * therefore sits on its own light backdrop.
 */
export function SymbolThumb({ code, size = 34, title }: {
  code: string;
  size?: number;
  title?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void composeSymbol(code).then(composed => { if (!cancelled) setSrc(composed); });
    return () => { cancelled = true; };
  }, [code]);

  const backdrop: CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: size + 6, height: size + 6, background: '#e9edf2', borderRadius: 3,
  };

  if (!src) return <span style={backdrop} title={title}/>;
  return (
    <span style={backdrop} title={title}>
      <img src={src} alt={title ?? code} width={size} height={size}/>
    </span>
  );
}
