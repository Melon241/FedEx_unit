import React, { useEffect, useMemo, useState } from 'react';
import {
  cacheDriverName,
  fetchDriverNameSuggestions,
  loadCachedDriverNames,
} from '../api/auth';

type Props = {
  onAdminLogin: (email: string, password: string) => Promise<void>;
  onDriverContinue: (name: string) => Promise<void>;
};

export function LoginScreen({ onAdminLogin, onDriverContinue }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [driverName, setDriverName] = useState('');
  const [localNames, setLocalNames] = useState<string[]>(() => loadCachedDriverNames());
  const [serverSuggestions, setServerSuggestions] = useState<string[]>([]);
  const [inputFocused, setInputFocused] = useState(false);
  const [mode, setMode] = useState<'choose' | 'driver'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'driver') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void fetchDriverNameSuggestions(driverName).then((items) => {
        if (!cancelled) setServerSuggestions(items);
      });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [driverName, mode]);

  const suggestions = useMemo(() => {
    const q = driverName.trim().replace(/\s+/g, ' ').toLowerCase();
    const merged = new Map<string, string>();
    for (const item of [...localNames, ...serverSuggestions]) {
      const clean = item.trim().replace(/\s+/g, ' ');
      const lower = clean.toLowerCase();
      if (clean && !merged.has(lower)) {
        merged.set(lower, clean);
      }
    }
    const list = Array.from(merged.values()).filter((name) =>
      q ? name.toLowerCase().includes(q) : true
    );
    list.sort((a, b) => {
      if (q) {
        const aPrefix = a.toLowerCase().startsWith(q) ? 0 : 1;
        const bPrefix = b.toLowerCase().startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      }
      return 0;
    });
    return list.slice(0, 8);
  }, [driverName, localNames, serverSuggestions]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(() => onAdminLogin(email.trim(), password));
  };

  const handleDriverSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = driverName.trim().replace(/\s+/g, ' ');
    if (cleaned) {
      setLocalNames(cacheDriverName(cleaned));
    }
    setInputFocused(false);
    void run(() => onDriverContinue(cleaned));
  };

  const showSuggestions =
    inputFocused &&
    suggestions.length > 0 &&
    !(
      suggestions.length === 1 &&
      suggestions[0].toLowerCase() === driverName.trim().replace(/\s+/g, ' ').toLowerCase()
    );

  return (
    <div className="login-container">
      <div className="login-card">
        <div className="login-logo">GPS</div>
        <h1 className="login-title">Unit Finder</h1>
        {error ? <div className="login-error">{error}</div> : null}

        {mode === 'choose' ? (
          <form onSubmit={handleAdminSubmit}>
            <label className="form-label" htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              className="form-input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoCapitalize="none"
              placeholder="admin1@gpsapp.local"
            />
            <label className="form-label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              className="form-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
            />
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Signing in...' : 'Sign in as Admin'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => {
                setError(null);
                setLocalNames(loadCachedDriverNames());
                setMode('driver');
              }}
            >
              Continue as Driver
            </button>
          </form>
        ) : (
          <form onSubmit={handleDriverSubmit}>
            <label className="form-label" htmlFor="driver-name">
              Your name
            </label>
            <div className="driver-input-wrap">
              <input
                id="driver-name"
                className="form-input"
                type="text"
                value={driverName}
                onChange={(e) => {
                  setDriverName(e.target.value);
                  setInputFocused(true);
                }}
                onFocus={() => setInputFocused(true)}
                onBlur={() => setInputFocused(false)}
                placeholder="Driver name"
                autoComplete="off"
              />
              {showSuggestions ? (
                <div className="driver-suggestions" role="listbox" aria-label="Cached driver names">
                  {suggestions.map((name) => (
                    <button
                      key={name.toLowerCase()}
                      type="button"
                      className="driver-suggestion-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setDriverName(name);
                        setInputFocused(false);
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Continuing...' : 'Continue'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => {
                setError(null);
                setMode('choose');
              }}
            >
              Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
