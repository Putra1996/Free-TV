import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { isRemoteBack } from '../lib/tv-navigation.js';

export default function Modal({ title, description, onClose, onBack, children, className = '', locked = false, hideHeader = false, closeOnBackdrop = true }) {
  const panel = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  const backRef = useRef(onBack);
  closeRef.current = onClose;
  backRef.current = onBack;
  useEffect(() => {
    const before = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => (panel.current?.querySelector('[data-autofocus]') || panel.current?.querySelector('button, input, [tabindex]'))?.focus());
    const listener = event => {
      // Only the frontmost dialog should consume Back or trap focus.
      if ([...document.querySelectorAll('.modal-backdrop > .modal-panel[role="dialog"]')].at(-1) !== panel.current) return;
      if (!event.defaultPrevented && isRemoteBack(event) && !locked) {
        event.preventDefault();
        event.stopPropagation();
        if (!backRef.current?.()) closeRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const full = document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || panel.current?.querySelector('.video-stage.is-viewport-fullscreen');
        const scope = full && panel.current?.contains(full) ? full : panel.current;
        const focusable = [...scope.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(item => item.offsetParent !== null);
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', listener);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', listener);
      before?.focus();
    };
  }, [locked]);

  return createPortal(<div className={`modal-backdrop ${className}`} onMouseDown={event => { if (closeOnBackdrop && event.target === event.currentTarget && !locked) onClose(); }}>
    <section className="modal-panel" role="dialog" aria-modal="true" aria-labelledby={hideHeader ? undefined : titleId} aria-label={hideHeader ? title : undefined} ref={panel}>
      {!hideHeader && <header className="modal-heading"><div><h2 id={titleId}>{title}</h2>{description && <p>{description}</p>}</div><button type="button" className="icon-button" onClick={onClose} disabled={locked} aria-label="Tutup dialog"><X size={20} /></button></header>}
      {children}
    </section>
  </div>, document.body);
}
