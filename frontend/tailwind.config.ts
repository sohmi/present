import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        cream: 'var(--color-cream)',
        surface: 'var(--color-surface)',
        ink: {
          DEFAULT: 'var(--color-ink)',
          muted: 'var(--color-ink-muted)',
        },
        line: 'var(--color-line)',
        primary: {
          DEFAULT: 'var(--color-primary)',
          strong: 'var(--color-primary-strong)',
          soft: 'var(--color-primary-soft)',
        },
        green: {
          DEFAULT: 'var(--color-green)',
          soft: 'var(--color-green-soft)',
          ink: 'var(--color-green-ink)',
        },
        sunflower: {
          DEFAULT: 'var(--color-sunflower)',
          soft: 'var(--color-sunflower-soft)',
          ink: 'var(--color-sunflower-ink)',
        },
        sky: {
          DEFAULT: 'var(--color-blue)',
          soft: 'var(--color-blue-soft)',
          ink: 'var(--color-blue-ink)',
        },
        purple: {
          DEFAULT: 'var(--color-purple)',
          soft: 'var(--color-purple-soft)',
          ink: 'var(--color-purple-ink)',
        },
        neutral: {
          soft: 'var(--color-neutral-soft)',
          ink: 'var(--color-neutral-ink)',
        },
      },
      fontFamily: {
        display: ['var(--font-display)'],
        body: ['var(--font-body)'],
      },
      borderRadius: {
        card: 'var(--radius-card)',
        lg2: 'var(--radius-lg)',
        pill: 'var(--radius-pill)',
      },
      boxShadow: {
        soft: 'var(--shadow-soft)',
        card: 'var(--shadow-card)',
      },
      maxWidth: {
        shell: 'var(--shell-max)',
      },
    },
  },
  plugins: [],
};

export default config;
