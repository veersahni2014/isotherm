import { SoundOffIcon, SoundOnIcon } from './Icons';

interface SoundToggleProps {
  enabled: boolean;
  onToggle: () => void;
  className?: string;
}

/** Icon-only mute switch used on the landing hero and in the leaderboard header. */
export function SoundToggle({ enabled, onToggle, className }: SoundToggleProps) {
  const label = enabled ? 'Mute sound effects' : 'Turn sound effects on';
  return (
    <button
      type="button"
      className={`sound-toggle${className ? ` ${className}` : ''}`}
      onClick={onToggle}
      aria-label={`${label} (M)`}
      aria-keyshortcuts="M"
      title={`${label} (M)`}
      data-sound={enabled ? 'on' : 'off'}
    >
      {enabled ? <SoundOnIcon size={18} /> : <SoundOffIcon size={18} />}
    </button>
  );
}
