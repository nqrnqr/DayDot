import type { EventItem, EventRecord, NumberFieldDef, SelectFieldDef } from '../types/models';
import { getWeekRange, startOfDay, toDateKey } from './date';

export type StatsPeriod = 'week' | 'month' | 'year' | 'all';

export interface BarDatum {
  key: string;
  label: string;
  shortLabel: string;
  count: number;
}

export interface FieldBucketDatum {
  key: string;
  label: string;
  shortLabel: string;
  total: number;
  count: number;
  /** Individual set values in chronological order for stacked-bar display */
  sets: number[];
}

export interface NumericFieldPeriodStats {
  field: NumberFieldDef;
  isSetMode: boolean;
  /** True when buckets represent individual days (week/month) where stacked bars shine */
  isDailyBuckets: boolean;
  total: number;
  recordCount: number;
  activeDays: number;
  sessionAvg: number;
  sessionMax: number;
  totalSets: number;
  setAvg: number;
  buckets: FieldBucketDatum[];
}

export interface PeriodStatsResult {
  rangeLabel: string;
  totalCount: number;
  activeDays: number;
  dailyAverage: number;
  averageIntervalDays: number | null;
  bars: BarDatum[];
  filteredRecords: EventRecord[];
}

export function getPrimaryNumberField(event: EventItem): NumberFieldDef | null {
  const found = event.fields.find((f): f is NumberFieldDef => f.type === 'number');
  return found ?? null;
}

export function parseNumericSets(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const nums = raw
    .map((item) => (typeof item === 'number' ? item : Number(item)))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return nums.length > 0 ? nums : null;
}

export function extractNumberSets(record: EventRecord, fieldId: string): number[] | null {
  return parseNumericSets(record.values[fieldId]);
}

export function extractNumericValue(record: EventRecord, fieldId: string): number {
  const raw = record.values[fieldId];
  if (Array.isArray(raw)) {
    const sets = parseNumericSets(raw);
    return sets ? Number(sets.reduce((acc, n) => acc + n, 0).toFixed(2)) : 0;
  }
  if (typeof raw === 'number' && !Number.isNaN(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

export function extractMaxSetValue(record: EventRecord, fieldId: string): number {
  const sets = extractNumberSets(record, fieldId);
  if (sets) return Math.max(...sets);
  return extractNumericValue(record, fieldId);
}

/**
 * Format set breakdown cleanly:
 * - Same values across >=2 sets -> "35 × 4"
 * - Varying values across >=2 sets -> "10 + 8 + 6"
 * - Fewer than 2 sets -> null (total alone is sufficient)
 */
export function formatSetsSummary(sets: number[]): string | null {
  if (sets.length < 2) return null;
  const allSame = sets.every((v) => v === sets[0]);
  if (allSame) {
    return `${formatCleanNumber(sets[0])} × ${sets.length}`;
  }
  return sets.map(formatCleanNumber).join(' + ');
}

export function computeAverageInterval(records: EventRecord[]): number | null {
  if (records.length < 2) return null;
  const uniqueDays = Array.from(
    new Set(records.map((r) => startOfDay(r.timestamp).getTime())),
  ).sort((a, b) => a - b);

  if (uniqueDays.length < 2) return 0;
  let totalGapDays = 0;
  for (let i = 1; i < uniqueDays.length; i++) {
    totalGapDays += (uniqueDays[i] - uniqueDays[i - 1]) / 86_400_000;
  }
  return totalGapDays / (uniqueDays.length - 1);
}

function buildPeriodTimeBuckets(
  records: EventRecord[],
  period: StatsPeriod,
  anchorDate: Date,
): {
  startTs: number;
  endTs: number;
  rangeLabel: string;
  elapsedDaysInRange: number;
  isDailyBuckets: boolean;
  slots: { key: string; label: string; shortLabel: string }[];
} {
  const now = new Date();
  let startTs = 0;
  let endTs = Number.MAX_SAFE_INTEGER;
  let rangeLabel = '全部记录';
  let elapsedDaysInRange = 1;
  let isDailyBuckets = true;
  const slots: { key: string; label: string; shortLabel: string }[] = [];

  if (period === 'week') {
    const { start, end, days } = getWeekRange(anchorDate);
    startTs = start.getTime();
    endTs = end.getTime();
    rangeLabel = `${start.getMonth() + 1}月${start.getDate()}日 - ${end.getMonth() + 1}月${end.getDate()}日`;
    const effectiveEnd = Math.min(end.getTime(), startOfDay(now).getTime() + 86_400_000 - 1);
    elapsedDaysInRange = Math.max(
      1,
      Math.min(7, Math.ceil((effectiveEnd - startTs + 1) / 86_400_000)),
    );
    const weekNames = ['一', '二', '三', '四', '五', '六', '日'];
    days.forEach((d, idx) => {
      slots.push({
        key: toDateKey(d),
        label: `${d.getMonth() + 1}月${d.getDate()}日 周${weekNames[idx]}`,
        shortLabel: `周${weekNames[idx]}`,
      });
    });
  } else if (period === 'month') {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const first = new Date(year, month, 1);
    const last = new Date(year, month + 1, 0, 23, 59, 59, 999);
    const daysInMonth = last.getDate();
    startTs = first.getTime();
    endTs = last.getTime();
    rangeLabel = `${year}年${month + 1}月`;

    const isCurrentMonth = year === now.getFullYear() && month === now.getMonth();
    elapsedDaysInRange = isCurrentMonth ? Math.max(1, now.getDate()) : daysInMonth;

    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(year, month, d);
      const showTick = d === 1 || d % 4 === 1;
      slots.push({
        key: toDateKey(date),
        label: `${month + 1}月${d}日`,
        shortLabel: showTick ? `${d}日` : '',
      });
    }
  } else if (period === 'year') {
    isDailyBuckets = false;
    const year = anchorDate.getFullYear();
    const first = new Date(year, 0, 1);
    const last = new Date(year, 11, 31, 23, 59, 59, 999);
    startTs = first.getTime();
    endTs = last.getTime();
    rangeLabel = `${year}年`;

    const isCurrentYear = year === now.getFullYear();
    elapsedDaysInRange = isCurrentYear
      ? Math.max(1, Math.ceil((startOfDay(now).getTime() - first.getTime()) / 86_400_000) + 1)
      : 365;

    for (let m = 0; m < 12; m++) {
      slots.push({
        key: `${year}-${String(m + 1).padStart(2, '0')}`,
        label: `${year}年${m + 1}月`,
        shortLabel: `${m + 1}月`,
      });
    }
  } else {
    isDailyBuckets = false;
    const sorted = [...records].sort((a, b) => a.timestamp - b.timestamp);
    if (sorted.length > 0) {
      const firstDate = new Date(sorted[0].timestamp);
      const lastDate = new Date(Math.max(sorted[sorted.length - 1].timestamp, now.getTime()));
      elapsedDaysInRange = Math.max(
        1,
        Math.ceil((startOfDay(lastDate).getTime() - startOfDay(firstDate).getTime()) / 86_400_000) + 1,
      );
      const cursor = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
      const endMonth = new Date(lastDate.getFullYear(), lastDate.getMonth(), 1);
      while (cursor <= endMonth) {
        const y = cursor.getFullYear();
        const m = cursor.getMonth();
        slots.push({
          key: `${y}-${String(m + 1).padStart(2, '0')}`,
          label: `${y}年${m + 1}月`,
          shortLabel: `${m + 1}月`,
        });
        cursor.setMonth(cursor.getMonth() + 1);
      }
      if (slots.length > 12) {
        slots.splice(0, slots.length - 12);
      }
    }
  }

  return { startTs, endTs, rangeLabel, elapsedDaysInRange, isDailyBuckets, slots };
}

export function computePeriodStats(
  records: EventRecord[],
  period: StatsPeriod,
  anchorDate: Date,
): PeriodStatsResult {
  const { startTs, endTs, rangeLabel, elapsedDaysInRange, isDailyBuckets, slots } =
    buildPeriodTimeBuckets(records, period, anchorDate);

  const bars: BarDatum[] = slots.map((s) => ({ ...s, count: 0 }));
  const filteredRecords = records.filter(
    (r) => r.timestamp >= startTs && r.timestamp <= endTs,
  );

  const barMap = new Map(bars.map((b) => [b.key, b]));
  const activeDaySet = new Set<string>();

  for (const rec of filteredRecords) {
    const dayKey = toDateKey(rec.timestamp);
    activeDaySet.add(dayKey);
    const bucketKey = isDailyBuckets ? dayKey : dayKey.slice(0, 7);
    const bar = barMap.get(bucketKey);
    if (bar) {
      bar.count += 1;
    }
  }

  const totalCount = filteredRecords.length;
  const activeDays = activeDaySet.size;
  const dailyAverage = totalCount / Math.max(1, elapsedDaysInRange);
  const averageIntervalDays = computeAverageInterval(filteredRecords);

  return {
    rangeLabel,
    totalCount,
    activeDays,
    dailyAverage,
    averageIntervalDays,
    bars,
    filteredRecords,
  };
}

export function computeNumericFieldPeriodStats(
  records: EventRecord[],
  period: StatsPeriod,
  anchorDate: Date,
  field: NumberFieldDef,
): NumericFieldPeriodStats {
  const { startTs, endTs, isDailyBuckets, slots } = buildPeriodTimeBuckets(
    records,
    period,
    anchorDate,
  );

  const buckets: FieldBucketDatum[] = slots.map((s) => ({
    ...s,
    total: 0,
    count: 0,
    sets: [],
  }));
  const bucketMap = new Map(buckets.map((b) => [b.key, b]));

  const filtered = records
    .filter((r) => r.timestamp >= startTs && r.timestamp <= endTs)
    .sort((a, b) => a.timestamp - b.timestamp);

  let total = 0;
  let recordCount = 0;
  let sessionMax = 0;
  let totalSets = 0;
  let hasAnyArray = false;
  const activeDaySet = new Set<string>();

  for (const rec of filtered) {
    const raw = rec.values[field.id];
    if (raw === undefined || raw === '') continue;

    const sets = parseNumericSets(raw);
    let recVal = 0;
    let recSets: number[] = [];

    if (sets) {
      hasAnyArray = true;
      recVal = Number(sets.reduce((acc, n) => acc + n, 0).toFixed(2));
      recSets = sets;
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      recVal = raw;
      recSets = raw > 0 ? [raw] : [];
    } else if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        recVal = parsed;
        recSets = parsed > 0 ? [parsed] : [];
      } else {
        continue;
      }
    } else {
      continue;
    }

    const dayKey = toDateKey(rec.timestamp);
    activeDaySet.add(dayKey);
    recordCount += 1;
    total = Number((total + recVal).toFixed(2));
    if (recVal > sessionMax) sessionMax = recVal;
    totalSets += recSets.length;

    const bucketKey = isDailyBuckets ? dayKey : dayKey.slice(0, 7);
    const bucket = bucketMap.get(bucketKey);
    if (bucket) {
      bucket.total = Number((bucket.total + recVal).toFixed(2));
      bucket.count += 1;
      bucket.sets.push(...recSets);
    }
  }

  return {
    field,
    isSetMode: Boolean(field.trackSets || hasAnyArray),
    isDailyBuckets,
    total,
    recordCount,
    activeDays: activeDaySet.size,
    sessionAvg: recordCount > 0 ? total / recordCount : 0,
    sessionMax,
    totalSets,
    setAvg: totalSets > 0 ? total / totalSets : 0,
    buckets,
  };
}

export interface SelectOptionStat {
  optionId: string;
  label: string;
  color: string;
  count: number;
  ratio: number;
}

export function computeSelectFieldStats(
  records: EventRecord[],
  field: SelectFieldDef,
): SelectOptionStat[] {
  const counts = new Map<string, number>();
  let totalSelections = 0;

  for (const rec of records) {
    const val = rec.values[field.id];
    if (Array.isArray(val)) {
      for (const rawId of val) {
        const id = String(rawId);
        counts.set(id, (counts.get(id) ?? 0) + 1);
        totalSelections += 1;
      }
    } else if (typeof val === 'string' && val) {
      counts.set(val, (counts.get(val) ?? 0) + 1);
      totalSelections += 1;
    }
  }

  return field.options
    .map((opt) => {
      const count = counts.get(opt.id) ?? 0;
      return {
        optionId: opt.id,
        label: opt.label,
        color: opt.color,
        count,
        ratio: totalSelections > 0 ? count / totalSelections : 0,
      };
    })
    .sort((a, b) => b.count - a.count);
}

export function formatCleanNumber(num: number): string {
  if (Number.isInteger(num)) return String(num);
  return Number(num.toFixed(1)).toString();
}
