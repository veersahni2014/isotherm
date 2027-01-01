interface IconProps {
  size?: number;
  className?: string;
}

export function BrandMark({ size = 40, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="brand-gradient" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
          <stop stopColor="#6fd6ff" />
          <stop offset="0.55" stopColor="#8ee7c1" />
          <stop offset="1" stopColor="#ffb35a" />
        </linearGradient>
      </defs>
      <circle cx="20" cy="20" r="16.5" fill="rgba(8, 20, 34, 0.58)" stroke="url(#brand-gradient)" strokeWidth="1.8" />
      <path
        d="M5.6 15.1c4.8-4.3 8.2 2.2 13.2-1.1s8.9-2.4 15.6 1.8"
        stroke="#67d5ff"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M4.5 21.3c5.2-4.2 8.8 2.4 14-1s9.2-2.6 17 2"
        stroke="url(#brand-gradient)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M6.5 27.4c4.6-3.6 8 2 12.6-.9s8.4-2.3 14.4 1.6"
        stroke="#ffad5c"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SvgBase({
  size = 20,
  className,
  children,
}: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function PinIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M12 21.2s7-6.3 7-11.2a7 7 0 1 0-14 0c0 4.9 7 11.2 7 11.2Z" />
      <circle cx="12" cy="10" r="2.5" />
    </SvgBase>
  );
}

export function TimerIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.6 1.7M9.5 2.5h5" />
    </SvgBase>
  );
}

export function HeatmapIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="3" width="18" height="18" rx="4.5" />
      <path d="M6.5 9.2c2.5-2 4 1 6.3-.4s3.7-.8 5.5.5" />
      <path d="M6.2 13.3c2.7-2 4.2 1.1 6.7-.4s4-1 5.7.6" />
      <path d="M7.2 17.1c2.2-1.5 3.7.7 5.7-.3s3.2-.7 4.8.2" />
    </SvgBase>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </SvgBase>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M12 5v14M5 12h14" />
    </SvgBase>
  );
}

export function MinusIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M5 12h14" />
    </SvgBase>
  );
}

export function CompassIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="m15.2 8.8-1.8 4.6-4.6 1.8 1.8-4.6 4.6-1.8Z" />
    </SvgBase>
  );
}

export function FlagIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M6 21V4" />
      <path d="M6 4.5c4-2.3 7 2.3 12 0v8.7c-5 2.3-8-2.3-12 0" />
    </SvgBase>
  );
}

export function TrophyIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" />
      <path d="M8 6H4.5v1.5A3.5 3.5 0 0 0 8 11M16 6h3.5v1.5A3.5 3.5 0 0 1 16 11M12 13v4M8.5 20.5h7M9.5 17h5" />
    </SvgBase>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </SvgBase>
  );
}

export function ThermometerIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M10 13.8V5.5a2 2 0 1 1 4 0v8.3a4 4 0 1 1-4 0Z" />
      <path d="M12 9v7.5" />
    </SvgBase>
  );
}

export function SoundOnIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 9.5v5h3.3L12 18.5v-13L7.3 9.5H4Z" />
      <path d="M15.4 9.2a4 4 0 0 1 0 5.6" />
      <path d="M18.1 6.7a7.5 7.5 0 0 1 0 10.6" />
    </SvgBase>
  );
}

export function SoundOffIcon(props: IconProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 9.5v5h3.3L12 18.5v-13L7.3 9.5H4Z" />
      <path d="m16 9.5 5 5M21 9.5l-5 5" />
    </SvgBase>
  );
}
