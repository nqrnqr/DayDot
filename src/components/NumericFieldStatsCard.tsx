import { useId, useState } from 'react';
import type { ResolvedPalette } from '../constants/theme';
import {
  formatCleanNumber,
  formatSetsSummary,
  type FieldBucketDatum,
  type NumericFieldPeriodStats,
} from '../utils/stats';

interface NumericFieldStatsCardProps {
  stats: NumericFieldPeriodStats;
  color: ResolvedPalette;
}

/**
 * Per-field analytics card inspired by MarkTimes' calm hierarchy:
 * - Header: field name + active selection tooltip pill
 * - Minimalist 4-column metric row (no heavy boxed subcards)
 * - Chart:
 *   - For sets-enabled fields in daily views (week/month): monochromatic stacked-segment bar chart
 *     where each segment represents an individual set (bottom = 1st set, top = last set).
 *   - For regular number fields (and monthly year/all views): sleek SVG area-line trend chart.
 */
export function NumericFieldStatsCard({ stats, color }: NumericFieldStatsCardProps) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const gradId = useId();

  const { field, isSetMode, isDailyBuckets, buckets } = stats;
  const unit = field.unit || '';
  const activeBucket = buckets.find((b) => b.key === activeKey) ?? null;

  const useStackedBars = isSetMode && isDailyBuckets;
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  const hasAnyData = buckets.some((b) => b.total > 0);

  // Monochromatic palette for stacked set segments (1st set deepest -> subsequent sets lighter)
  const segmentColors = [
    color.solid,
    color.levels[2],
    color.levels[1],
    color.levels[0],
  ];

  const getSegmentColor = (setIndex: number) =>
    segmentColors[setIndex % segmentColors.length];

  const formatWithUnit = (val: number) =>
    `${formatCleanNumber(val)}${unit}`;

  const metrics: { label: string; value: string }[] = isSetMode
    ? [
        { label: '总计', value: formatWithUnit(stats.total) },
        { label: '次均', value: formatWithUnit(stats.sessionAvg) },
        { label: '组均', value: formatWithUnit(stats.setAvg) },
        { label: '总组数', value: `${stats.totalSets}组` },
      ]
    : [
        { label: '总计', value: formatWithUnit(stats.total) },
        { label: '平均值', value: formatWithUnit(stats.sessionAvg) },
        { label: '单次最高', value: formatWithUnit(stats.sessionMax) },
        { label: '次数', value: `${stats.recordCount}` },
      ];

  const renderTooltipText = (b: FieldBucketDatum) => {
    const setsDetail = isSetMode && isDailyBuckets ? formatSetsSummary(b.sets) : null;
    if (setsDetail) {
      return `${b.label} · ${formatCleanNumber(b.total)}${unit}（${setsDetail}）`;
    }
    return `${b.label} · ${formatCleanNumber(b.total)}${unit}`;
  };

  const dense = buckets.length > 15;

  // SVG area-line chart geometry (clean, scalable viewBox)
  const renderAreaLineChart = () => {
    if (buckets.length === 0) {
      return (
        <div className="flex h-36 items-center justify-center text-xs text-[var(--fg-muted)]">
          当前时间范围暂无记录
        </div>
      );
    }

    const svgW = 600;
    const svgH = 144;
    const padTop = 14;
    const padBottom = 10;
    const padX = 12;
    const plotW = svgW - padX * 2;
    const plotH = svgH - padTop - padBottom;
    const baseY = padTop + plotH;

    const stepX = buckets.length > 1 ? plotW / (buckets.length - 1) : 0;
    const points = buckets.map((b, i) => {
      const x = buckets.length > 1 ? padX + i * stepX : svgW / 2;
      const y = hasAnyData ? baseY - (b.total / maxTotal) * plotH : baseY;
      return { x, y, bucket: b };
    });

    const linePath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const areaPath =
      points.length > 1
        ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY} L ${points[0].x.toFixed(1)} ${baseY} Z`
        : '';

    return (
      <div>
        <div className="relative h-36 w-full">
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color.solid} stopOpacity="0.24" />
                <stop offset="100%" stopColor={color.solid} stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal subtle reference lines */}
            <line
              x1={padX}
              y1={padTop}
              x2={svgW - padX}
              y2={padTop}
              stroke="var(--border-color)"
              strokeDasharray="3 4"
              strokeWidth="1"
              opacity="0.7"
            />
            <line
              x1={padX}
              y1={padTop + plotH / 2}
              x2={svgW - padX}
              y2={padTop + plotH / 2}
              stroke="var(--border-color)"
              strokeDasharray="3 4"
              strokeWidth="1"
              opacity="0.7"
            />
            <line
              x1={padX}
              y1={baseY}
              x2={svgW - padX}
              y2={baseY}
              stroke="var(--border-color)"
              strokeWidth="1"
            />

            {/* Vertical reference guides aligned with tick labels */}
            {points.map((p) =>
              !dense || Boolean(p.bucket.shortLabel) ? (
                <line
                  key={`g-${p.bucket.key}`}
                  x1={p.x}
                  y1={padTop}
                  x2={p.x}
                  y2={baseY}
                  stroke="var(--border-color)"
                  strokeDasharray="3 4"
                  strokeWidth="1"
                  opacity="0.55"
                />
              ) : null,
            )}

            {/* Area fill & crisp line */}
            {areaPath && hasAnyData && <path d={areaPath} fill={`url(#${gradId})`} />}
            {points.length > 1 && (
              <path
                d={linePath}
                fill="none"
                stroke={color.solid}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>

          {/* Interactive hit targets + crisp circular nodes (un-distorted by SVG aspect ratio) */}
          <div className="pointer-events-none absolute inset-0">
            {points.map((p) => {
              const leftPct = (p.x / svgW) * 100;
              const topPct = (p.y / svgH) * 100;
              const isActive = activeKey === p.bucket.key;
              const showDot = p.bucket.total > 0 || !dense || isActive;

              return (
                <button
                  key={p.bucket.key}
                  type="button"
                  onClick={() => setActiveKey(isActive ? null : p.bucket.key)}
                  aria-label={`${p.bucket.label}: ${formatCleanNumber(p.bucket.total)}${unit}`}
                  className="pointer-events-auto absolute top-0 bottom-0 -translate-x-1/2 focus:outline-none"
                  style={{
                    left: `${leftPct}%`,
                    width: `${Math.max(100 / Math.max(1, buckets.length), 4)}%`,
                  }}
                >
                  {showDot && (
                    <span
                      className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform ${
                        isActive ? 'h-2.5 w-2.5 scale-110' : 'h-1.5 w-1.5'
                      }`}
                      style={{
                        top: `${topPct}%`,
                        backgroundColor:
                          p.bucket.total > 0 || isActive
                            ? color.solid
                            : 'var(--fg-muted)',
                        boxShadow: isActive
                          ? `0 0 0 3px ${color.soft}`
                          : '0 0 0 1.5px var(--bg-surface)',
                      }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* X-Axis Labels */}
        <div className="mt-1.5 flex items-center justify-between px-1">
          {buckets.map((b) => (
            <div
              key={b.key}
              className="relative flex h-4 flex-1 items-center justify-center overflow-visible"
            >
              {b.shortLabel && (
                <span className="text-[10px] font-medium whitespace-nowrap text-[var(--fg-muted)]">
                  {b.shortLabel}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  // Monochromatic stacked-segment bar chart for daily set records
  const renderStackedSetBars = () => {
    if (buckets.length === 0) {
      return (
        <div className="flex h-36 items-center justify-center text-xs text-[var(--fg-muted)]">
          当前时间范围暂无记录
        </div>
      );
    }

    return (
      <div>
        <div className="relative flex h-40 items-end gap-[2px] border-b border-[var(--border-color)] pt-3">
          {buckets.map((bucket) => {
            const totalPct =
              bucket.total > 0 ? Math.max(10, (bucket.total / maxTotal) * 100) : 0;
            const isActive = activeKey === bucket.key;
            const showGridLine = !dense || Boolean(bucket.shortLabel);
            const segs =
              bucket.sets.length > 0
                ? bucket.sets
                : bucket.total > 0
                  ? [bucket.total]
                  : [];

            return (
              <button
                key={bucket.key}
                type="button"
                onClick={() => setActiveKey(isActive ? null : bucket.key)}
                aria-label={`${bucket.label}: ${formatCleanNumber(bucket.total)}${unit}`}
                className="group relative flex h-full flex-1 flex-col items-center justify-end focus:outline-none"
              >
                {showGridLine && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 border-l border-dashed border-[var(--border-color)] opacity-65"
                  />
                )}

                {bucket.total > 0 && segs.length > 0 && (
                  <div
                    className={`relative z-10 flex flex-col-reverse gap-[1.5px] transition-transform duration-150 ${
                      dense ? 'w-[74%] max-w-[12px]' : 'w-[56%] max-w-[24px]'
                    } ${isActive ? 'scale-x-110 brightness-95' : ''}`}
                    style={{ height: `${totalPct}%` }}
                  >
                    {segs.map((segVal, idx) => (
                      <span
                        key={idx}
                        className="w-full min-h-[3px] rounded-[2.5px] first:rounded-b-[2px] last:rounded-t-[4px]"
                        style={{
                          flexGrow: Math.max(segVal, 0.1),
                          backgroundColor: getSegmentColor(idx),
                        }}
                      />
                    ))}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* X-Axis Labels */}
        <div className="mt-1.5 flex items-center gap-[2px] px-1">
          {buckets.map((bucket) => (
            <div
              key={bucket.key}
              className="relative flex h-4 flex-1 items-center justify-center overflow-visible"
            >
              {bucket.shortLabel && (
                <span className="text-[10px] font-medium whitespace-nowrap text-[var(--fg-muted)]">
                  {bucket.shortLabel}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="daydot-card rounded-[22px] bg-[var(--bg-surface)] p-4 lg:p-5">
      {/* Header row */}
      <div className="mb-3 flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[15px] font-medium text-[var(--fg-primary)]">
          {field.name}
        </h3>
        {activeBucket ? (
          <span
            className="max-w-[72%] truncate rounded-full px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
            style={{ backgroundColor: color.soft, color: color.ink }}
          >
            {renderTooltipText(activeBucket)}
          </span>
        ) : (
          <span className="text-[11px] font-medium text-[var(--fg-muted)]">
            {useStackedBars ? '每段为一组' : unit ? `单位：${unit}` : ''}
          </span>
        )}
      </div>

      {/* Minimalist 4-column metric row (MarkTimes-inspired, flat typography) */}
      <div className="mb-4 grid grid-cols-4 gap-2 divide-x divide-[var(--border-soft)]">
        {metrics.map((m, idx) => (
          <div key={m.label} className={idx === 0 ? '' : 'pl-2.5'}>
            <div className="truncate text-[16px] leading-snug font-semibold text-[var(--fg-primary)] tabular-nums lg:text-[17px]">
              {m.value}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
              {m.label}
            </div>
          </div>
        ))}
      </div>

      {/* Chart */}
      {useStackedBars ? renderStackedSetBars() : renderAreaLineChart()}
    </div>
  );
}
