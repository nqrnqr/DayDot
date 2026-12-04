import { useEffect, useId, useState } from 'react';
import { CalendarClock, Check, Minus, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { EventItem, EventRecord, FieldValue, NumberFieldDef } from '../types/models';
import { getColorToken } from '../constants/theme';
import {
  buildDefaultValues,
  createId,
  db,
  notifyLocalMutation,
  softDeleteRecord,
} from '../db/db';
import { formatTime, toDatetimeLocalValue } from '../utils/date';
import {
  formatCleanNumber,
  formatSetsSummary,
  parseNumericSets,
} from '../utils/stats';
import { BottomSheetDialog } from './BottomSheetDialog';

interface QuickRecordSheetProps {
  open: boolean;
  event: EventItem | null;
  editingRecord?: EventRecord | null;
  resumeRecord?: EventRecord | null;
  initialTimestamp?: number;
  isDark?: boolean;
  onClose: () => void;
  onSaved?: (message: string) => void;
}

export function QuickRecordSheet({
  open,
  event,
  editingRecord,
  resumeRecord,
  initialTimestamp,
  isDark = false,
  onClose,
  onSaved,
}: QuickRecordSheetProps) {
  const formId = useId();
  const [sheetMode, setSheetMode] = useState<'edit' | 'resume' | 'new'>('new');
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [setInputs, setSetInputs] = useState<Record<string, string[]>>({});
  const [originalSetCounts, setOriginalSetCounts] = useState<Record<string, number>>({});
  const [activeSetIdx, setActiveSetIdx] = useState<Record<string, number | null>>({});
  const [note, setNote] = useState('');
  const [dateTimeStr, setDateTimeStr] = useState('');
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [missingFieldIds, setMissingFieldIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const hydrateForMode = (
    targetEvent: EventItem,
    targetMode: 'edit' | 'resume' | 'new',
    sourceRecord: EventRecord | null | undefined,
    fallbackTs?: number,
  ) => {
    setSheetMode(targetMode);
    setConfirmDelete(false);
    setMissingFieldIds([]);

    const nextValues: Record<string, FieldValue> = {};
    const nextInputs: Record<string, string[]> = {};
    const nextOriginalCounts: Record<string, number> = {};
    const nextActiveIdx: Record<string, number | null> = {};

    if ((targetMode === 'edit' || targetMode === 'resume') && sourceRecord) {
      for (const [k, v] of Object.entries(sourceRecord.values)) {
        nextValues[k] = Array.isArray(v) ? ([...v] as FieldValue) : v;
      }
      setNote(sourceRecord.note ?? '');
      setDateTimeStr(toDatetimeLocalValue(sourceRecord.timestamp));
      setShowTimePicker(targetMode === 'edit');
    } else {
      Object.assign(nextValues, buildDefaultValues(targetEvent));
      setNote('');
      const ts = fallbackTs ?? Date.now();
      setDateTimeStr(toDatetimeLocalValue(ts));
      setShowTimePicker(Boolean(fallbackTs));
    }

    for (const field of targetEvent.fields) {
      if (field.type !== 'number') continue;
      const raw = nextValues[field.id];
      const isSetMode = Boolean(field.trackSets) || Array.isArray(raw);
      if (!isSetMode) continue;

      const parsed = Array.isArray(raw)
        ? (parseNumericSets(raw) ?? [])
        : typeof raw === 'number' && Number.isFinite(raw) && raw > 0
          ? [raw]
          : [];

      if (targetMode === 'resume' && sourceRecord) {
        nextOriginalCounts[field.id] = parsed.length;
        const carryVal =
          parsed.length > 0
            ? parsed[parsed.length - 1]
            : field.defaultValue !== undefined && field.defaultValue > 0
              ? field.defaultValue
              : undefined;
        const tiles = [
          ...parsed.map((n) => String(n)),
          carryVal !== undefined ? String(carryVal) : '',
        ];
        nextInputs[field.id] = tiles;
        nextValues[field.id] = tiles
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
          .map((n) => Number(n.toFixed(2)));
        nextActiveIdx[field.id] = tiles.length - 1;
      } else {
        nextInputs[field.id] = parsed.map((n) => String(n));
      }
    }

    setValues(nextValues);
    setSetInputs(nextInputs);
    setOriginalSetCounts(nextOriginalCounts);
    setActiveSetIdx(nextActiveIdx);
  };

  useEffect(() => {
    if (!open || !event) return;
    if (editingRecord) {
      hydrateForMode(event, 'edit', editingRecord, initialTimestamp);
    } else if (resumeRecord) {
      hydrateForMode(event, 'resume', resumeRecord, initialTimestamp);
    } else {
      hydrateForMode(event, 'new', null, initialTimestamp);
    }
  }, [open, event, editingRecord, resumeRecord, initialTimestamp]);

  if (!event) return null;
  const color = getColorToken(event.color, isDark);
  const isExplicitEdit = Boolean(editingRecord);
  const canResume = !isExplicitEdit && Boolean(resumeRecord);
  const isResuming = canResume && sheetMode === 'resume';
  const activeTargetRecord = isExplicitEdit
    ? editingRecord
    : isResuming
      ? resumeRecord
      : null;

  const primarySetField = event.fields.find(
    (f): f is NumberFieldDef => f.type === 'number' && Boolean(f.trackSets),
  );
  const resumeOriginalSetCount =
    resumeRecord && primarySetField
      ? (parseNumericSets(resumeRecord.values[primarySetField.id])?.length ?? 0)
      : 0;

  const clearMissing = (fieldId: string) => {
    setMissingFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : prev,
    );
  };

  const parseTileStrings = (tiles: string[]): number[] =>
    tiles
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((n) => Number(n.toFixed(2)));

  const currentPrimarySetCount = primarySetField
    ? parseTileStrings(setInputs[primarySetField.id] ?? []).length
    : 0;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const finalValues: Record<string, FieldValue> = { ...values };
    for (const field of event.fields) {
      if (field.type !== 'number') continue;
      const isSetMode = Boolean(field.trackSets) || Array.isArray(finalValues[field.id]);
      if (!isSetMode) continue;
      finalValues[field.id] = parseTileStrings(setInputs[field.id] ?? []);
    }

    const missing: string[] = [];
    for (const field of event.fields) {
      if (!field.required) continue;
      const val = finalValues[field.id];
      const isEmpty =
        val === undefined ||
        val === '' ||
        (typeof val === 'number' && Number.isNaN(val)) ||
        (Array.isArray(val) && val.length === 0) ||
        (typeof val === 'string' && val.trim() === '');
      if (isEmpty) missing.push(field.id);
    }
    if (missing.length > 0) {
      setMissingFieldIds(missing);
      return;
    }

    setSaving(true);
    try {
      const parsedTime = dateTimeStr ? new Date(dateTimeStr).getTime() : Date.now();
      const timestamp = Number.isNaN(parsedTime) ? Date.now() : parsedTime;
      const now = Date.now();

      if (activeTargetRecord) {
        await db.records.update(activeTargetRecord.id, {
          timestamp,
          values: finalValues,
          note: note.trim() || undefined,
          updatedAt: now,
        });
        notifyLocalMutation();
        if (isResuming) {
          const savedPrimarySets = primarySetField
            ? (parseNumericSets(finalValues[primarySetField.id])?.length ?? 0)
            : 0;
          onSaved?.(
            savedPrimarySets > 0
              ? `已更新「${event.name}」· 共 ${savedPrimarySets} 组`
              : `已更新「${event.name}」`,
          );
        } else {
          onSaved?.('已更新记录');
        }
      } else {
        await db.records.add({
          id: createId('rec'),
          eventId: event.id,
          timestamp,
          values: finalValues,
          note: note.trim() || undefined,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        });
        notifyLocalMutation();
        onSaved?.(`已记录「${event.name}」`);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingRecord) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await softDeleteRecord(editingRecord.id);
    onSaved?.('已删除记录');
    onClose();
  };

  const sheetSubtitle =
    isResuming && resumeRecord
      ? resumeOriginalSetCount > 0
        ? `续记今日 ${formatTime(resumeRecord.timestamp)} · 原有 ${resumeOriginalSetCount} 组`
        : `续记今日 ${formatTime(resumeRecord.timestamp)} 的记录`
      : canResume
        ? '新记一条 · 今日已有记录'
        : undefined;

  const submitLabel = isExplicitEdit
    ? '保存修改'
    : isResuming
      ? currentPrimarySetCount > 0
        ? `更新记录 · 共 ${currentPrimarySetCount} 组`
        : '更新今日记录'
      : '确认记录';

  return (
    <BottomSheetDialog
      open={open}
      onClose={onClose}
      title={isExplicitEdit ? `编辑 · ${event.name}` : event.name}
      subtitle={sheetSubtitle}
      accentColor={color.solid}
      bodyStyle={{ backgroundColor: 'var(--bg-canvas)' }}
      headerRight={
        isExplicitEdit ? (
          <button
            type="button"
            onClick={handleDelete}
            className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-colors ${
              confirmDelete
                ? 'bg-red-600 text-white'
                : 'bg-red-500/12 text-red-500 hover:bg-red-500/20'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{confirmDelete ? '确认删除' : '删除'}</span>
          </button>
        ) : canResume && resumeRecord ? (
          <button
            type="button"
            onClick={() =>
              hydrateForMode(
                event,
                isResuming ? 'new' : 'resume',
                isResuming ? null : resumeRecord,
                initialTimestamp,
              )
            }
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium transition active:scale-95"
            style={
              isResuming
                ? {
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--fg-secondary)',
                  }
                : {
                    backgroundColor: color.soft,
                    color: color.ink,
                  }
            }
          >
            {isResuming ? (
              <>
                <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>新记一条</span>
              </>
            ) : (
              <>
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>回到续记</span>
              </>
            )}
          </button>
        ) : undefined
      }
      footer={
        <button
          type="submit"
          form={formId}
          disabled={saving}
          className="flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-[15px] font-medium text-white transition active:scale-[0.98] disabled:opacity-60"
          style={{ backgroundColor: color.solid }}
        >
          <Check className="h-4.5 w-4.5 stroke-[2.2]" aria-hidden="true" />
          {submitLabel}
        </button>
      }
    >
      <form id={formId} onSubmit={handleSave} className="space-y-3">
        {event.fields.map((field) => {
          const isMissing = missingFieldIds.includes(field.id);

          if (field.type === 'number') {
            const raw = values[field.id];
            const isSetMode = Boolean(field.trackSets) || Array.isArray(raw);

            if (isSetMode) {
              const tiles = setInputs[field.id] ?? [];
              const validSets = parseTileStrings(tiles);
              const total = Number(validSets.reduce((acc, n) => acc + n, 0).toFixed(2));
              const summary = formatSetsSummary(validSets);
              const focusedIdx = activeSetIdx[field.id] ?? null;

              const commitTiles = (nextTiles: string[]) => {
                setSetInputs((prev) => ({ ...prev, [field.id]: nextTiles }));
                const nextNums = parseTileStrings(nextTiles);
                setValues((prev) => ({ ...prev, [field.id]: nextNums }));
                if (nextNums.length > 0) clearMissing(field.id);
              };

              const updateTileAt = (idx: number, text: string) => {
                const next = [...tiles];
                next[idx] = text;
                commitTiles(next);
              };

              const removeTileAt = (idx: number) => {
                const next = tiles.filter((_, i) => i !== idx);
                commitTiles(next);
                setOriginalSetCounts((prev) => {
                  const orig = prev[field.id];
                  if (orig === undefined || idx >= orig) return prev;
                  return { ...prev, [field.id]: Math.max(0, orig - 1) };
                });
                setActiveSetIdx((prev) => {
                  const cur = prev[field.id] ?? null;
                  if (cur === null) return prev;
                  if (cur === idx) return { ...prev, [field.id]: null };
                  if (cur > idx) return { ...prev, [field.id]: cur - 1 };
                  return prev;
                });
              };

              const appendTile = (presetVal?: number, selectNew = false) => {
                const fallbackVal =
                  presetVal ??
                  (validSets.length > 0
                    ? validSets[validSets.length - 1]
                    : field.defaultValue && field.defaultValue > 0
                      ? field.defaultValue
                      : undefined);
                const nextText = fallbackVal !== undefined ? String(fallbackVal) : '';
                const next = [...tiles, nextText];
                commitTiles(next);
                setActiveSetIdx((prev) => ({
                  ...prev,
                  [field.id]: selectNew ? next.length - 1 : null,
                }));
              };

              const handleQuickStepClick = (preset: number) => {
                if (focusedIdx !== null && focusedIdx >= 0 && focusedIdx < tiles.length) {
                  updateTileAt(focusedIdx, String(preset));
                } else {
                  appendTile(preset, false);
                }
              };

              const targetStepIdx =
                focusedIdx !== null && focusedIdx >= 0 && focusedIdx < tiles.length
                  ? focusedIdx
                  : tiles.length > 0
                    ? tiles.length - 1
                    : null;

              const targetStepVal =
                targetStepIdx !== null &&
                tiles[targetStepIdx] !== undefined &&
                tiles[targetStepIdx].trim() !== ''
                  ? Number(tiles[targetStepIdx])
                  : NaN;

              const canDecrement =
                targetStepIdx !== null &&
                Number.isFinite(targetStepVal) &&
                targetStepVal > 1;

              const stepActiveTile = (delta: number) => {
                if (targetStepIdx === null) {
                  if (delta > 0) {
                    const startVal =
                      field.defaultValue && field.defaultValue > 0
                        ? field.defaultValue
                        : 1;
                    const next = [String(startVal)];
                    commitTiles(next);
                    setActiveSetIdx((prev) => ({ ...prev, [field.id]: 0 }));
                  }
                  return;
                }
                const base = Number.isFinite(targetStepVal) ? targetStepVal : 0;
                const nextNum = Math.max(1, Number((base + delta).toFixed(2)));
                updateTileAt(targetStepIdx, String(nextNum));
                setActiveSetIdx((prev) => ({ ...prev, [field.id]: targetStepIdx }));
              };

              const origCount = originalSetCounts[field.id];
              const activeTileNum =
                focusedIdx !== null && tiles[focusedIdx] !== undefined
                  ? Number(tiles[focusedIdx])
                  : NaN;

              return (
                <div
                  key={field.id}
                  onClick={(e) => {
                    if (e.target === e.currentTarget) {
                      setActiveSetIdx((prev) => ({ ...prev, [field.id]: null }));
                    }
                  }}
                  className={`rounded-[20px] bg-[var(--bg-surface)] p-4 ${
                    isMissing ? 'ring-1.5 ring-rose-500' : ''
                  }`}
                >
                  {/* Clean Header Row: Field Name + Live Inline Total */}
                  <div className="mb-3 flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium tracking-wide text-[var(--fg-muted)]">
                      {field.name}
                      {field.required && (
                        <span className="ml-0.5 text-rose-500" aria-hidden="true">
                          *
                        </span>
                      )}
                    </span>

                    {isMissing ? (
                      <span className="text-[11px] font-medium text-rose-500">
                        请至少添加一组
                      </span>
                    ) : validSets.length > 0 ? (
                      <div className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
                        <span className="text-sm font-semibold text-[var(--fg-primary)]">
                          共 {formatCleanNumber(total)}
                          {field.unit ? ` ${field.unit}` : ''}
                        </span>
                        {summary && (
                          <span className="truncate text-xs text-[var(--fg-muted)]">
                            · {summary}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] text-[var(--fg-muted)]">
                        点 + 或档位添加
                      </span>
                    )}
                  </div>

                  {/* Layer 1 (Primary Visual Focus): Inline Editable Set Tiles + Dashed [ + ] */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    {tiles.map((txt, idx) => {
                      const isFocused = focusedIdx === idx;
                      const isNewlyAdded =
                        isResuming && origCount !== undefined && idx >= origCount;
                      return (
                        <div
                          key={idx}
                          className="group relative flex h-12 w-[70px] items-center justify-center rounded-2xl transition"
                          style={
                            isFocused
                              ? {
                                  backgroundColor: 'var(--bg-surface)',
                                  boxShadow: `inset 0 0 0 1.5px ${color.solid}`,
                                }
                              : isNewlyAdded
                                ? {
                                    backgroundColor: color.soft,
                                    boxShadow: `inset 0 0 0 1px ${color.solid}55`,
                                  }
                                : {
                                    backgroundColor: 'var(--bg-input)',
                                  }
                          }
                        >
                          {isNewlyAdded && (
                            <span
                              className="pointer-events-none absolute -top-2 left-1.5 rounded-full px-1.5 py-[1px] text-[9px] leading-tight font-semibold text-white shadow-xs"
                              style={{ backgroundColor: color.solid }}
                            >
                              新
                            </span>
                          )}
                          <input
                            type="number"
                            step="any"
                            inputMode="decimal"
                            aria-label={`第 ${idx + 1} 组${field.name}${isNewlyAdded ? '（新增）' : ''}`}
                            value={txt}
                            onFocus={(e) => {
                              setActiveSetIdx((prev) => ({ ...prev, [field.id]: idx }));
                              e.currentTarget.select();
                            }}
                            onChange={(e) => updateTileAt(idx, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                appendTile(undefined, true);
                              } else if (e.key === 'Backspace' && txt === '' && tiles.length > 1) {
                                e.preventDefault();
                                removeTileAt(idx);
                              }
                            }}
                            placeholder="0"
                            className="no-number-spinner h-full w-full bg-transparent px-2 text-center text-[19px] font-semibold text-[var(--fg-primary)] tabular-nums placeholder:text-[var(--fg-muted)] focus:outline-none"
                          />
                          <button
                            type="button"
                            tabIndex={-1}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => removeTileAt(idx)}
                            aria-label={`删除第 ${idx + 1} 组`}
                            className={`absolute -top-1.5 -right-1.5 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--fg-muted)] shadow-xs ring-1 ring-[var(--border-color)] transition hover:text-rose-500 ${
                              isFocused
                                ? 'opacity-100'
                                : 'opacity-60 group-hover:opacity-100'
                            }`}
                          >
                            <X className="h-2.5 w-2.5" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => appendTile(undefined, true)}
                      aria-label="添加一组"
                      title="添加一组"
                      className="flex h-12 w-[70px] items-center justify-center rounded-2xl border border-dashed border-[var(--border-color)] text-[var(--fg-muted)] transition hover:border-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--fg-primary)] active:scale-95"
                    >
                      <Plus className="h-4.5 w-4.5 stroke-[2]" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Layer 2: Quiet Quick-Step Pills + Compact -1/+1 Stepper */}
                  {(tiles.length > 0 || (field.quickSteps && field.quickSteps.length > 0)) && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {field.quickSteps &&
                        field.quickSteps.length > 0 &&
                        field.quickSteps.map((preset) => {
                          const active =
                            focusedIdx !== null &&
                            !Number.isNaN(activeTileNum) &&
                            activeTileNum === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleQuickStepClick(preset)}
                              className="inline-flex h-9 items-center rounded-full px-3.5 text-xs font-medium tabular-nums transition active:scale-95"
                              style={
                                active
                                  ? {
                                      backgroundColor: color.soft,
                                      color: color.ink,
                                      boxShadow: `inset 0 0 0 1px ${color.solid}`,
                                    }
                                  : {
                                      backgroundColor: 'var(--bg-subtle)',
                                      color: 'var(--fg-secondary)',
                                    }
                              }
                            >
                              {preset}
                              {field.unit ? ` ${field.unit}` : ''}
                            </button>
                          );
                        })}

                      {tiles.length > 0 && (
                        <div
                          role="group"
                          aria-label={`微调第 ${(targetStepIdx ?? tiles.length - 1) + 1} 组`}
                          className={`inline-flex h-9 items-center overflow-hidden rounded-full bg-[var(--bg-subtle)] ring-1 ring-[var(--border-soft)] ${
                            field.quickSteps && field.quickSteps.length > 0 ? 'ml-auto' : ''
                          }`}
                        >
                          <button
                            type="button"
                            disabled={!canDecrement}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => stepActiveTile(-1)}
                            aria-label={`第 ${(targetStepIdx ?? tiles.length - 1) + 1} 组减 1`}
                            className="inline-flex h-full min-w-[44px] items-center justify-center gap-0.5 px-2.5 text-xs font-semibold text-[var(--fg-secondary)] tabular-nums transition hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--fg-primary)] active:scale-95 disabled:opacity-35"
                          >
                            <Minus className="h-3.5 w-3.5 stroke-[2.2]" aria-hidden="true" />
                            <span>1</span>
                          </button>
                          <span
                            aria-hidden="true"
                            className="h-4 w-px bg-[var(--border-color)]"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => stepActiveTile(1)}
                            aria-label={`第 ${(targetStepIdx ?? tiles.length - 1) + 1} 组加 1`}
                            className="inline-flex h-full min-w-[44px] items-center justify-center gap-0.5 px-2.5 text-xs font-semibold text-[var(--fg-secondary)] tabular-nums transition hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--fg-primary)] active:scale-95"
                          >
                            <Plus className="h-3.5 w-3.5 stroke-[2.2]" aria-hidden="true" />
                            <span>1</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            const numVal =
              typeof raw === 'number'
                ? raw
                : raw !== undefined && raw !== ''
                  ? Number(raw)
                  : 0;

            const setNum = (next: number) => {
              const clamped = Math.max(0, Number(next.toFixed(2)));
              setValues((prev) => ({ ...prev, [field.id]: clamped }));
              clearMissing(field.id);
            };

            return (
              <div
                key={field.id}
                className={`rounded-[20px] bg-[var(--bg-surface)] p-4 ${
                  isMissing ? 'ring-1.5 ring-rose-500' : ''
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between">
                  <label
                    htmlFor={`field-${field.id}`}
                    className="text-xs font-medium tracking-wide text-[var(--fg-muted)]"
                  >
                    {field.name}
                    {field.required && (
                      <span className="ml-0.5 text-rose-500" aria-hidden="true">
                        *
                      </span>
                    )}
                  </label>
                  {isMissing && (
                    <span className="text-[11px] font-medium text-rose-500">
                      请填写{field.name}
                    </span>
                  )}
                </div>

                <label
                  htmlFor={`field-${field.id}`}
                  className="flex cursor-text items-baseline justify-between rounded-2xl border border-transparent bg-[var(--bg-input)] px-4 py-3 transition focus-within:border-[var(--border-color)] focus-within:bg-[var(--bg-surface)]"
                >
                  <input
                    id={`field-${field.id}`}
                    type="number"
                    step="any"
                    inputMode="decimal"
                    value={raw === undefined ? '' : String(raw)}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      const txt = e.target.value;
                      setValues((prev) => ({
                        ...prev,
                        [field.id]: txt === '' ? '' : Number(txt),
                      }));
                      if (txt !== '') clearMissing(field.id);
                    }}
                    placeholder="0"
                    className="no-number-spinner w-full bg-transparent text-[28px] leading-none font-semibold tracking-tight text-[var(--fg-primary)] tabular-nums placeholder:text-[var(--fg-muted)] focus:outline-none"
                  />
                  {field.unit && (
                    <span className="ml-2 shrink-0 text-sm font-medium text-[var(--fg-muted)]">
                      {field.unit}
                    </span>
                  )}
                </label>

                {field.quickSteps && field.quickSteps.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {field.quickSteps.map((preset) => {
                      const active = raw !== '' && raw !== undefined && numVal === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setNum(preset)}
                          className="rounded-full px-3.5 py-1.5 text-xs font-semibold transition active:scale-95"
                          style={
                            active
                              ? { backgroundColor: color.solid, color: '#FFFFFF' }
                              : {
                                  backgroundColor: 'var(--bg-subtle)',
                                  color: 'var(--fg-secondary)',
                                }
                          }
                        >
                          {preset} {field.unit}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          }

          if (field.type === 'select') {
            const current = values[field.id];
            const selectedIds: string[] = Array.isArray(current)
              ? current.map(String)
              : typeof current === 'string' && current
                ? [current]
                : [];

            const toggleOption = (optId: string) => {
              setValues((prev) => {
                if (field.multiple) {
                  const next = selectedIds.includes(optId)
                    ? selectedIds.filter((id) => id !== optId)
                    : [...selectedIds, optId];
                  return { ...prev, [field.id]: next };
                }
                return {
                  ...prev,
                  [field.id]: selectedIds.includes(optId) ? '' : optId,
                };
              });
              clearMissing(field.id);
            };

            return (
              <div
                key={field.id}
                className={`rounded-[20px] bg-[var(--bg-surface)] p-4 ${
                  isMissing ? 'ring-1.5 ring-rose-500' : ''
                }`}
              >
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-medium tracking-wide text-[var(--fg-muted)]">
                    {field.name}
                    {field.required && (
                      <span className="ml-0.5 text-rose-500" aria-hidden="true">
                        *
                      </span>
                    )}
                  </span>
                  {isMissing && (
                    <span className="text-[11px] font-medium text-rose-500">
                      请选择{field.name}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {field.options.map((opt) => {
                    const active = selectedIds.includes(opt.id);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => toggleOption(opt.id)}
                        className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-medium transition active:scale-95"
                        style={
                          active
                            ? {
                                backgroundColor: color.soft,
                                color: color.ink,
                                boxShadow: `inset 0 0 0 1.5px ${color.solid}`,
                              }
                            : {
                                backgroundColor: 'var(--bg-subtle)',
                                color: 'var(--fg-secondary)',
                              }
                        }
                      >
                        {active && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }

          return (
            <div
              key={field.id}
              className={`rounded-[20px] bg-[var(--bg-surface)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.05)] ${
                isMissing ? 'ring-1.5 ring-rose-500' : ''
              }`}
            >
              <div className="mb-2 flex items-center justify-between">
                <label
                  htmlFor={`field-${field.id}`}
                  className="text-xs font-semibold tracking-wide text-[var(--fg-muted)]"
                >
                  {field.name}
                  {field.required && (
                    <span className="ml-0.5 text-rose-500" aria-hidden="true">
                      *
                    </span>
                  )}
                </label>
                {isMissing && (
                  <span className="text-[11px] font-medium text-rose-500">
                    请填写{field.name}
                  </span>
                )}
              </div>
              <input
                id={`field-${field.id}`}
                type="text"
                value={typeof values[field.id] === 'string' ? (values[field.id] as string) : ''}
                placeholder={field.placeholder || `输入${field.name}...`}
                onChange={(e) => {
                  setValues((prev) => ({ ...prev, [field.id]: e.target.value }));
                  if (e.target.value.trim()) clearMissing(field.id);
                }}
                className="w-full rounded-xl border border-[var(--border-color)] bg-[var(--bg-input)] px-3.5 py-2.5 text-sm text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:border-[var(--fg-muted)] focus:bg-[var(--bg-surface)] focus:outline-none"
              />
            </div>
          );
        })}

        {/* Note Card */}
        <div className="rounded-[20px] bg-[var(--bg-surface)] p-4">
          <label
            htmlFor={`note-${formId}`}
            className="mb-2 block text-xs font-medium tracking-wide text-[var(--fg-muted)]"
          >
            备注
          </label>
          <textarea
            id={`note-${formId}`}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="写点状态或细节..."
            className="w-full resize-none rounded-xl border border-transparent bg-[var(--bg-input)] px-3.5 py-2.5 text-sm text-[var(--fg-primary)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-color)] focus:bg-[var(--bg-surface)] focus:outline-none"
          />
        </div>

        {/* Time Card */}
        <div className="rounded-[20px] bg-[var(--bg-surface)] px-4 py-3.5">
          <button
            type="button"
            onClick={() => setShowTimePicker((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-medium text-[var(--fg-muted)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4" />
              记录时间
            </span>
            <span className="font-normal text-[var(--fg-primary)] tabular-nums">
              {dateTimeStr.replace('T', ' ')}
            </span>
          </button>
          {showTimePicker && (
            <input
              type="datetime-local"
              value={dateTimeStr}
              onChange={(e) => setDateTimeStr(e.target.value)}
              className="mt-2.5 w-full rounded-xl border border-transparent bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--fg-primary)] focus:border-[var(--border-color)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          )}
        </div>
      </form>
    </BottomSheetDialog>
  );
}
