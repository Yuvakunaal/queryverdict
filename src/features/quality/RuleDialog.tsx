import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { DatasetEntry } from '../../core/datasets/types';
import type { QualityRule, QualityRuleInput, RuleErrors, RuleField } from '../../core/quality/rules';
import type { RuleSaveResult } from '../../stores/qualityStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { buildRule, columnsOf, draftDefaultName, draftFor, kindOptions, withColumn, withDataset, type RuleDraft } from './model';

export interface RuleDialogProps {
  readonly open: boolean;
  /** The rule being edited, or null for a new rule. */
  readonly rule: QualityRule | null;
  readonly datasets: readonly DatasetEntry[];
  /** Stores the rule; returns the store's own validation result. */
  onSave(input: QualityRuleInput): RuleSaveResult;
  onClose(): void;
  /** The control that opened the dialog (focus returns to it). */
  readonly returnFocus: RefObject<HTMLElement | null>;
}

/**
 * Add or edit one data quality rule. Invalid input is reported at its control (aria-invalid and
 * aria-describedby) and nothing is stored; kinds that do not apply to the column are disabled with
 * the reason shown.
 */
export function RuleDialog({ open, rule, datasets, onSave, onClose, returnFocus }: RuleDialogProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={open} title={rule ? 'Edit rule' : 'Add rule'} onClose={onClose} initialFocus={nameRef} returnFocus={returnFocus}>
      <RuleForm key={rule?.id ?? 'new'} rule={rule} datasets={datasets} onSave={onSave} onClose={onClose} nameRef={nameRef} />
    </Dialog>
  );
}

function RuleForm({ rule, datasets, onSave, onClose, nameRef }: Pick<RuleDialogProps, 'rule' | 'datasets' | 'onSave' | 'onClose'> & { nameRef: RefObject<HTMLInputElement | null> }) {
  const [draft, setDraft] = useState<RuleDraft>(() => draftFor(rule, datasets));
  const [errors, setErrors] = useState<RuleErrors>({});
  const id = useId();
  const datasetRef = useRef<HTMLSelectElement>(null);
  const columnRef = useRef<HTMLSelectElement>(null);
  const kindRef = useRef<HTMLDivElement>(null);
  const minRef = useRef<HTMLInputElement>(null);
  const maxRef = useRef<HTMLInputElement>(null);

  const update = (next: RuleDraft) => {
    setDraft(next);
    setErrors({});
  };
  const errId = (f: RuleField) => (errors[f] ? `${id}-${f}-error` : undefined);
  const invalid = (f: RuleField) => (errors[f] ? true : undefined);
  const columns = columnsOf(datasets, draft.dataset);
  const options = kindOptions(draft, datasets);
  // The listed datasets, plus the rule's own dataset when it is no longer listed (so editing shows it).
  const datasetNames = datasets.map((d) => d.relation);
  if (draft.dataset && !datasetNames.includes(draft.dataset)) datasetNames.unshift(draft.dataset);
  const columnNames = columns.map((c) => c.name);
  if (draft.column && !columnNames.includes(draft.column)) columnNames.unshift(draft.column);

  const focusFirst = (e: RuleErrors) => {
    const order: [RuleField, RefObject<HTMLElement | null>][] = [['name', nameRef], ['dataset', datasetRef], ['column', columnRef], ['kind', kindRef], ['min', minRef], ['max', maxRef]];
    const hit = order.find(([f]) => e[f]);
    if (!hit) return;
    if (hit[0] === 'kind') kindRef.current?.querySelector<HTMLInputElement>('input:checked, input:not(:disabled)')?.focus();
    else hit[1].current?.focus();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const built = buildRule(draft, datasets);
    if (!built.value) {
      flushSync(() => setErrors(built.errors));
      focusFirst(built.errors);
      return;
    }
    const r = onSave(built.value);
    if (!r.ok) {
      flushSync(() => setErrors(r.errors));
      focusFirst(r.errors);
      return;
    }
    onClose();
  };

  const fieldError = (f: RuleField) =>
    errors[f] ? (
      <p className="dq-error" id={errId(f)}>
        {errors[f]}
      </p>
    ) : null;

  return (
    <form className="dq-form" onSubmit={submit} noValidate>
      <div className="dq-field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          ref={nameRef}
          value={draft.name}
          placeholder={draftDefaultName(draft)}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => update({ ...draft, name: e.target.value })}
          aria-invalid={invalid('name')}
          aria-describedby={`${id}-name-help${errId('name') ? ` ${errId('name')}` : ''}`}
        />
        <p className="dq-help" id={`${id}-name-help`}>
          Leave empty to use the name shown.
        </p>
        {fieldError('name')}
      </div>
      <div className="dq-field-row">
        <div className="dq-field">
          <label htmlFor={`${id}-dataset`}>Dataset</label>
          <select id={`${id}-dataset`} ref={datasetRef} value={draft.dataset} onChange={(e) => update(withDataset(draft, datasets, e.target.value))} aria-invalid={invalid('dataset')} aria-describedby={errId('dataset')}>
            {datasetNames.length ? null : <option value="">No datasets loaded</option>}
            {datasetNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          {fieldError('dataset')}
        </div>
        <div className="dq-field">
          <label htmlFor={`${id}-column`}>Column</label>
          <select id={`${id}-column`} ref={columnRef} value={draft.column} onChange={(e) => update(withColumn(draft, datasets, e.target.value))} aria-invalid={invalid('column')} aria-describedby={errId('column')}>
            {columnNames.length ? null : <option value="">No columns</option>}
            {columnNames.map((n) => {
              const type = columns.find((c) => c.name === n)?.type;
              return (
                <option key={n} value={n}>
                  {type ? `${n} (${type})` : n}
                </option>
              );
            })}
          </select>
          {fieldError('column')}
        </div>
      </div>
      <div className="dq-field">
        <span className="dq-label" id={`${id}-kind-label`}>
          Rule
        </span>
        <div ref={kindRef} role="radiogroup" className="dq-kinds" aria-labelledby={`${id}-kind-label`} aria-invalid={invalid('kind')} aria-describedby={errId('kind')}>
          {options.map((o) => {
            const descId = `${id}-kind-${o.kind}-desc`;
            return (
              <label key={o.kind} className="dq-kind" data-checked={draft.kind === o.kind || undefined} data-disabled={o.disabled ? true : undefined}>
                <input type="radio" name={`${id}-kind`} value={o.kind} checked={draft.kind === o.kind} disabled={o.disabled !== null} onChange={() => update({ ...draft, kind: o.kind })} aria-describedby={descId} />
                <span className="dq-kind-text">
                  <span className="dq-kind-label">{o.label}</span>
                  <span className="dq-kind-help" id={descId}>
                    {o.disabled ? `Unavailable: ${o.disabled}` : o.help}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {fieldError('kind')}
      </div>
      {draft.kind === 'range' ? (
        <div className="dq-field-row">
          <div className="dq-field">
            <label htmlFor={`${id}-min`}>Minimum (inclusive)</label>
            <input id={`${id}-min`} ref={minRef} inputMode="decimal" autoComplete="off" spellCheck={false} value={draft.min} onChange={(e) => update({ ...draft, min: e.target.value })} aria-invalid={invalid('min')} aria-describedby={errId('min')} />
            {fieldError('min')}
          </div>
          <div className="dq-field">
            <label htmlFor={`${id}-max`}>Maximum (inclusive)</label>
            <input id={`${id}-max`} ref={maxRef} inputMode="decimal" autoComplete="off" spellCheck={false} value={draft.max} onChange={(e) => update({ ...draft, max: e.target.value })} aria-invalid={invalid('max')} aria-describedby={errId('max')} />
            {fieldError('max')}
          </div>
        </div>
      ) : null}
      <div className="dialog-actions">
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Save
        </Button>
      </div>
    </form>
  );
}
