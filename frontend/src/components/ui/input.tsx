import type { InputHTMLAttributes, LabelHTMLAttributes, SelectHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export const fieldClass =
  'h-9 w-full rounded-lg border border-line bg-elevated px-3 text-sm text-fg placeholder:text-faint transition-colors hover:border-line-strong focus-visible:border-brand/60 focus-visible:bg-bg/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20 disabled:opacity-50'

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldClass, className)} {...props} />
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldClass, 'pr-8 [&_option]:bg-surface-solid', className)} {...props} />
}

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('eyebrow block', className)} {...props} />
}
