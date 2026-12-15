import React, { useRef, useState } from 'react';

export type ZipOption = { id: string; name: string; detail: string };

type Props = {
  options: ZipOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

/** A dropdown of ZIP areas with a search box inside it. */
export function ZipSelect({ options, selectedId, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const toggleRef = useRef<HTMLButtonElement>(null);

  const selected = options.find((o) => o.id === selectedId);
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? options.filter((o) => `${o.name} ${o.detail}`.toLowerCase().includes(needle))
    : options;

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  const choose = (id: string) => {
    close();
    toggleRef.current?.focus();
    onSelect(id);
  };

  return (
    <div
      className="zip-select"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        // Close only the list, not the menu around it
        e.stopPropagation();
        close();
        toggleRef.current?.focus();
      }}
    >
      <div className="side-label" id="zip-select-label">
        ZIP code
      </div>
      <button
        ref={toggleRef}
        type="button"
        className="zip-toggle"
        aria-expanded={open}
        aria-describedby="zip-select-label"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="zip-toggle-value">{selected?.name ?? 'Choose a ZIP'}</span>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d={open ? 'M2 11l6-6 6 6' : 'M2 5l6 6 6-6'} fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      </button>

      {open ? (
        <div className="zip-panel">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (matches[0]) choose(matches[0].id);
            }}
          >
            <input
              type="search"
              className="search-input"
              placeholder="Search ZIP or city"
              aria-label="Search ZIP codes"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Opening the list on a phone should not throw up the keyboard over it
              autoFocus={window.matchMedia('(pointer: fine)').matches}
              autoComplete="off"
              enterKeyHint="go"
            />
          </form>
          <div className="zip-options">
            {matches.map((o) => (
              <button
                key={o.id}
                type="button"
                className={`zip-option ${o.id === selectedId ? 'zip-option-active' : ''}`}
                aria-pressed={o.id === selectedId}
                onClick={() => choose(o.id)}
              >
                <span className="zip-option-name">{o.name}</span>
                {o.detail ? <span className="result-subtitle">{o.detail}</span> : null}
              </button>
            ))}
            {matches.length === 0 ? (
              <div className="dropdown-empty">No ZIP matches that search.</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
