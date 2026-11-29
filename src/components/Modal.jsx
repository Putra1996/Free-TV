import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export default function Modal({ title, description, onClose, children, className = '', locked = false, hideHeader = false }) {
  const panel = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => (panel.current?.querySelector('[data-autofocus]') || panel.current?.querySelector('button, input, [tabindex]'))?.focus());
    const listener = event => {
      if (event.key === 'Escape' && !locked) { event.stopPropagation(); closeRef.current(); }
      if (event.key === 'Tab') {
        const focusable = [...panel.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(item => item.offsetParent !== null);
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

  return createPortal(<div className={`modal-backdrop ${className}`} onMouseDown={event => { if (event.target === event.currentTarget && !locked) onClose(); }}>
    <section className="modal-panel" role="dialog" aria-modal="true" aria-labelledby={hideHeader ? undefined : titleId} aria-label={hideHeader ? title : undefined} ref={panel}>
      {!hideHeader && <header className="modal-heading"><div><h2 id={titleId}>{title}</h2>{description && <p>{description}</p>}</div><button className="icon-button" onClick={onClose} disabled={locked} aria-label="Tutup dialog"><X size={20} /></button></header>}
      {children}
    </section>
  </div>, document.body);
}
