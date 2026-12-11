"use client";
import { cn } from "@/lib/utils";
export function PoolSelect({ pools, value, onChange, className, disabled, label = "Pool" }: {
  pools: string[]; value: string; onChange: (value: string) => void;
  className?: string; disabled?: boolean; label?: string;
}) {
  const existing = !!value && !pools.includes(value);
  return <select aria-label={label} value={value} disabled={disabled}
    onChange={event => onChange(event.target.value)}
    className={cn("h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm", className)}>
    <option value="">Select pool…</option>
    {existing && <option value={value}>{value} (existing)</option>}
    {pools.map(pool => <option key={pool} value={pool}>{pool}</option>)}
  </select>;
}
