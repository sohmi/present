import { Link } from 'react-router-dom';

import { Brand } from '../components/Brand';

const blockTokens = [
  {
    name: 'Welcome',
    role: 'Opens the session with a warm welcome',
    chipClass: 'bg-primary-soft text-primary-strong',
    dotClass: 'bg-primary',
    cardClass: 'border-t-primary',
  },
  {
    name: 'Content',
    role: 'Shares context, instructions, or a story',
    chipClass: 'bg-sky-soft text-sky-ink',
    dotClass: 'bg-sky',
    cardClass: 'border-t-sky',
  },
  {
    name: 'Poll',
    role: 'Invites one clear choice and a live reveal',
    chipClass: 'bg-green-soft text-green-ink',
    dotClass: 'bg-green',
    cardClass: 'border-t-green',
  },
  {
    name: 'Emoji battle',
    role: 'Turns the room into two teams with a live tap clash',
    chipClass: 'bg-purple-soft text-purple-ink',
    dotClass: 'bg-purple',
    cardClass: 'border-t-purple',
  },
] as const;

const statusTokens = [
  { label: 'Lobby', className: 'bg-sky-soft text-sky-ink' },
  { label: 'Live', className: 'bg-green-soft text-green-ink' },
  { label: 'Paused', className: 'bg-sunflower-soft text-sunflower-ink' },
  { label: 'Ended', className: 'bg-neutral-soft text-neutral-ink' },
] as const;

const paletteTokens = [
  { name: 'Cream', value: '#FFF8F0', swatchClass: 'bg-cream' },
  { name: 'Coral', value: '#F4623A', swatchClass: 'bg-primary' },
  { name: 'Green', value: '#2F9E6B', swatchClass: 'bg-green' },
  { name: 'Sunflower', value: '#F6C445', swatchClass: 'bg-sunflower' },
  { name: 'Soft blue', value: '#6FA8DC', swatchClass: 'bg-sky' },
  { name: 'Purple (rare)', value: '#7C5CBF', swatchClass: 'bg-purple' },
] as const;

export function Landing() {
  return (
    <div className="min-h-screen overflow-hidden bg-cream text-ink">
      <header className="mx-auto flex w-full max-w-shell items-center justify-between gap-4 px-5 py-6 sm:px-8">
        <Brand />
        <nav aria-label="Primary" className="flex items-center gap-2 sm:gap-3">
          <a
            href="#blocks"
            className="hidden rounded-pill px-3 py-2 text-sm font-semibold text-ink-muted transition-colors duration-150 hover:text-ink sm:inline-flex"
          >
            Blocks
          </a>
          <Link
            to="/join"
            className="rounded-pill px-3 py-2 text-sm font-semibold text-ink-muted transition-colors duration-150 hover:text-ink"
          >
            Join a session
          </Link>
          <Link
            to="/login"
            className="rounded-pill px-3 py-2 text-sm font-semibold text-ink-muted transition-colors duration-150 hover:text-ink"
          >
            Log in
          </Link>
          <Link
            to="/signup"
            className="inline-flex min-h-10 items-center justify-center rounded-pill bg-primary px-4 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
          >
            Create account
          </Link>
        </nav>
      </header>

      <main className="mx-auto grid w-full max-w-shell gap-12 px-5 pb-16 pt-6 sm:px-8 lg:grid-cols-[1.05fr_0.95fr] lg:items-center lg:gap-14 lg:pt-12">
        <section aria-labelledby="hero-heading">
          <p className="inline-flex rounded-pill bg-primary-soft px-4 py-2 text-sm font-bold text-primary-strong">
            Live sessions for rooms and remote crowds
          </p>
          <h1
            id="hero-heading"
            className="mt-5 max-w-xl text-balance font-display text-4xl font-extrabold leading-[1.06] sm:text-6xl"
          >
            Run a live session people can join in seconds.
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-ink-muted">
            Build a reusable experience from welcome, content, poll, and emoji battle blocks. Share
            one short code, follow along together, and reveal results when the room is ready.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              to="/signup"
              className="inline-flex min-h-12 items-center justify-center rounded-pill bg-primary px-6 text-sm font-bold text-ink shadow-soft transition-colors duration-150 hover:bg-primary-soft"
            >
              Create your host account
            </Link>
            <Link
              to="/login"
              className="inline-flex min-h-12 items-center justify-center rounded-pill border border-line bg-surface px-6 text-sm font-bold text-ink transition-colors duration-150 hover:border-primary"
            >
              Log in to your dashboard
            </Link>
          </div>

          <dl className="mt-10 grid max-w-xl gap-3 sm:grid-cols-3">
            <div className="rounded-card border border-line bg-surface p-4 shadow-soft">
              <dt className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">Join</dt>
              <dd className="mt-1 font-display text-base font-bold">Code or QR</dd>
            </div>
            <div className="rounded-card border border-line bg-surface p-4 shadow-soft">
              <dt className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">
                Follow
              </dt>
              <dd className="mt-1 font-display text-base font-bold">Live snapshots</dd>
            </div>
            <div className="rounded-card border border-line bg-surface p-4 shadow-soft">
              <dt className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">Vote</dt>
              <dd className="mt-1 font-display text-base font-bold">One tap on a phone</dd>
            </div>
          </dl>
        </section>

        <section aria-label="Preview of the live session shell" className="relative">
          <div
            aria-hidden="true"
            className="absolute -right-8 -top-8 h-36 w-36 rounded-pill bg-sunflower-soft"
          />
          <div
            aria-hidden="true"
            className="absolute -bottom-6 -left-6 h-24 w-24 rounded-card bg-sky-soft"
          />
          <div className="relative rounded-lg border border-line bg-surface p-5 shadow-card sm:p-7">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-ink-muted">
                Session preview
              </p>
              <span className="inline-flex items-center gap-2 rounded-pill bg-green-soft px-3 py-1.5 text-xs font-bold text-green-ink">
                <span aria-hidden="true" className="h-2 w-2 rounded-pill bg-green" />
                Live
              </span>
            </div>

            <div className="mt-6 rounded-card bg-cream p-5">
              <p className="text-sm font-semibold text-ink-muted">Join with this code</p>
              <p
                data-testid="join-code"
                className="mt-2 font-display text-4xl font-extrabold tracking-[0.16em] text-ink sm:text-5xl"
              >
                K7M2QX
              </p>
              <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                Type it at <span className="font-semibold text-ink">/join</span> or scan the QR
                shown on the Present screen.
              </p>
            </div>

            <div className="mt-5 rounded-card border border-line p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="rounded-pill bg-primary-soft px-3 py-1 text-xs font-bold text-primary-strong">
                  Welcome
                </span>
                <span className="text-xs font-semibold text-ink-muted">Block 1 of 4</span>
              </div>
              <h2 className="mt-3 font-display text-xl font-bold">Welcome to the session</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                Phones follow the host automatically. When the poll opens, everyone gets one clear
                choice.
              </p>
            </div>

            <p className="mt-4 text-xs leading-relaxed text-ink-muted">
              Preview only. Start a live session to run this experience with real phones, one vote
              per person, and results revealed by the host.
            </p>
          </div>
        </section>
      </main>

      <section
        id="blocks"
        aria-labelledby="blocks-heading"
        className="mx-auto w-full max-w-shell scroll-mt-6 px-5 pb-12 sm:px-8"
      >
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
            Block colours
          </p>
          <h2 id="blocks-heading" className="mt-2 text-3xl font-extrabold">
            Four building blocks, one clear visual language
          </h2>
          <p className="mt-2 text-ink-muted">
            The same colour cues appear in the editor, control room, Present screen, and phone.
          </p>
        </div>

        <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {blockTokens.map((block) => (
            <li
              key={block.name}
              className={`rounded-card border border-t-4 border-line bg-surface p-5 shadow-soft ${block.cardClass}`}
            >
              <div className="flex items-center gap-2.5">
                <span aria-hidden="true" className={`h-3 w-3 rounded-pill ${block.dotClass}`} />
                <span className={`rounded-pill px-3 py-1 text-xs font-bold ${block.chipClass}`}>
                  {block.name}
                </span>
              </div>
              <p className="mt-4 text-sm leading-relaxed text-ink-muted">{block.role}</p>
            </li>
          ))}
        </ul>
      </section>

      <section
        id="tokens"
        aria-labelledby="tokens-heading"
        className="mx-auto w-full max-w-shell scroll-mt-6 px-5 pb-16 sm:px-8"
      >
        <div className="rounded-lg border border-line bg-surface p-6 shadow-card sm:p-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-xl">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-primary-strong">
                Design tokens
              </p>
              <h2 id="tokens-heading" className="mt-2 text-3xl font-extrabold">
                Warm, bright, and readable
              </h2>
              <p className="mt-2 text-ink-muted">
                Plus Jakarta Sans for display, Inter for body, rounded cards, restrained shadows,
                and contrast checked for comfortable reading.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {statusTokens.map((status) => (
                <span
                  key={status.label}
                  className={`rounded-pill px-3 py-1.5 text-xs font-bold ${status.className}`}
                >
                  {status.label}
                </span>
              ))}
            </div>
          </div>

          <ul className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            {paletteTokens.map((token) => (
              <li key={token.name} className="rounded-card border border-line bg-cream p-3">
                <span
                  aria-hidden="true"
                  className={`block h-14 rounded-xl border border-line ${token.swatchClass}`}
                />
                <p className="mt-3 text-sm font-bold text-ink">{token.name}</p>
                <p className="font-mono text-xs text-ink-muted">{token.value}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <footer className="border-t border-line bg-surface">
        <div className="mx-auto flex w-full max-w-shell flex-col gap-2 px-5 py-6 text-sm text-ink-muted sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>Working title placeholder · product name still open.</p>
          <p>Live voting, results &amp; team battles · Vite + React + TypeScript + Tailwind</p>
        </div>
      </footer>
    </div>
  );
}
