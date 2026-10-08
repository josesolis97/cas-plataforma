import { cn } from '@/lib/utils'

/** Marca provisoria: un pin con órbita, en el color de acento */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8', className)} aria-hidden>
      <defs>
        <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--color-brand)" />
          <stop offset="1" stopColor="#6366f1" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#logo-g)" opacity="0.16" />
      <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill="none" stroke="url(#logo-g)" strokeOpacity="0.6" />
      <ellipse cx="16" cy="17" rx="10" ry="4" fill="none" stroke="url(#logo-g)" strokeWidth="1.3" opacity="0.7" />
      <path
        d="M16 6.5a6 6 0 0 0-6 6c0 4.4 6 10 6 10s6-5.6 6-10a6 6 0 0 0-6-6Zm0 8.3a2.3 2.3 0 1 1 0-4.6 2.3 2.3 0 0 1 0 4.6Z"
        fill="url(#logo-g)"
      />
    </svg>
  )
}

export function Logo({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <LogoMark />
      <div className="leading-none">
        <div className="text-[15px] font-semibold tracking-tight">Plataforma GPS</div>
        <div className="eyebrow mt-1 !text-[9px]">Fleet Intelligence</div>
      </div>
    </div>
  )
}
