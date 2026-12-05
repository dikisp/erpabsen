import { cn } from '@/utils/cn';

export interface Segment {
  name: string;
  value: number;
  color: string;
}

/** Grafik batang bertumpuk (HTML/CSS, responsif). */
export function StackedBars({ data, height = 190, unit = '' }: { data: { label: string; sub?: string; segments: Segment[] }[]; height?: number; unit?: string }) {
  const max = Math.max(1, ...data.map((d) => d.segments.reduce((s, x) => s + x.value, 0)));
  return (
    <div>
      <div className="flex items-end gap-2 sm:gap-3" style={{ height }}>
        {data.map((d) => {
          const total = d.segments.reduce((s, x) => s + x.value, 0);
          return (
            <div key={d.label} className="group flex h-full flex-1 flex-col items-center justify-end">
              <span className="mb-1 text-[11px] font-semibold text-slate-600">{total || ''}</span>
              <div className="flex w-full max-w-[44px] flex-col-reverse overflow-hidden rounded-t-md bg-slate-100" style={{ height: `${(total / max) * 100}%`, minHeight: total ? 4 : 2 }} title={d.segments.map((s) => `${s.name}: ${s.value}${unit}`).join('\n')}>
                {d.segments.filter((s) => s.value > 0).map((s) => (
                  <div key={s.name} style={{ height: `${(s.value / total) * 100}%`, background: s.color }} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex gap-2 sm:gap-3">
        {data.map((d) => (
          <div key={d.label} className="flex-1 text-center">
            <p className="text-xs font-medium text-slate-700">{d.label}</p>
            {d.sub && <p className="text-[10px] text-slate-400">{d.sub}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
      {items.map((i) => (
        <span key={i.name} className="flex items-center gap-1.5 text-xs text-slate-600">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} /> {i.name}
        </span>
      ))}
    </div>
  );
}

/** Batang tunggal dengan label nilai (biaya tenaga kerja). */
export function ValueBars({ data, height = 190, format }: { data: { label: string; sub?: string; value: number; highlight?: boolean }[]; height?: number; format: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div>
      <div className="flex items-end gap-2 sm:gap-3" style={{ height }}>
        {data.map((d) => (
          <div key={d.label} className="flex h-full flex-1 flex-col items-center justify-end" title={format(d.value)}>
            <span className="mb-1 text-[10px] font-semibold text-slate-600 sm:text-[11px]">{d.value ? format(d.value) : '—'}</span>
            <div className={cn('w-full max-w-[44px] rounded-t-md', d.highlight ? 'bg-kraft-500' : 'bg-navy-800')} style={{ height: `${(d.value / max) * 100}%`, minHeight: d.value ? 4 : 2, opacity: d.value ? 1 : 0.15 }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2 sm:gap-3">
        {data.map((d) => (
          <div key={d.label} className="flex-1 text-center">
            <p className="text-xs font-medium text-slate-700">{d.label}</p>
            {d.sub && <p className="text-[10px] text-slate-400">{d.sub}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function Donut({ segments, size = 130, center }: { segments: Segment[]; size?: number; center?: { value: string; label: string } }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const r = 46;
  const c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 120 120" className="-rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#f1f5f9" strokeWidth="14" />
        {total > 0 &&
          segments.filter((s) => s.value > 0).map((s) => {
            const len = (s.value / total) * c;
            const el = <circle key={s.name} cx="60" cy="60" r={r} fill="none" stroke={s.color} strokeWidth="14" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-acc} />;
            acc += len;
            return el;
          })}
      </svg>
      {center && (
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-semibold text-slate-900">{center.value}</span>
          <span className="text-[10px] uppercase tracking-wide text-slate-500">{center.label}</span>
        </div>
      )}
    </div>
  );
}
