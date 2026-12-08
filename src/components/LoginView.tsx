import React, { useState, useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AuthUser } from '../types';

interface LoginViewProps {
  onSuccess: (user: AuthUser, token: string) => void;
  onNavigateToSignup: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onSuccess, onNavigateToSignup }) => {
  const [hasOwner, setHasOwner] = useState<boolean | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/status')
      .then((res) => (res.ok ? res.json() : { hasOwner: true }))
      .then((data) => {
        if (active) setHasOwner(Boolean(data?.hasOwner));
      })
      .catch(() => {
        if (active) setHasOwner(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const isFirstRunSetup = hasOwner === false;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (isFirstRunSetup && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setIsLoading(true);
    try {
      const endpoint = isFirstRunSetup ? '/api/auth/signup' : '/api/auth/login';
      const payload = isFirstRunSetup ? { name, email, password } : { email, password };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success || !data.token || !data.user) {
        setError(data.error || data.message || 'Authentication failed. Please check your credentials.');
        setIsLoading(false);
        return;
      }

      onSuccess(data.user, data.token);
    } catch {
      setError('Could not connect to authentication server. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="container auth-grid">
        <section className="form-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
            <ShieldCheck size={20} style={{ color: 'var(--primary-700)' }} />
            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--primary-700)', textTransform: 'uppercase' }}>
              {isFirstRunSetup ? 'Owner Setup' : 'Secured JWT Login'}
            </span>
          </div>

          <h1>{isFirstRunSetup ? 'Claim Owner Account' : 'Login'}</h1>
          <p>
            {isFirstRunSetup
              ? 'No business owner account exists yet.'
              : 'Sign in with your verified credentials to access the business owner dashboard.'}
          </p>

          {error && (
            <div
              role="alert"
              style={{
                marginBottom: '16px',
                padding: '10px 14px',
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#b91c1c',
                borderRadius: '12px',
                fontSize: '0.85rem',
                fontWeight: 600,
              }}
            >
              {error}
            </div>
          )}

          <form data-login-form onSubmit={handleSubmit}>
            {isFirstRunSetup && (
              <div className="field">
                <label htmlFor="owner-name">Business or Owner Name</label>
                <input
                  className="input"
                  id="owner-name"
                  type="text"
                  placeholder="Bright Solar Solutions"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  minLength={2}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="email">Email address</label>
              <input
                className="input"
                id="email"
                type="email"
                placeholder="owner@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="password">
                Password {isFirstRunSetup ? '(min. 8 characters)' : ''}
              </label>
              <input
                className="input"
                id="password"
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={isFirstRunSetup ? 8 : undefined}
              />
            </div>

            <div className="form-actions" style={{ marginTop: '20px' }}>
              <button className="btn btn-primary" type="submit" disabled={isLoading}>
                {isLoading
                  ? 'Verifying...'
                  : isFirstRunSetup
                  ? 'Create Owner Account'
                  : 'Sign In to Dashboard'}
              </button>
              {!isFirstRunSetup && (
                <button
                  className="btn btn-soft"
                  type="button"
                  onClick={onNavigateToSignup}
                >
                  Create New Account
                </button>
              )}
            </div>
          </form>
        </section>
      </div>
    </main>
  );
};
