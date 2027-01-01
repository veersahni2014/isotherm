import { formatMultiplier, type GradeTier } from '../game/grade';
import {
  BrandMark,
  CompassIcon,
  FlagIcon,
  MinusIcon,
  PlusIcon,
} from './Icons';

const TIMER_RADIUS = 19;
const TIMER_CIRCUMFERENCE = 2 * Math.PI * TIMER_RADIUS;

interface PresenceBadgeProps {
  count: number;
  /** Compact form for the in-game top bar; the full label is for screen readers. */
  compact?: boolean;
}

export function PresenceBadge({ count, compact = false }: PresenceBadgeProps) {
  const label = count === 1 ? '1 live player' : `${count} live players`;
  if (compact) {
    return (
      <span className="presence-chip" title={label}>
        <span className="live-dot" aria-hidden="true" />
        <span className="presence-chip__text" aria-hidden="true">
          {count} live
        </span>
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <span className="presence-pill" title={label}>
      <span className="live-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

interface TopBarProps {
  round: number;
  totalRounds: number;
  /** Base points banked this run (0–5,000); the grade multiplier settles at the end. */
  baseTotal: number;
  /** Grade of the running average so far, or null before the first round is scored. */
  pace: { tier: GradeTier; multiplier: number } | null;
  onlineCount: number | null;
  onEndRun: () => void;
}

export function TopBar({
  round,
  totalRounds,
  baseTotal,
  pace,
  onlineCount,
  onEndRun,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar__brand" aria-label="Isotherm by Veer Sahni">
        <BrandMark size={30} />
        <span className="topbar__brand-text">
          <span className="topbar__name">ISOTHERM</span>
          <span className="topbar__byline">BY VEER SAHNI</span>
        </span>
      </div>
      <div className="topbar__right">
        {onlineCount !== null && onlineCount > 0 ? (
          <PresenceBadge count={onlineCount} compact />
        ) : null}
        <div className="score-chip" aria-live="polite" aria-atomic="true">
          <span className="score-chip__round">
            R{round}/{totalRounds}
          </span>
          <span className="score-chip__score">
            {baseTotal.toLocaleString('en-US')} <small>pts</small>
          </span>
          {pace ? (
            <span
              className="score-chip__pace"
              data-grade={pace.tier}
              title={`Run pace: grade ${pace.tier}, ${formatMultiplier(pace.multiplier)} if the run ended now`}
            >
              {pace.tier}
              <span className="sr-only"> pace</span>
              <span className="score-chip__pace-mult">{formatMultiplier(pace.multiplier)}</span>
              <span className="sr-only"> if the run ended now</span>
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="end-button"
          onClick={onEndRun}
          aria-label="End run and view summary"
        >
          <FlagIcon size={16} />
          <span>End run</span>
        </button>
      </div>
    </header>
  );
}

interface ObjectiveCardProps {
  target: number;
  remainingMs: number;
  totalMs: number;
}

export function ObjectiveCard({ target, remainingMs, totalMs }: ObjectiveCardProps) {
  const ratio = Math.max(0, Math.min(1, remainingMs / totalMs));
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const value = target < 0 ? `−${Math.abs(target)}` : String(target);
  const low = remainingMs <= 10_000;
  const critical = remainingMs <= 5_000;
  const dashOffset = TIMER_CIRCUMFERENCE * (1 - ratio);

  return (
    <section
      className={`objective${low ? ' is-low' : ''}${critical ? ' is-critical' : ''}`}
      aria-label={`Find ${value} degrees Celsius. ${seconds} seconds remaining.`}
    >
      <div className="objective__copy">
        <span className="objective__eyebrow">Find this temperature</span>
        <div className="objective__temp" aria-hidden="true">
          <span className="objective__num">{value}</span>
          <span className="objective__deg">°C</span>
        </div>
      </div>
      <div className="objective__timer" role="timer" aria-label={`${seconds} seconds remaining`}>
        <svg viewBox="0 0 48 48" aria-hidden="true">
          <circle className="objective__ring-track" cx="24" cy="24" r={TIMER_RADIUS} />
          <circle
            className="objective__ring-progress"
            cx="24"
            cy="24"
            r={TIMER_RADIUS}
            strokeDasharray={TIMER_CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span className="objective__seconds" aria-hidden="true">
          {seconds}
        </span>
      </div>
    </section>
  );
}

interface ActionBarProps {
  hasPin: boolean;
  onLockIn: () => void;
}

export function ActionBar({ hasPin, onLockIn }: ActionBarProps) {
  return (
    <footer className="actionbar">
      <p className="actionbar__hint" aria-live="polite">
        {hasPin
          ? 'Drag your pin to fine-tune, or tap elsewhere to move it.'
          : 'Tap anywhere on the map to place your pin.'}
      </p>
      <button
        type="button"
        className="btn btn-primary lock-button"
        onClick={onLockIn}
        disabled={!hasPin}
      >
        <span>{hasPin ? 'Lock in guess' : 'Place a pin first'}</span>
        {hasPin ? <kbd className="key-hint">Enter</kbd> : null}
      </button>
    </footer>
  );
}

interface ZoomControlsProps {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}

export function ZoomControls({ onZoomIn, onZoomOut, onReset }: ZoomControlsProps) {
  return (
    <div className="zoom-controls" role="group" aria-label="Map zoom controls">
      <button type="button" onClick={onZoomIn} aria-label="Zoom in" title="Zoom in">
        <PlusIcon size={20} />
      </button>
      <button type="button" onClick={onZoomOut} aria-label="Zoom out" title="Zoom out">
        <MinusIcon size={20} />
      </button>
      <span className="zoom-controls__divider" aria-hidden="true" />
      <button type="button" onClick={onReset} aria-label="Reset map view" title="Reset view">
        <CompassIcon size={19} />
      </button>
    </div>
  );
}
