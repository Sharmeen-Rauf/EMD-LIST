import React from 'react';
import { X } from 'lucide-react';
import {
  LIST_LABELS,
  POOL_SHORT_LABELS,
  type AgentList,
  type FinalStatus,
  type RecipientPool,
} from '@/types/crm';
import { cn } from '@/utils/cn';

export function Card({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-2xl border border-slate-200/80 bg-white shadow-xs dark:border-slate-800/80 dark:bg-slate-900/90',
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'sky';
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', type = 'button', ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 rounded-xl font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:pointer-events-none disabled:opacity-50 cursor-pointer',
          size === 'xs' && 'px-2.5 py-1 text-xs',
          size === 'sm' && 'px-3 py-1.5 text-xs',
          size === 'md' && 'px-4 py-2 text-sm',
          size === 'lg' && 'px-5 py-2.5 text-sm font-semibold',
          variant === 'primary' &&
          'bg-[#0b1b3a] text-white hover:bg-[#132955] dark:bg-sky-600 dark:hover:bg-sky-500 shadow-xs',
          variant === 'sky' && 'bg-sky-500 text-white hover:bg-sky-600 shadow-xs',
          variant === 'secondary' &&
          'bg-slate-100 text-slate-800 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700',
          variant === 'outline' &&
          'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800',
          variant === 'ghost' &&
          'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white',
          variant === 'danger' && 'bg-rose-600 text-white hover:bg-rose-700 shadow-xs',
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export type BadgeVariant =
  | 'default'
  | 'navy'
  | 'blue'
  | 'sky'
  | 'orange'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'purple'
  | 'slate';

export function Badge({
  children,
  variant = 'default',
  className,
}: {
  children: React.ReactNode;
  variant?: BadgeVariant;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-tight whitespace-nowrap',
        variant === 'default' && 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
        variant === 'navy' && 'bg-[#0b1b3a]/10 text-[#0b1b3a] dark:bg-sky-500/20 dark:text-sky-300',
        variant === 'blue' && 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300',
        variant === 'sky' && 'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300',
        variant === 'orange' && 'bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300',
        variant === 'emerald' && 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
        variant === 'amber' && 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
        variant === 'rose' && 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
        variant === 'purple' && 'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
        variant === 'slate' && 'bg-slate-200/80 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
        className
      )}
    >
      {children}
    </span>
  );
}

/**
 * Consistent color tag for the 3 lists across the entire CRM:
 * - IATA = Blue
 * - Non-IATA = Orange
 * - Cargo = Green (emerald)
 */
export function ListBadge({ list, className }: { list: AgentList; className?: string }) {
  const variant: BadgeVariant =
    list === 'IATA' ? 'blue' : list === 'NON_IATA' ? 'orange' : 'emerald';
  return (
    <Badge variant={variant} className={className}>
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          list === 'IATA' && 'bg-blue-600 dark:bg-blue-400',
          list === 'NON_IATA' && 'bg-orange-500 dark:bg-orange-400',
          list === 'CARGO' && 'bg-emerald-600 dark:bg-emerald-400'
        )}
      />
      {LIST_LABELS[list]}
    </Badge>
  );
}

/**
 * Pool badge for the 2 recipient pools:
 * - PASSENGER (IATA + Non-IATA combined) = Blue/Sky
 * - CARGO = Emerald
 */
export function PoolBadge({ pool, className }: { pool: RecipientPool; className?: string }) {
  return (
    <Badge variant={pool === 'CARGO' ? 'emerald' : 'sky'} className={className}>
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          pool === 'CARGO' ? 'bg-emerald-600 dark:bg-emerald-400' : 'bg-sky-600 dark:bg-sky-400'
        )}
      />
      {POOL_SHORT_LABELS[pool]} Pool
    </Badge>
  );
}

/**
 * Displays Final_Status cleanly:
 * - Active -> Green
 * - Doubtful -> Amber "Verify" tag (excluded from posts by default)
 * - Dead / No Email -> Slate Archived tag (never sent)
 */
export function FinalStatusBadge({ status }: { status: FinalStatus }) {
  if (status === 'Active') return <Badge variant="emerald">Active</Badge>;
  if (status === 'Doubtful') return <Badge variant="amber">Verify (Doubtful)</Badge>;
  return <Badge variant="slate">Archived · {status}</Badge>;
}

/**
 * Airline brand chip shown on every post card, Delivery Matrix column header, and Post Feed item.
 */
export function AirlineChip({
  name,
  code,
  color = '#c026d3',
  logoUrl,
  compact = false,
  className,
}: {
  name: string;
  code?: string;
  color?: string;
  logoUrl?: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full font-bold whitespace-nowrap border',
        compact ? 'px-1.5 py-0 text-[9px]' : 'px-2 py-0.5 text-[10px]',
        className
      )}
      style={{
        backgroundColor: `${color}18`,
        borderColor: `${color}45`,
        color,
      }}
      title={code ? `${name} (${code})` : name}
    >
      {logoUrl ? (
        <img src={logoUrl} alt={name} className="h-3 w-3 rounded-full object-contain" />
      ) : (
        <span
          className="inline-flex h-2 w-2 rounded-full shrink-0"
          style={{ backgroundColor: color }}
        />
      )}
      {compact ? (code || name.slice(0, 3).toUpperCase()) : name}
      {!compact && code && <span className="opacity-70 font-mono">({code})</span>}
    </span>
  );
}

/**
 * Compact owner avatar / initials badge (e.g. Q for Qurban, S for Subhan).
 */
export function OwnerAvatar({
  name,
  desk,
  size = 'sm',
}: {
  name?: string;
  desk?: 'PASSENGER' | 'CARGO' | 'BOTH' | null;
  size?: 'xs' | 'sm';
}) {
  const clean = (name || 'Staff').trim();
  const initials = clean
    .split(/\s+/)
    .map((s) => s[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      title={`${clean}${desk ? ` · ${desk} Desk` : ''}`}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-extrabold text-white',
        size === 'xs' ? 'h-4 w-4 text-[8px]' : 'h-5 w-5 text-[9px]',
        desk === 'CARGO' ? 'bg-emerald-600' : 'bg-fuchsia-600'
      )}
    >
      {initials || 'ST'}
    </span>
  );
}

export function Input({
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500',
        className
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  widthClass = 'max-w-2xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  widthClass?: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="no-print fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-[2px]">
      <div className="flex-1" onClick={onClose} />
      <div
        className={cn(
          'flex h-full w-full flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-950',
          widthClass
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-slate-900 dark:text-slate-100">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6">{children}</div>
      </div>
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div
        className={cn(
          'flex max-h-[90vh] w-full flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900',
          maxWidth
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">{title}</h3>
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  actions?: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400">
        {icon}
      </div>
      <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-slate-100">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">{description}</p>
      {actions && <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{actions}</div>}
    </Card>
  );
}
