import type { CSSProperties } from 'react';

const COLORS = ['#f4623a', '#2f9e6b', '#f6c445', '#6fa8dc', '#7c5cbf'];

interface ConfettiPiece {
  left: number;
  delay: number;
  duration: number;
  drift: number;
  rotate: number;
  width: number;
  height: number;
  color: string;
  round: boolean;
}

function makePieces(count: number): ConfettiPiece[] {
  return Array.from({ length: count }, (_, index) => ({
    left: (index * 37 + 11) % 100,
    delay: (index * 97) % 850,
    duration: 2100 + ((index * 53) % 1300),
    drift: ((index * 31) % 140) - 70,
    rotate: ((index * 47) % 720) - 360,
    width: 7 + ((index * 3) % 6),
    height: 10 + ((index * 5) % 10),
    color: COLORS[index % COLORS.length],
    round: index % 4 === 0,
  }));
}

const PRESENT_PIECES = makePieces(56);
const PHONE_PIECES = makePieces(32);

interface ConfettiProps {
  variant?: 'phone' | 'present';
  testId?: string;
}

/** Decorative falling confetti for a newly revealed poll or battle winner. */
export function Confetti({ variant = 'phone', testId = 'reveal-confetti' }: ConfettiProps) {
  const pieces = variant === 'present' ? PRESENT_PIECES : PHONE_PIECES;
  return (
    <div
      aria-hidden="true"
      data-testid={testId}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {pieces.map((piece, index) => {
        const style = {
          left: `${piece.left}%`,
          width: `${piece.width}px`,
          height: `${piece.height}px`,
          backgroundColor: piece.color,
          borderRadius: piece.round ? '999px' : '2px',
          animationDelay: `${piece.delay}ms`,
          animationDuration: `${piece.duration}ms`,
          '--confetti-drift': `${piece.drift}px`,
          '--confetti-rotate': `${piece.rotate}deg`,
        } as CSSProperties;
        return <span key={index} className="confetti-piece absolute" style={style} />;
      })}
    </div>
  );
}
