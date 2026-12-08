import React, { useState, useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AuthUser } from '../types';

interface SignupViewProps {
  onSuccess: (user: AuthUser, token: string) => void;
  onNavigateToLogin: () => void;
}

export const SignupView: React.FC<SignupViewProps> = ({ onSuccess, onNavigateToLogin }) => {
  const [hasOwner, setHasOwner] = useState<boolean | null>(null);
  const [business, setBusiness] = useState('');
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (business.trim().length < 2) {
      setError('Business or full name must be at least 2 characters.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: business.trim(), email: email.trim(), password }),
      });

      const data = await res.json();
      if (!res.ok || !data.success || !data.token || !data.user) {
        setError(data.error || data.message || 'Could not create account');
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
              {hasOwner === false ? 'Owner Registration' : 'Team Registration'}
            </span>
          </div>

          <h1>Create account</h1>
          <p>
            {hasOwner === false
              ? 'Set up the primary business owner profile to unlock the CRM.'
              : 'Register a sales team profile. The business owner must approve new accounts before lead data becomes visible.'}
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

          <form data-signup-form onSubmit={handleSubmit}>
            <div className="field">
              <label htmlFor="business">Business or Full Name</label>
              <input
                className="input"
                id="business"
                type="text"
                placeholder="Bright Solar Solutions"
                value={business}
                onChange={(e) => setBusiness(e.target.value)}
                required
                minLength={2}
              />
            </div>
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
              <label htmlFor="password">Password (min. 8 characters)</label>
              <input
                className="input"
                id="password"
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>
            <div className="form-actions" style={{ marginTop: '20px' }}>
              <button className="btn btn-primary" type="submit" disabled={isLoading}>
                {isLoading ? 'Creating...' : 'Create Account'}
              </button>
              <button
                className="btn btn-soft"
                type="button"
                onClick={onNavigateToLogin}
              >
                Already Have an Account
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
};
