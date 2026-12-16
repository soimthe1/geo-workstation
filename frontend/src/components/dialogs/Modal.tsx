import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** The close control every dialog shares: a real button with a hit area, and the same place, look
 *  and tooltip everywhere. A bare 16px glyph was being missed - people reported "no close button". */
export function DialogClose({ onClose, pushEnd = true }: { onClose: () => void; pushEnd?: boolean }) {
  return (
    <button type="button" className={`dialog-close${pushEnd ? ' ms-auto' : ''}`} title="Close (Esc)" aria-label="Close" onClick={onClose}>
      <X size={18}/>
    </button>
  );
}

/** Escape closes the topmost dialog. Ignored while a text field has focus, where Escape belongs to the field. */
export function useEscapeToClose(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === 'Escape' && !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

export function Modal({ title, children, onClose, width='w-[680px]' }:{title:string;children:ReactNode;onClose:()=>void;width?:string}) {
  useEscapeToClose(onClose);
  return <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}>
    <div role="dialog" aria-modal="true" aria-label={title} className={`panel brand-dialog max-h-[85vh] ${width} max-w-[96vw] overflow-hidden rounded-lg border`}>
      <div className="brand-dialog-title flex h-11 items-center gap-2 px-3"><strong className="text-sm">{title}</strong><DialogClose onClose={onClose}/></div>
      <div className="scrollbar-thin max-h-[calc(85vh-2.75rem)] overflow-auto p-3">{children}</div>
    </div>
  </div>;
}
