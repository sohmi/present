export function RouteFallback() {
  return (
    <div className="grid min-h-screen place-items-center bg-cream px-6 text-ink">
      <p role="status" className="text-sm font-semibold text-ink-muted">
        Loading...
      </p>
    </div>
  );
}
