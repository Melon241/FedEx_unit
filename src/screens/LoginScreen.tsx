import React, { useMemo, useState } from 'react';
import { cacheDriverName, loadCachedDriverNames } from '../api/auth';

type Props = {
  onAdminLogin: (email: string, password: string) => Promise<void>;
  onDriverContinue: (name: string, pin: string) => Promise<void>;
};

export function LoginScreen({ onAdminLogin, onDriverContinue }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [driverName, setDriverName] = useState('');
  const [localNames, setLocalNames] = useState<string[]>(() => loadCachedDriverNames());
  const [pin, setPin] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [mode, setMode] = useState<'choose' | 'driver'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const suggestions = useMemo(() => {
    const q = driverName.trim().replace(/\s+/g, ' ').toLowerCase();
    const merged = new Map<string, string>();
    for (const item of localNames) {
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
  }, [driverName, localNames]);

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
    setInputFocused(false);
    void run(async () => {
      await onDriverContinue(cleaned, pin);
      // Remember the name only once the sign-in worked
      setLocalNames(cacheDriverName(cleaned));
    });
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
        <div className="login-sign">
          <div className="login-logo">GPS</div>
          <h1 className="login-title">Unit Finder</h1>
        </div>
        {error ? (
          <div className="login-error" role="alert">
            {error}
          </div>
        ) : null}

        {mode === 'choose' ? (
          <form onSubmit={handleAdminSubmit}>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => {
                setError(null);
                setLocalNames(loadCachedDriverNames());
                setMode('driver');
              }}
            >
              Continue as Driver
            </button>
            <h2 className="login-divider">Admin sign in</h2>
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
              autoComplete="username"
              inputMode="email"
              placeholder="Admin email"
            />
            <label className="form-label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              className="form-input"
              type="password"
              autoComplete="current-password"
              enterKeyHint="go"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
            />
            <button type="submit" className="btn-secondary" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in as Admin'}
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
                autoCapitalize="words"
                enterKeyHint="next"
              />
              {showSuggestions ? (
                <div className="driver-suggestions" role="listbox" aria-label="Names used on this device">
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
            <label className="form-label" htmlFor="driver-pin">
              PIN
            </label>
            <input
              id="driver-pin"
              className="form-input"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              enterKeyHint="go"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="6 digits from your admin"
              required
            />
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Continuing…' : 'Continue'}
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
