import { cn } from '@/lib/utils'

/**
 * Símbolo de CAS redibujado en vectores (el original es un JPG sobre blanco), en currentColor.
 * animated: el anillo punteado gira y los tres puntos laten en secuencia (indicador de carga).
 */
export function CasSymbol({ className, animated }: { className?: string; animated?: boolean }) {
  return (
    <svg viewBox="-284 -284 596 568" className={className} aria-hidden>
      <g fill="none" stroke="currentColor" strokeWidth="66">
        <path d="M172.3 178.4A248 248 0 1 1 192.7 -156.1" />
        <g transform="translate(8 2)">
          <path d="M104.7 -104.7A148 148 0 0 1 147.4 -12.9M141.5 43.3A148 148 0 0 1 80.6 124.1M28.2 145.3A148 148 0 0 1 -89.1 118.2M-128.2 74A148 148 0 0 1 -136.2 -57.8M-124.1 -80.6A148 148 0 0 1 -82.8 -122.7">
            {animated && (
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0"
                to="360"
                dur="1.6s"
                repeatCount="indefinite"
              />
            )}
          </path>
        </g>
      </g>
      <g fill="currentColor">
        {[
          [244.5, -119.2],
          [271.3, 19],
          [233.1, 140.1],
        ].map(([cx, cy], i) => (
          <circle key={i} cx={cx} cy={cy} r="37">
            {animated && (
              <animate
                attributeName="opacity"
                values="0.2;1;0.2"
                dur="1.2s"
                begin={`${i * 0.2}s`}
                repeatCount="indefinite"
              />
            )}
          </circle>
        ))}
      </g>
    </svg>
  )
}

/** Símbolo de CAS en el rojo institucional */
export function LogoMark({ className }: { className?: string }) {
  return <CasSymbol className={cn('size-8 text-cas', className)} />
}

/** Logotipo completo: símbolo + "cas" + bajada, para la pantalla de acceso */
export function Logo({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <LogoMark className="size-11" />
      <div className="leading-none">
        <div className="text-[30px] font-bold leading-[0.8] tracking-[-0.04em]">cas</div>
        <div className="eyebrow mt-1.5 !text-[9px]">Tecnología y Seguridad</div>
      </div>
    </div>
  )
}
