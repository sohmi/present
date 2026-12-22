import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Brand } from './Brand';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="mx-auto flex w-full max-w-shell items-center justify-between gap-4 px-5 py-6 sm:px-8">
        <Brand />
        <Link
          to="/"
          className="rounded-pill px-3 py-2 text-sm font-semibold text-ink-muted transition-colors duration-150 hover:text-ink"
        >
          Back to home
        </Link>
      </header>
      <main className="mx-auto flex w-full max-w-shell justify-center px-5 pb-16 pt-4 sm:px-8 sm:pt-10">
        <section className="w-full max-w-md rounded-lg border border-line bg-surface p-6 shadow-card sm:p-8">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
            Host account
          </p>
          <h1 className="mt-2 font-display text-3xl font-extrabold">{title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">{subtitle}</p>
          <div className="mt-6">{children}</div>
        </section>
      </main>
    </div>
  );
}
