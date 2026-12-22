import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { AuthLayout } from '../../components/AuthLayout';
import { ApiError } from '../../lib/api';
import { useSignup } from '../../lib/auth';

const inputClass =
  'mt-1.5 min-h-12 w-full rounded-card border border-line bg-cream px-4 text-base text-ink outline-none transition-colors duration-150 focus:border-primary';

export function Signup() {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const signup = useSignup();
  const navigate = useNavigate();

  const errorMessage =
    signup.error instanceof ApiError
      ? signup.error.message
      : signup.error
        ? 'Could not create your account. Please try again.'
        : null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await signup.mutateAsync({
        display_name: displayName.trim(),
        email: email.trim(),
        password,
      });
      navigate('/dashboard', { replace: true });
    } catch {
      // The mutation error is rendered below.
    }
  };

  return (
    <AuthLayout
      title="Create your host account"
      subtitle="Save reusable experiences, then launch them live with your audience."
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {errorMessage ? (
          <div
            role="alert"
            className="rounded-card border border-primary bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-strong"
          >
            {errorMessage}
          </div>
        ) : null}
        <div>
          <label htmlFor="signup-name" className="block text-sm font-bold">
            Display name
          </label>
          <input
            id="signup-name"
            name="display_name"
            type="text"
            autoComplete="name"
            required
            maxLength={80}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="signup-email" className="block text-sm font-bold">
            Email
          </label>
          <input
            id="signup-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="signup-password" className="block text-sm font-bold">
            Password
          </label>
          <input
            id="signup-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            aria-describedby="signup-password-hint"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={inputClass}
          />
          <p id="signup-password-hint" className="mt-1.5 text-xs text-ink-muted">
            At least 8 characters.
          </p>
        </div>
        <button
          type="submit"
          disabled={signup.isPending}
          className="inline-flex min-h-12 w-full items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-60"
        >
          {signup.isPending ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="mt-6 text-center text-sm text-ink-muted">
        Already have an account?{' '}
        <Link
          to="/login"
          className="font-bold text-primary-strong underline-offset-4 hover:underline"
        >
          Log in
        </Link>
      </p>
    </AuthLayout>
  );
}
