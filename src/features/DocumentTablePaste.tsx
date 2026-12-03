'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Editor } from '@tiptap/react';
import { ClipboardPaste, X } from 'lucide-react';
import { DOCUMENT_TABLE_PASTE_LIMITS, documentTableFromPaste, parseDocumentTablePaste } from '../../shared/document-table-paste';
import { trackDocumentTableTarget } from './document-table-paste-target';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@/src/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/src/components/ui/table';
import { Textarea } from '@/src/components/ui/textarea';
import {
  docsDialogBodyClass, docsDialogClass, docsDialogFooterClass, docsDialogFrameClass, docsDialogHeaderClass, docsDialogTitleClass,
  docsFieldLabelClass, docsToolbarActionClass, docsToolbarButtonClass, keepEscapeInside,
} from './document-ui';

type Target = { editor: Editor; tracker: NonNullable<ReturnType<typeof trackDocumentTableTarget>> };
type Phase = 'idle' | 'review' | 'position';

export function DocumentTablePaste({ editor, canEdit, onActiveChange }: {
  editor: Editor | null;
  canEdit: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [text, setText] = useState('');
  const [header, setHeader] = useState(true);
  const [error, setError] = useState('');
  const target = useRef<Target | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const note = useId();
  const parsed = useMemo(() => parseDocumentTablePaste(text), [text]);
  const { rows: maxRows, columns: maxColumns } = DOCUMENT_TABLE_PASTE_LIMITS;

  useEffect(() => () => {
    target.current?.tracker.stop();
    onActiveChange(false);
  }, [onActiveChange]);

  useEffect(() => {
    if (!text || phase === 'idle') return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [phase, text]);

  function startReview() {
    const tracker = canEdit && editor && trackDocumentTableTarget(editor);
    if (!tracker || !editor) {
      setError('표를 넣을 본문 블록에 커서를 두어 주세요.');
      return;
    }
    target.current?.tracker.stop();
    target.current = { editor, tracker };
    setError('');
    setPhase('review');
    onActiveChange(true);
  }

  function editPosition() {
    target.current?.tracker.stop();
    target.current = null;
    setError('');
    setPhase('position');
    requestAnimationFrame(() => {
      if (editor && !editor.isDestroyed && editor.isEditable) editor.view.focus();
    });
  }

  function finish(inserted: boolean) {
    target.current?.tracker.stop();
    target.current = null;
    onActiveChange(false);
    setPhase('idle');
    setText('');
    setHeader(true);
    setError('');
    requestAnimationFrame(() => {
      if (inserted && editor && !editor.isDestroyed && editor.isEditable) editor.view.focus();
      else opener.current?.focus({ preventScroll: true });
    });
  }

  function cancel() {
    if (!text || window.confirm('붙여넣은 표 데이터를 지우고 닫을까요?')) finish(false);
  }

  function insert(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (parsed.kind !== 'ready') return;
    const active = target.current;
    const result = canEdit && active && active.editor === editor
      ? active.tracker.insert(documentTableFromPaste(parsed.rows, header)) : 'anchor';
    if (result === 'inserted') finish(true);
    else setError(result === 'size' ? '표를 추가하면 문서 용량 또는 블록 수 한도를 넘습니다. 붙여넣을 데이터를 줄여 주세요.'
      : '처음 선택한 블록의 위치를 확인할 수 없습니다. 데이터를 유지한 채 다른 위치를 선택할 수 있습니다.');
  }

  const cellClass = 'h-auto min-w-16 max-w-56 border border-border-subtle px-2 py-1.5 text-left align-top text-base font-normal whitespace-pre-wrap [overflow-wrap:anywhere]';
  return <>
    <Button ref={opener} type="button" variant="ghost" size="icon-sm" className={docsToolbarButtonClass} aria-label="표 데이터 붙여넣기" title="표 데이터 붙여넣기"
      disabled={!canEdit || phase !== 'idle'} onMouseDown={event => event.preventDefault()} onClick={startReview}>
      <ClipboardPaste aria-hidden="true" />
    </Button>
    {phase === 'position' && <span className="inline-flex flex-wrap items-center gap-1.5" role="group" aria-label="표 삽입 위치">
      <span>표를 넣을 블록에 커서를 두세요.</span>
      <Button type="button" variant="outline" className={docsToolbarActionClass} disabled={!canEdit}
        onMouseDown={event => event.preventDefault()} onClick={startReview}>이 위치에서 표 검토</Button>
      <Button type="button" variant="outline" className={docsToolbarActionClass} onClick={cancel}>표 입력 취소</Button>
    </span>}
    {phase !== 'review' && error && <span role="alert">{error}</span>}
    <Dialog open={phase === 'review'} onOpenChange={open => { if (!open) cancel(); }}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} className={`${docsDialogClass} w-[min(42rem,calc(100vw-1.5rem))]`}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()} onEscapeKeyDown={keepEscapeInside}>
        <form className={docsDialogFrameClass} onSubmit={insert}>
          <header className={docsDialogHeaderClass}>
            <DialogTitle className={docsDialogTitleClass}>표 데이터 붙여넣기</DialogTitle>
            <Button type="button" variant="ghost" size="icon" aria-label="표 입력 닫기" onClick={cancel}><X aria-hidden="true" /></Button>
          </header>
          <div className={`${docsDialogBodyClass} grid content-start gap-3`}>
            <p id={note} className="m-0">스프레드시트에서 복사한 셀이나 탭으로 구분한 데이터를 입력하세요. 최대 {maxRows}행, {maxColumns}열을 현재 블록 뒤에 넣습니다.</p>
            <label className={docsFieldLabelClass}>표 데이터
              <Textarea ref={input} className="text-sm" rows={5} value={text} spellCheck={false} aria-describedby={note}
                onChange={event => { setText(event.currentTarget.value); setError(''); }} />
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={header} onCheckedChange={checked => setHeader(checked === true)} />첫 행을 머리글로 사용
            </label>
            {parsed.kind === 'error' && <p className="m-0 text-sm text-danger-fg" role="alert">{parsed.message}</p>}
            {parsed.kind === 'ready' && <>
              <p className="m-0" role="status">{parsed.rows.length}행 · {parsed.columns}열</p>
              <div className="max-h-64 overflow-auto rounded-md border border-border-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current" role="region" tabIndex={0} aria-label="표 데이터 미리보기">
                <Table aria-label="삽입할 표" containerClassName="overflow-visible" className="min-w-full">
                  {header && <TableHeader><TableRow className="hover:bg-transparent">{parsed.rows[0].map((cell, index) => <TableHead scope="col" key={index} className={`${cellClass} bg-layer-1 font-semibold text-fg-primary`}>{cell}</TableHead>)}</TableRow></TableHeader>}
                  <TableBody>{parsed.rows.slice(header ? 1 : 0).map((row, rowIndex) => <TableRow key={rowIndex} className="hover:bg-transparent">
                    {row.map((cell, index) => <TableCell key={index} className={cellClass}>{cell}</TableCell>)}
                  </TableRow>)}</TableBody>
                </Table>
              </div>
            </>}
            {error && <p className="m-0 text-sm text-danger-fg" role="alert">{error}</p>}
          </div>
          <footer className={docsDialogFooterClass}>
            <Button type="button" variant="outline" onClick={editPosition}>다른 위치 선택</Button>
            <Button type="submit" disabled={!canEdit || parsed.kind !== 'ready'}>표 삽입</Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
