import { useId, useState, type ReactNode } from 'react';

const storageKey = (id: string) => `admin-section-open:${id}`;

// Sections start closed; the count in each heading says what is inside
const readOpen = (id: string) => {
  try {
    return localStorage.getItem(storageKey(id)) === '1';
  } catch {
    return false;
  }
};

/** A Manage screen section whose heading opens and closes it. Starts closed; the choice is remembered on this device. */
export function AdminSection({
  id,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readOpen(id));
  const bodyId = useId();

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(storageKey(id), next ? '1' : '0');
      } catch {
        // Not remembered, but still works
      }
      return next;
    });
  };

  return (
    <section className="admin-section-wrap">
      <h3 className="admin-section">
        <button
          type="button"
          className="admin-section-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
        >
          <span>
            {title}
            {count != null ? ` (${count})` : ''}
          </span>
          <span className="admin-section-chevron" aria-hidden="true">
            {open ? '−' : '+'}
          </span>
        </button>
      </h3>
      <div id={bodyId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
