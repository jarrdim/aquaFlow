import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { SweetAlertToast } from "../components/SweetAlertToast";

type Row = Record<string, any>;

type DashboardData = {
  arrears?: Row;
  billing?: Row;
  customers?: Row;
  meters?: Row;
  notifications?: Row;
  payments?: Row;
  readings?: Row;
};

type ChartItem = {
  color: string;
  label: string;
  value: number;
};

const palette = ["#0284c7", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#64748b", "#06b6d4"];

function number(value: unknown) {
  return Number(value ?? 0);
}

function compact(value: unknown) {
  return number(value).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function water(value: unknown) {
  return `${number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })} m³`;
}

function money(value: unknown) {
  return `KSh ${number(value).toLocaleString(undefined, {
    maximumFractionDigits: 0,
  })}`;
}

function pretty(value: string) {
  return value.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function Card({ title, subtitle, action, children, className = "" }: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <h2 className="font-semibold text-slate-900">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function ChartFilter({ value, label, options, onChange, disabled = false }: {
  value: string;
  label: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="relative inline-flex items-center">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 max-w-[280px] appearance-none rounded-lg border border-slate-200 bg-slate-50 py-1 pl-2.5 pr-7 text-xs font-semibold text-slate-600 outline-none transition hover:border-sky-300 focus:border-sky-500 focus:ring-2 focus:ring-sky-100 disabled:cursor-wait disabled:opacity-60"
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <svg className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-slate-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z" clipRule="evenodd" />
      </svg>
    </label>
  );
}

function Kpi({ label, value, detail, tone, icon }: {
  label: string;
  value: ReactNode;
  detail: string;
  tone: string;
  icon: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</div>
          <div className="mt-2 whitespace-nowrap text-2xl font-bold leading-tight text-slate-900 2xl:text-lg">{value}</div>
          <div className="mt-1 whitespace-nowrap text-xs text-slate-500 2xl:text-[11px]">{detail}</div>
        </div>
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>{icon}</span>
      </div>
    </div>
  );
}

function MiniIcon({ path }: { path: string }) {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      <path d={path} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function DonutChart({ items, centerLabel, centerValue, format = compact }: {
  items: ChartItem[];
  centerLabel: string;
  centerValue: string;
  format?: (value: number) => string;
}) {
  const positive = items.filter((item) => item.value > 0);
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  const segments = positive.map((item) => {
    const start = offset;
    offset += total ? (item.value / total) * 100 : 0;
    return `${item.color} ${start}% ${offset}%`;
  });

  return (
    <div className="grid items-center gap-6 sm:grid-cols-[180px_1fr]">
      <div className="relative mx-auto h-44 w-44 rounded-full" style={{ background: total ? `conic-gradient(${segments.join(",")})` : "#e2e8f0" }}>
        <div className="absolute inset-7 flex flex-col items-center justify-center rounded-full bg-white text-center shadow-inner">
          <strong className="text-2xl text-slate-900">{centerValue}</strong>
          <span className="mt-0.5 text-[11px] text-slate-500">{centerLabel}</span>
        </div>
      </div>
      <div className="space-y-2.5">
        {items.map((item) => (
          <div key={item.label} className="flex items-center justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2 text-slate-600">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
              <span className="truncate">{item.label}</span>
            </span>
            <strong className="text-slate-800">{format(item.value)}</strong>
          </div>
        ))}
        {!items.length && <p className="py-5 text-center text-sm text-slate-400">No distribution data available.</p>}
      </div>
    </div>
  );
}

function HorizontalBars({ items, format = compact }: {
  items: ChartItem[];
  format?: (value: number) => string;
}) {
  const maximum = Math.max(...items.map((item) => item.value), 1);
  return (
    <div className="space-y-4">
      {items.map((item) => (
        <div key={item.label}>
          <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
            <span className="truncate text-slate-600">{item.label}</span>
            <strong className="whitespace-nowrap text-slate-800">{format(item.value)}</strong>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full transition-all duration-500" style={{ width: `${Math.max(item.value ? 2 : 0, (item.value / maximum) * 100)}%`, backgroundColor: item.color }} />
          </div>
        </div>
      ))}
      {!items.length && <p className="py-8 text-center text-sm text-slate-400">No chart data available.</p>}
    </div>
  );
}

function ColumnChart({ items }: { items: ChartItem[] }) {
  const maximum = Math.max(...items.map((item) => item.value), 1);
  return (
    <div className="flex h-56 items-end gap-3 border-b border-slate-200 px-2 pt-8">
      {items.map((item) => (
        <div key={item.label} className="group flex h-full min-w-0 flex-1 flex-col justify-end text-center">
          <span className="mb-2 text-xs font-semibold text-slate-700">{compact(item.value)}</span>
          <div
            className="mx-auto w-full max-w-16 rounded-t-lg transition-all duration-500 group-hover:opacity-80"
            style={{ height: `${Math.max(item.value ? 8 : 2, (item.value / maximum) * 145)}px`, backgroundColor: item.color }}
            title={`${item.label}: ${item.value.toLocaleString()}`}
          />
          <span className="mt-2 truncate text-[11px] text-slate-500" title={item.label}>{item.label}</span>
        </div>
      ))}
      {!items.length && <p className="m-auto text-sm text-slate-400">No collection channel data.</p>}
    </div>
  );
}

function CollectionTrend({ rows, allTimeTotal, allTimePayments, collectionStartDate, range, onRangeChange, filtering }: {
  rows: Row[];
  allTimeTotal: number;
  allTimePayments: number;
  collectionStartDate?: string;
  range: string;
  onRangeChange: (value: string) => void;
  filtering: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const chartContentWidth = Math.max(900, 110 + Math.max(0, rows.length - 1) * 34);
  const height = 280;
  const left = width < 520 ? 52 : 70;
  const right = 22;
  const top = 22;
  const bottom = 42;

  useEffect(() => {
    const element = chartRef.current;
    if (!element) return;
    const updateWidth = () => setWidth(Math.max(300, Math.floor(element.clientWidth)));
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, [rows.length]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const scroller = scrollRef.current;
      if (scroller) scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
    });
    return () => cancelAnimationFrame(frame);
  }, [rows.length]);

  const maximumValue = Math.max(1, ...rows.map((row) => number(row.amount)));
  const magnitude = 10 ** Math.floor(Math.log10(maximumValue));
  const step = magnitude / (maximumValue / magnitude >= 5 ? 1 : 2);
  const maximum = Math.ceil(maximumValue / step) * step;
  const plotHeight = height - top - bottom;
  const plotWidth = width - left - right;
  const points: Array<Row & { x: number; y: number }> = rows.map((row, index) => ({
    ...row,
    x: rows.length === 1 ? left + plotWidth / 2 : left + (index / (rows.length - 1)) * plotWidth,
    y: top + (1 - number(row.amount) / maximum) * plotHeight,
  }));
  const polyline = points.map((point) => `${point.x},${point.y}`).join(" ");
  const area = points.length
    ? `M ${points[0].x} ${height - bottom} L ${points.map((point) => `${point.x} ${point.y}`).join(" L ")} L ${points[points.length - 1].x} ${height - bottom} Z`
    : "";
  const total = rows.reduce((sum, row) => sum + number(row.amount), 0);
  const payments = rows.reduce((sum, row) => sum + number(row.count), 0);
  const labelStride = width < 600 ? Math.max(1, Math.ceil(rows.length / 7)) : width < 1000 ? 2 : 1;
  const active = activeIndex === null ? null : points[activeIndex];
  const tooltipWidth = 205;
  const tooltipHeight = 66;
  const tooltipX = active
    ? Math.min(width - tooltipWidth - 8, Math.max(8, active.x - tooltipWidth / 2))
    : 0;
  const tooltipY = active
    ? active.y - tooltipHeight - 14 < 6
      ? Math.min(height - bottom - tooltipHeight - 6, active.y + 14)
      : active.y - tooltipHeight - 14
    : 0;
  const compactMoney = (value: number) => new Intl.NumberFormat("en-KE", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
  const dayLabel = (value: unknown) => new Date(`${String(value)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
  const periodLabel = rows.length
    ? `${dayLabel(rows[0].date)}–${dayLabel(rows[rows.length - 1].date)}`
    : "the selected period";
  const collectionStartLabel = collectionStartDate
    ? new Date(collectionStartDate).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      })
    : "the first recorded payment";

  return (
    <Card
      title="Collection trend"
      subtitle={`All posted income by value date for every day from ${periodLabel}`}
      action={(
        <div className="flex items-center gap-3">
          {filtering && <span className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-200 border-t-emerald-700" aria-label="Loading collection history" />}
          <ChartFilter
            value={range}
            label="Collection trend period"
            options={[{ value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "ALL", label: "All available" }]}
            onChange={onRangeChange}
            disabled={filtering}
          />
          <Link to="/payments/reports/daily" className="text-xs font-semibold text-aqua-700">Collection report</Link>
        </div>
      )}
    >
      <div className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-2">
        <div><span className="text-xs text-slate-500">Total since start</span><strong className="ml-2 text-lg text-emerald-700">{money(allTimeTotal)}</strong></div>
        <div><span className="text-xs text-slate-500">All-time payments</span><strong className="ml-2 text-lg text-slate-900">{allTimePayments.toLocaleString()}</strong><span className="ml-1 text-xs text-slate-400">since {collectionStartLabel}</span></div>
        <div><span className="text-xs text-slate-500">Trend-period total</span><strong className="ml-2 text-lg text-slate-900">{money(total)}</strong></div>
        <div><span className="text-xs text-slate-500">Period payments</span><strong className="ml-2 text-lg text-slate-900">{payments.toLocaleString()}</strong></div>
      </div>
      <div className="w-full overflow-hidden rounded-xl border border-emerald-100 bg-gradient-to-b from-emerald-50/70 to-white">
        {points.length ? (
          <div
            ref={scrollRef}
            className="w-full overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-gutter:stable]"
            aria-label="Collection trend timeline. Showing the latest dates; scroll horizontally for earlier dates."
          >
            <div ref={chartRef} style={{ width: chartContentWidth }}>
              <svg viewBox={`0 0 ${width} ${height}`} className="block h-[280px] w-full" role="img" aria-label="Daily collection trend for all days in the current month" onMouseLeave={() => setActiveIndex(null)}>
            <defs>
              <linearGradient id="dashboard-collection-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {[1, 0.75, 0.5, 0.25, 0].map((ratio) => {
              const y = top + (1 - ratio) * plotHeight;
              return (
                <g key={ratio}>
                  <line x1={left} x2={width - right} y1={y} y2={y} stroke="#cbd5e1" strokeDasharray={ratio ? "4 6" : undefined} opacity="0.65" />
                  <text x={left - 9} y={y + 4} textAnchor="end" className="fill-slate-400 text-[10px]">{ratio ? compactMoney(maximum * ratio) : "0"}</text>
                </g>
              );
            })}
            <path d={area} fill="url(#dashboard-collection-area)" />
            {points.length > 1 && <polyline points={polyline} fill="none" stroke="#059669" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
            {points.map((point, index) => {
              const start = index === 0 ? left : (points[index - 1].x + point.x) / 2;
              const end = index === points.length - 1 ? width - right : (point.x + points[index + 1].x) / 2;
              return (
                <g key={String(point.date)}>
                  <rect x={start} y={top} width={Math.max(1, end - start)} height={plotHeight} fill="transparent" className="cursor-crosshair" onMouseEnter={() => setActiveIndex(index)} />
                  <circle cx={point.x} cy={point.y} r={activeIndex === index ? 6 : 3.5} fill="white" stroke="#059669" strokeWidth={activeIndex === index ? 3 : 2} className="pointer-events-none" />
                  {(index % 2 === 0 || index === points.length - 1) && (
                    <text
                      x={point.x}
                      y={Math.max(top + 10, point.y - 10)}
                      textAnchor="middle"
                      className="pointer-events-none fill-emerald-800 text-[9px] font-semibold"
                    >
                      {compactMoney(number(point.amount))}
                    </text>
                  )}
                  {(index % labelStride === 0 || index === points.length - 1) && <text x={point.x} y={height - 15} textAnchor="middle" className="fill-slate-500 text-[10px]">{dayLabel(point.date)}</text>}
                </g>
              );
            })}
            {active && (
              <g transform={`translate(${tooltipX} ${tooltipY})`} className="pointer-events-none" aria-hidden="true">
                <rect width={tooltipWidth} height={tooltipHeight} rx="10" fill="#0f172a" opacity="0.96" />
                <text x="12" y="21" fill="#cbd5e1" fontSize="11" fontWeight="600">{dayLabel(active.date)}</text>
                <text x="12" y="43" fill="white" fontSize="15" fontWeight="700">{money(active.amount)}</text>
                <text x="12" y="58" fill="#a7f3d0" fontSize="10" fontWeight="600">
                  {number(active.count).toLocaleString()} payment{number(active.count) === 1 ? "" : "s"}
                </text>
              </g>
            )}
              </svg>
            </div>
          </div>
        ) : (
          <div className="grid h-[280px] place-items-center text-sm text-slate-400">No collection data is available.</div>
        )}
      </div>
    </Card>
  );
}

function MonthlyConsumptionComparison({ rows }: { rows: Row[] }) {
  const maximum = Math.max(1, ...rows.map((row) => number(row.total)));
  const periodLabel = (row: Row) => {
    const date = row.endDate ? new Date(row.endDate) : null;
    return date && !Number.isNaN(date.getTime())
      ? date.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
      : String(row.cycleName ?? "Period");
  };

  if (!rows.length) {
    return <div className="grid min-h-52 place-items-center rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-400">No approved consumption history is available.</div>;
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70" role="img" aria-label="Monthly approved water consumption comparison">
      <div className="grid grid-cols-[minmax(120px,1fr)_auto] gap-3 border-b border-slate-200 bg-white px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
        <span>Monthly approved volume</span>
        <span>Consumption</span>
      </div>
      <div className="divide-y divide-slate-200">
        {rows.slice().reverse().map((row, index) => {
          const chronologicalIndex = rows.length - index - 1;
          const previous = chronologicalIndex > 0 ? rows[chronologicalIndex - 1] : null;
          const currentTotal = number(row.total);
          const previousTotal = number(previous?.total);
          const change = previous && previousTotal ? ((currentTotal - previousTotal) / previousTotal) * 100 : null;
          const barWidth = Math.max(currentTotal > 0 ? 1.5 : 0, (currentTotal / maximum) * 100);
          const changeLabel = change == null
            ? "First available period"
            : Math.abs(change) >= 10_000
              ? change > 0 ? "Significantly higher" : "Significantly lower"
              : `${change > 0 ? "+" : ""}${change.toLocaleString(undefined, { maximumFractionDigits: 1 })}% vs previous`;
          return (
            <div key={String(row.cycleId)} className="grid gap-3 bg-white/70 px-4 py-4 md:grid-cols-[145px_minmax(200px,1fr)_145px] md:items-center">
              <div>
                <strong className="block text-sm text-slate-900">{periodLabel(row)}</strong>
                <span className="mt-1 block text-xs text-slate-500">{number(row.readings).toLocaleString()} approved readings</span>
              </div>
              <div>
                <div className="h-4 overflow-hidden rounded-full bg-slate-200/80">
                  <div
                    className={`h-full rounded-full ${index === 0 ? "bg-gradient-to-r from-sky-500 to-cyan-400" : "bg-slate-400"}`}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500">Average {water(row.average)} per reading</span>
                  <span className={`rounded-full px-2 py-0.5 font-semibold ${change != null && change > 0 ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}>{changeLabel}</span>
                </div>
              </div>
              <div className="md:text-right">
                <strong className="text-lg text-slate-900">{water(currentTotal)}</strong>
                <span className="mt-0.5 block text-xs text-slate-500">Total approved use</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AreaConsumptionLeaderboard({ areas, total, totalAreas }: { areas: Row[]; total: number; totalAreas: number }) {
  if (!areas.length) {
    return <div className="grid min-h-44 place-items-center rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-400">No area consumption data is available.</div>;
  }
  const leader = areas[0];
  return (
    <div>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-sky-100 bg-sky-50 px-4 py-3">
          <span className="text-xs font-medium text-sky-700">Total approved volume</span>
          <strong className="mt-1 block text-xl text-slate-900">{water(total)}</strong>
        </div>
        <div className="rounded-xl border border-violet-100 bg-violet-50 px-4 py-3">
          <span className="text-xs font-medium text-violet-700">Areas with recorded use</span>
          <strong className="mt-1 block text-xl text-slate-900">{totalAreas.toLocaleString()}</strong>
        </div>
        <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3">
          <span className="text-xs font-medium text-emerald-700">Leading area</span>
          <strong className="mt-1 block truncate text-sm text-slate-900" title={String(leader.areaName)}>{leader.areaName}</strong>
          <span className="mt-0.5 block text-xs font-semibold text-emerald-700">{water(leader.total)}</span>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {areas.map((area, index) => {
          const share = total ? (number(area.total) / total) * 100 : 0;
          const isLeader = index === 0;
          return (
            <article key={String(area.areaId)} className={`relative overflow-hidden rounded-xl border p-4 ${isLeader ? "border-sky-300 bg-gradient-to-br from-sky-50 to-white shadow-sm" : "border-slate-200 bg-white"}`}>
              <div className="flex items-start justify-between gap-3">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${isLeader ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-600"}`}>{index + 1}</span>
                <span className="rounded-full bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">{share.toLocaleString(undefined, { maximumFractionDigits: 1 })}%</span>
              </div>
              <h3 className="mt-4 truncate text-sm font-semibold text-slate-900" title={String(area.areaName)}>{area.areaName}</h3>
              <strong className="mt-1 block text-xl text-slate-900">{water(area.total)}</strong>
              <div className="mt-3 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
                <span className="block">{number(area.readings).toLocaleString()} approved readings</span>
                <span className="block">Average {water(area.average)}</span>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function ProgressRow({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const percent = total ? Math.min(100, Math.round((value / total) * 1000) / 10) : 0;
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-sm">
        <span className="text-slate-600">{label}</span>
        <strong className="text-slate-800">{value.toLocaleString()} <span className="font-normal text-slate-400">({percent}%)</span></strong>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function Skeleton() {
  return <div className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white p-4"><div className="h-4 w-28 rounded bg-slate-100" /><div className="mt-4 h-8 w-40 rounded bg-slate-100" /><div className="mt-4 h-3 w-full rounded bg-slate-100" /></div>;
}

export default function OperationalDashboard() {
  const [data, setData] = useState<DashboardData>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<Date>();
  const [collectionRange, setCollectionRange] = useState("ALL");
  const [consumptionPeriods, setConsumptionPeriods] = useState("6");
  const [readingMethod, setReadingMethod] = useState("ALL");
  const [areaLimit, setAreaLimit] = useState("5");
  const [periodGroups, setPeriodGroups] = useState<Row[]>([]);
  const [periodGroupId, setPeriodGroupId] = useState("");
  const [consumptionRefreshing, setConsumptionRefreshing] = useState(false);
  const [collectionFiltering, setCollectionFiltering] = useState(false);

  const load = useCallback(async (readingGroupId = "", collectionFrom = "", allCollections = false) => {
    setRefreshing(true);
    setError("");
    const keys: (keyof DashboardData)[] = ["customers", "meters", "readings", "billing", "payments", "arrears", "notifications"];
    const requests = [
      api.listCustomers("", 1),
      api.meterDashboard(),
      api.readingDashboard(readingGroupId ? { billingPeriodGroupId: readingGroupId } : {}),
      api.billingDashboard(),
      api.paymentDashboard(collectionFrom, "", allCollections),
      api.arrearsDashboard(),
      api.notificationDashboard(),
    ].map((request, index) => request.then((value: Row) => {
      // Render each dashboard source as soon as it arrives. A slow debt or
      // revenue query must not hold back customer, meter and billing cards.
      setData((current) => ({ ...current, [keys[index]]: value }));
      setLoading(false);
      return value;
    }));
    const periodGroupsRequest = api.listReadingPeriodGroups().then((value: Row[]) => {
      setPeriodGroups(Array.isArray(value) ? value : []);
      return value;
    });
    const results = await Promise.allSettled([...requests, periodGroupsRequest]);
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed) setError(`${failed} dashboard data source${failed === 1 ? " is" : "s are"} temporarily unavailable. Available charts are still shown.`);
    setUpdatedAt(new Date());
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    load("", "", true);
  }, [load]);

  const changePeriodGroup = useCallback(async (value: string) => {
    setPeriodGroupId(value);
    setConsumptionRefreshing(true);
    setError("");
    try {
      const readings = await api.readingDashboard(value ? { billingPeriodGroupId: value } : {});
      setData((current) => ({ ...current, readings }));
      setUpdatedAt(new Date());
    } catch (requestError: any) {
      setError(requestError?.message ?? "Consumption data could not be filtered by period group.");
    } finally {
      setConsumptionRefreshing(false);
    }
  }, []);

  const changeCollectionRange = useCallback(async (value: string) => {
    setCollectionRange(value);
    if (value !== "ALL") return;
    const startDate = data.payments?.collectionStartDate
      ? String(data.payments.collectionStartDate).slice(0, 10)
      : "";
    const loadedStart = data.payments?.dailyCollections?.[0]?.date
      ? String(data.payments.dailyCollections[0].date).slice(0, 10)
      : "";
    if (!startDate || loadedStart <= startDate) return;
    setCollectionFiltering(true);
    setError("");
    try {
      const payments = await api.paymentDashboard(startDate);
      setData((current) => ({ ...current, payments }));
      setUpdatedAt(new Date());
    } catch (requestError: any) {
      setCollectionRange("30");
      setError(requestError?.message ?? "The complete collection history could not be loaded.");
    } finally {
      setCollectionFiltering(false);
    }
  }, [data.payments]);

  const meterItems = useMemo(() => Object.entries(data.meters?.status ?? {}).map(([label, value], index) => ({
    label: pretty(label), value: number(value), color: palette[index % palette.length],
  })), [data.meters]);

  const arrearsItems = useMemo(() => {
    const labels: Record<string, string> = { "0_30": "0–30 days", "31_60": "31–60 days", "61_90": "61–90 days", "91_120": "91–120 days", "120_PLUS": "Over 120 days" };
    return Object.entries(data.arrears?.buckets ?? {}).map(([label, value], index) => ({
      label: labels[label] ?? pretty(label), value: number(value), color: palette[[1, 0, 2, 3, 4][index] ?? index],
    }));
  }, [data.arrears]);

  const channelItems = useMemo(() => Object.entries(data.payments?.channels ?? {}).map(([label, value], index) => ({
    label, value: number(value), color: palette[index % palette.length],
  })), [data.payments]);

  const notificationItems = useMemo(() => [
    { label: "Delivered", value: number(data.notifications?.delivered), color: "#10b981" },
    { label: "Sent", value: number(data.notifications?.sent), color: "#0284c7" },
    { label: "Queued", value: number(data.notifications?.queued), color: "#f59e0b" },
    { label: "Failed", value: number(data.notifications?.failed), color: "#ef4444" },
  ], [data.notifications]);

  const allConsumptionTypeItems = useMemo(() => Object.entries(data.readings?.consumption?.byType ?? {}).map(([label, value], index) => ({
    method: label,
    label: `${pretty(label)} readings`,
    value: number(value),
    color: ["#0284c7", "#8b5cf6", "#10b981", "#f59e0b"][index % 4],
  })), [data.readings]);
  const consumptionTypeItems = useMemo(() => readingMethod === "ALL"
    ? allConsumptionTypeItems
    : allConsumptionTypeItems.filter((item) => item.method === readingMethod), [allConsumptionTypeItems, readingMethod]);
  const selectedConsumptionTotal = consumptionTypeItems.reduce((sum, item) => sum + item.value, 0);
  const selectedApprovedReadings = readingMethod === "ALL"
    ? number(data.readings?.consumption?.approvedReadings)
    : number(data.readings?.consumption?.countByType?.[readingMethod]);
  const selectedZeroReadings = readingMethod === "ALL"
    ? number(data.readings?.consumption?.zeroReadings)
    : number(data.readings?.consumption?.zeroCountByType?.[readingMethod]);
  const collectionRows = useMemo(() => {
    const rows = data.payments?.dailyCollections ?? [];
    return collectionRange === "ALL" ? rows : rows.slice(-Number(collectionRange));
  }, [collectionRange, data.payments]);
  const consumptionTrendRows = useMemo(() => {
    const rows = data.readings?.consumption?.trend ?? [];
    return rows.slice(-Number(consumptionPeriods));
  }, [consumptionPeriods, data.readings]);
  const allAreaRows = useMemo(() => (data.readings?.consumption?.byArea ?? []).map((area: Row) => ({
    ...area,
    areaName: String(area.areaName ?? "Unassigned area"),
    total: number(area.total),
    readings: number(area.readings),
    average: number(area.average),
  })), [data.readings]);
  const areaRows = useMemo(() => areaLimit === "ALL" ? allAreaRows : allAreaRows.slice(0, Number(areaLimit)), [allAreaRows, areaLimit]);

  const financialItems = [
    { label: "Current cycle billing", value: number(data.billing?.totalBilling), color: "#0284c7" },
    { label: "Collections this month", value: number(data.payments?.total), color: "#10b981" },
    { label: "Outstanding arrears", value: number(data.arrears?.totalArrears), color: "#ef4444" },
  ];
  const generated = number(data.billing?.billsGenerated);

  return (
    <div className="mx-auto max-w-[1600px] p-4 lg:px-6 lg:py-5">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 lg:text-[26px]">Operations dashboard</h1>
          <p className="mt-1 text-[15px] text-slate-500">A live visual overview of customers, field operations, billing, revenue and debt</p>
          {updatedAt && <p className="mt-1 text-xs text-slate-400">Updated {updatedAt.toLocaleString()}</p>}
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => load(
            periodGroupId,
            collectionRange === "ALL" && data.payments?.collectionStartDate
              ? String(data.payments.collectionStartDate).slice(0, 10)
              : "",
          )}
          className="inline-flex items-center rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
        >
          {refreshing && <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          Refresh dashboard
        </button>
      </div>

      <SweetAlertToast message={error} type="warning" />

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} />)}</div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            <Kpi label="Customers" value={compact(data.customers?.total)} detail="Registered customer records" tone="bg-violet-50 text-violet-700" icon={<MiniIcon path="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M20 8v6m3-3h-6" />} />
            <Kpi label="Meters" value={compact(data.meters?.total)} detail={`${compact(data.meters?.status?.ACTIVE)} active installations`} tone="bg-cyan-50 text-cyan-700" icon={<MiniIcon path="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 4v2m-5.7.3 1.5 1.5M5 14H3m18 0h-2m-1.3-5.7-1.5 1.5M12 14l3-3" />} />
            <Kpi label="Reading completion" value={`${number(data.readings?.completionPercent).toLocaleString()}%`} detail={`${compact(data.readings?.captured)} of ${compact(data.readings?.totalMeters)} meters captured`} tone="bg-sky-50 text-sky-700" icon={<MiniIcon path="M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h5" />} />
            <Kpi label="Current billing" value={money(data.billing?.totalBilling)} detail={`${compact(generated)} bills generated`} tone="bg-emerald-50 text-emerald-700" icon={<MiniIcon path="M6 2h9l4 4v16H6zM14 2v5h5M9 12h7m-7 4h7" />} />
            <Kpi label="Total collections" value={money(data.payments?.allTimeTotal)} detail={`${compact(data.payments?.allTimePayments)} posted payments since records began`} tone="bg-amber-50 text-amber-700" icon={<MiniIcon path="M3 6h18v13H3zM3 10h18m-5 5h2" />} />
            <Kpi label="Total arrears" value={money(data.arrears?.totalArrears)} detail={`${compact(data.arrears?.customersInArrears)} customer accounts`} tone="bg-red-50 text-red-700" icon={<MiniIcon path="M12 8v5m0 4h.01M10.3 3.7 2.2 18a2 2 0 0 0 1.8 3h16a2 2 0 0 0 1.8-3L13.7 3.7a2 2 0 0 0-3.4 0Z" />} />
          </div>

          <div className="mt-4">
            <CollectionTrend
              rows={collectionRows}
              allTimeTotal={number(data.payments?.allTimeTotal)}
              allTimePayments={number(data.payments?.allTimePayments)}
              collectionStartDate={data.payments?.collectionStartDate}
              range={collectionRange}
              onRangeChange={changeCollectionRange}
              filtering={collectionFiltering}
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Consumption analytics</h2>
              <p className="text-xs text-slate-500">The selected period group applies to consumption totals, methods and areas.</p>
            </div>
            <div className="flex items-center gap-2">
              {consumptionRefreshing && <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-200 border-t-sky-700" aria-label="Loading consumption data" />}
              <ChartFilter
                value={periodGroupId}
                label="Billing period group"
                options={[
                  { value: "", label: "All period groups" },
                  ...periodGroups.map((group) => ({
                    value: String(group.billingPeriodGroupId),
                    label: `${group.groupCode} · ${group.groupName}`,
                  })),
                ]}
                onChange={changePeriodGroup}
                disabled={consumptionRefreshing}
              />
            </div>
          </div>

          <div className="mt-3 grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,0.85fr)]">
            <Card
              title="Water consumption"
              subtitle={`Approved monthly usage${data.readings?.consumption?.periodLabel ? ` · Latest period: ${data.readings.consumption.periodLabel}` : ""}`}
              action={(
                <div className="flex items-center gap-3">
                  <ChartFilter
                    value={consumptionPeriods}
                    label="Consumption trend period"
                    options={[{ value: "3", label: "Last 3 months" }, { value: "6", label: "Last 6 months" }, { value: "12", label: "Last 12 months" }]}
                    onChange={setConsumptionPeriods}
                  />
                  <Link to="/readings" className="text-xs font-semibold text-aqua-700">View readings</Link>
                </div>
              )}
            >
              <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl bg-sky-50 p-3.5">
                  <span className="text-xs font-medium text-sky-700">Latest-period use</span>
                  <strong className="mt-1 block text-xl text-slate-900">{water(data.readings?.consumption?.total)}</strong>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3.5">
                  <span className="text-xs font-medium text-emerald-700">Average per meter</span>
                  <strong className="mt-1 block text-xl text-slate-900">{water(data.readings?.consumption?.average)}</strong>
                </div>
                <div className="rounded-xl bg-violet-50 p-3.5">
                  <span className="text-xs font-medium text-violet-700">Highest usage</span>
                  <strong className="mt-1 block text-xl text-slate-900">{water(data.readings?.consumption?.highest)}</strong>
                </div>
                <div className="rounded-xl bg-amber-50 p-3.5">
                  <span className="text-xs font-medium text-amber-700">Change vs previous</span>
                  <strong className={`mt-1 block text-xl ${number(data.readings?.consumption?.changeAmount) > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                    {data.readings?.consumption?.changeAmount == null
                      ? "Not available"
                      : `${number(data.readings.consumption.changeAmount) > 0 ? "+" : ""}${water(data.readings.consumption.changeAmount)}`}
                  </strong>
                </div>
              </div>
              <MonthlyConsumptionComparison rows={consumptionTrendRows} />
            </Card>

            <Card
              title="Consumption by reading method"
              subtitle={`Approved volume${data.readings?.consumption?.periodLabel ? ` · ${data.readings.consumption.periodLabel}` : " in the latest period"}`}
              action={(
                <ChartFilter
                  value={readingMethod}
                  label="Reading method"
                  options={[{ value: "ALL", label: "All methods" }, { value: "ACTUAL", label: "Actual" }, { value: "ESTIMATED", label: "Estimated" }, { value: "SMART", label: "Smart meter" }]}
                  onChange={setReadingMethod}
                />
              )}
            >
              <DonutChart
                items={consumptionTypeItems}
                centerLabel="Approved use"
                centerValue={water(selectedConsumptionTotal)}
                format={water}
              />
              <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm">
                <div>
                  <span className="block text-xs text-slate-500">Approved readings</span>
                  <strong className="text-sky-700">{compact(selectedApprovedReadings)}</strong>
                </div>
                <div>
                  <span className="block text-xs text-slate-500">Zero-use readings</span>
                  <strong className="text-amber-700">{compact(selectedZeroReadings)}</strong>
                </div>
              </div>
            </Card>
          </div>

          <Card
            title="Consumption by area"
            subtitle={`Approved water volume by customer property zone${data.readings?.consumption?.periodLabel ? ` · ${data.readings.consumption.periodLabel}` : ""}`}
            className="mt-4"
            action={(
              <ChartFilter
                value={areaLimit}
                label="Number of areas"
                options={[{ value: "5", label: "Top 5 areas" }, { value: "10", label: "Top 10 areas" }, { value: "ALL", label: "All areas" }]}
                onChange={setAreaLimit}
              />
            )}
          >
            <AreaConsumptionLeaderboard
              areas={areaRows}
              total={number(data.readings?.consumption?.total)}
              totalAreas={allAreaRows.length}
            />
          </Card>

          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            <Card title="Meter status distribution" subtitle="Installed inventory by current lifecycle state" action={<Link to="/meters" className="text-xs font-semibold text-aqua-700">Open meters →</Link>}>
              <DonutChart items={meterItems} centerLabel="Total meters" centerValue={compact(data.meters?.total)} />
            </Card>
            <Card title="Financial position" subtitle="Relative scale of billing, collections and outstanding debt" action={<Link to="/payments" className="text-xs font-semibold text-aqua-700">Revenue details →</Link>}>
              <HorizontalBars items={financialItems} format={money} />
              <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm">
                <div><span className="block text-xs text-slate-500">Unmatched payments</span><strong className="text-amber-700">{compact(data.payments?.unmatched)}</strong></div>
                <div><span className="block text-xs text-slate-500">Receipts issued</span><strong className="text-emerald-700">{compact(data.payments?.receipts)}</strong></div>
              </div>
            </Card>

            <Card title="Reading and billing workflow" subtitle="Progress through the current operational cycles" action={<Link to="/readings" className="text-xs font-semibold text-aqua-700">Reading details →</Link>}>
              <div className="space-y-5">
                <ProgressRow label="Readings captured" value={number(data.readings?.captured)} total={number(data.readings?.totalMeters)} color="#0284c7" />
                <ProgressRow label="Readings approved" value={number(data.readings?.approved)} total={number(data.readings?.captured)} color="#10b981" />
                <ProgressRow label="Bills approved / posted" value={number(data.billing?.approved)} total={generated} color="#8b5cf6" />
                <ProgressRow label="Bill notifications sent" value={number(data.billing?.notified)} total={generated} color="#f59e0b" />
              </div>
              <div className="mt-6 grid grid-cols-3 gap-2 text-center">
                {[["Unread", data.readings?.unread, "text-orange-600"], ["Exceptions", data.readings?.exceptions, "text-red-600"], ["Pending approval", data.readings?.pending, "text-amber-600"]].map(([label, value, color]) => (
                  <div key={String(label)} className="rounded-xl border border-slate-100 bg-slate-50 p-3"><strong className={`block text-xl ${color}`}>{compact(value)}</strong><span className="text-[11px] text-slate-500">{label}</span></div>
                ))}
              </div>
            </Card>

            <Card title="Arrears ageing" subtitle="Outstanding balance by age bucket" action={<Link to="/arrears/aging" className="text-xs font-semibold text-aqua-700">Ageing report →</Link>}>
              <HorizontalBars items={arrearsItems} format={money} />
            </Card>

            <Card title="Collections by channel" subtitle="Posted revenue for the current month" action={<Link to="/payments/reports/daily" className="text-xs font-semibold text-aqua-700">Collection report →</Link>}>
              <ColumnChart items={channelItems} />
            </Card>

            <Card title="Notification delivery" subtitle="Message delivery status across all customer communications" action={<Link to="/notifications" className="text-xs font-semibold text-aqua-700">Notification details →</Link>}>
              <DonutChart items={notificationItems} centerLabel="Notifications" centerValue={compact(data.notifications?.total)} />
            </Card>
          </div>

          <Card title="Operational flow" subtitle="Shortcuts follow the customer-to-cash process" className="mt-4">
            <div className="grid gap-2 md:grid-cols-5">
              {[
                ["1", "Customers", "/customers", "Customer and account setup"],
                ["2", "Meter readings", "/readings/worklist", "Capture and approve usage"],
                ["3", "Billing", "/billing/generate", "Generate and post bills"],
                ["4", "Collections", "/payments", "Receive and reconcile revenue"],
                ["5", "Debt recovery", "/arrears", "Manage outstanding balances"],
              ].map(([step, label, path, detail], index) => (
                <Link key={path} to={path} className="relative rounded-xl border border-slate-200 bg-slate-50 p-4 transition hover:border-sky-300 hover:bg-sky-50">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-aqua-700 text-sm font-bold text-white">{step}</span>
                  <strong className="mt-3 block text-sm text-slate-800">{label}</strong>
                  <span className="mt-1 block text-xs text-slate-500">{detail}</span>
                  {index < 4 && <span className="absolute -right-2 top-7 z-10 hidden text-slate-300 md:block">→</span>}
                </Link>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
