'use client';

import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/src/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/src/components/ui/radio-group';
import type { DocumentMetadataChoices, DocumentMetadataField } from './document-metadata-draft';

type ReviewItem = {
  field: DocumentMetadataField;
  label: string;
  local: string;
  saved: string;
  localAllowed?: boolean;
};

const choiceClass = 'grid min-h-11 cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-md border border-input bg-surface-1 px-2.5 py-2 [overflow-wrap:anywhere] has-data-[state=checked]:border-brand has-data-[state=checked]:bg-selected has-disabled:cursor-default';

export function DocumentMetadataReview({ items, disabled = false, onResolve }: {
  items: readonly ReviewItem[];
  disabled?: boolean;
  onResolve: (choices: DocumentMetadataChoices) => void;
}) {
  const id = useId();
  const [choices, setChoices] = useState<DocumentMetadataChoices>({});
  const complete = items.every(item => choices[item.field] === 'saved' ||
    (choices[item.field] === 'local' && item.localAllowed !== false));

  function resolve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (complete && !disabled) onResolve(choices);
  }

  return <form className="grid min-w-0 gap-2.5 border-b border-border-subtle bg-layer-1 px-[18px] py-3 text-sm leading-normal text-fg-secondary max-[560px]:px-3"
    aria-label="문서 속성 충돌 검토" onSubmit={resolve}>
    <p className="m-0">선택한 값은 편집 중인 초안에 반영됩니다.</p>
    {items.map(item => {
      const fieldId = `${id}-${item.field}`;
      const unavailable = item.localAllowed === false;
      return <fieldset key={item.field} disabled={disabled} className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1 p-0 font-semibold text-fg-primary">{item.label}</legend>
        <RadioGroup name={fieldId} disabled={disabled} value={choices[item.field] ?? ''}
          onValueChange={value => setChoices(previous => ({ ...previous, [item.field]: value as 'local' | 'saved' }))}
          className="grid-cols-2 gap-1.5 max-[560px]:grid-cols-1">
          <label className={choiceClass}>
            <RadioGroupItem value="local" disabled={unavailable} className="mt-0.5"
              aria-labelledby={`${fieldId}-local-label`}
              aria-describedby={`${fieldId}-local-value${unavailable ? ` ${fieldId}-unavailable` : ''}`} />
            <span>
              <strong id={`${fieldId}-local-label`} className="block text-fg-primary">내 편집</strong>
              <span id={`${fieldId}-local-value`}>{item.local}</span>
              {unavailable && <small id={`${fieldId}-unavailable`} className="block text-fg-primary">현재 문서에서 이 상위 문서를 선택할 수 없습니다.</small>}
            </span>
          </label>
          <label className={choiceClass}>
            <RadioGroupItem value="saved" className="mt-0.5"
              aria-labelledby={`${fieldId}-saved-label`} aria-describedby={`${fieldId}-saved-value`} />
            <span>
              <strong id={`${fieldId}-saved-label`} className="block text-fg-primary">서버 저장값</strong>
              <span id={`${fieldId}-saved-value`}>{item.saved}</span>
            </span>
          </label>
        </RadioGroup>
      </fieldset>;
    })}
    <Button className="justify-self-start" type="submit" disabled={disabled || !complete}>
      선택한 내용으로 편집 계속
    </Button>
  </form>;
}
