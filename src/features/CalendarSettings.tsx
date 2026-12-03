'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CalendarDays, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { FeatureProps, WorkCalendar } from '../../shared/types';
import { api, patch } from '../lib/api';
import { afterAcceptedNavigation, isSettingsSectionNavigation } from '../lib/navigation';
import { errorMessage } from './schedule-utils';
import { cn } from '@/src/lib/utils';
import { Button } from '@/src/components/ui/button';
import { Checkbox } from '@/src/components/ui/checkbox';
import { Input } from '@/src/components/ui/input';
import { NativeSelect } from '@/src/components/ui/native-select';
import { SettingsCard, settingsError, settingsFieldLabel } from './settings-card';

const note = 'mt-2 mb-0 text-xs leading-[1.8] text-fg-tertiary';

const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
type CalendarDraft = Pick<WorkCalendar, 'name' | 'workingWeekdays' | 'exceptions'>;
const draftOf = (calendar: WorkCalendar): CalendarDraft => ({ name: calendar.name, workingWeekdays: [...calendar.workingWeekdays], exceptions: calendar.exceptions.map(value => ({ ...value })) });

export function CalendarSettings(props: FeatureProps) {
  if (!props.data.projects.some(project => project.id === props.projectId)) return <SettingsCard className="mb-0 px-6 py-5.5 max-[700px]:p-5"><h2 className="m-0 text-lg">업무 달력</h2><p className={note}>프로젝트를 선택하면 근무 요일과 날짜 예외를 관리할 수 있습니다.</p></SettingsCard>;
  return <ProjectCalendar key={`${props.projectId}:${props.actorId}`} {...props} />;
}

function ProjectCalendar({ data, projectId, refresh, notify }: FeatureProps) {
  const current = useMemo(() => data.calendars?.find(value => value.projectId === projectId) || { id: projectId, projectId, name: '기본 업무 달력', workingWeekdays: [1, 2, 3, 4, 5], exceptions: [], version: 1, updatedAt: '' }, [data.calendars, projectId]);
  const [draft, setDraft] = useState<CalendarDraft>(() => draftOf(current));
  const [baseline, setBaseline] = useState<CalendarDraft>(() => draftOf(current));
  const [version, setVersion] = useState(current.version);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false), dirtyRef = useRef(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  if (current.version > version && !dirty && !saving) { setDraft(draftOf(current)); setBaseline(draftOf(current)); setVersion(current.version); setError(''); }
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  useEffect(() => {
    const guard = (event: Event) => {
      if (event.defaultPrevented) return;
      if (savingRef.current) { event.preventDefault(); notify('달력 저장이 끝난 뒤 이동해 주세요.', 'error'); }
      else if (isSettingsSectionNavigation(event)) return;
      else if (dirtyRef.current) {
        if (!window.confirm('저장하지 않은 업무 달력 변경을 버리고 이동할까요?')) event.preventDefault();
        else afterAcceptedNavigation(event, () => { dirtyRef.current = false; setDraft(draftOf({ ...current, ...baseline })); setError(''); });
      }
    };
    const unload = (event: BeforeUnloadEvent) => { if (savingRef.current || dirtyRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('donefac:navigate', guard); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('donefac:navigate', guard); window.removeEventListener('beforeunload', unload); };
  }, [baseline, current, notify]);
  function toggleDay(day: number) { setDraft(previous => ({ ...previous, workingWeekdays: previous.workingWeekdays.includes(day) ? previous.workingWeekdays.filter(value => value !== day) : [...previous.workingWeekdays, day].sort() })); }
  async function save(event: FormEvent) {
    event.preventDefault(); if (savingRef.current) return; setError('');
    if (!draft.workingWeekdays.length) { setError('근무 요일을 하나 이상 선택하세요.'); return; }
    if (new Set(draft.exceptions.map(value => value.date)).size !== draft.exceptions.length) { setError('예외 날짜가 중복되었습니다. 날짜당 하나의 규칙을 입력하세요.'); return; }
    savingRef.current = true; setSaving(true);
    try { const saved = await patch<WorkCalendar>(`/projects/${projectId}/calendar`, { ...draft, expectedVersion: version }); setDraft(draftOf(saved)); setBaseline(draftOf(saved)); setVersion(saved.version); dirtyRef.current = false; await refresh(); notify('업무 달력을 저장했습니다. 기존 업무 날짜는 그대로 유지됩니다.'); }
    catch (err) { setError(errorMessage(err)); } finally { savingRef.current = false; setSaving(false); }
  }
  async function reload() {
    if (savingRef.current || (dirtyRef.current && !window.confirm('작성 중인 달력 변경을 버리고 최신 달력을 불러올까요?'))) return;
    savingRef.current = true; setSaving(true);
    try { const latest = await api<WorkCalendar>(`/projects/${projectId}/calendar`); setDraft(draftOf(latest)); setBaseline(draftOf(latest)); setVersion(latest.version); dirtyRef.current = false; setError(''); await refresh(); }
    catch (err) { setError(errorMessage(err)); } finally { savingRef.current = false; setSaving(false); }
  }
  return <SettingsCard className="mb-0 px-6 py-5.5 max-[700px]:p-5" aria-label="업무 달력 설정">
    <header className="mb-5.5 flex items-start justify-between gap-4.5"><div><h2 className="m-0 flex items-center gap-2 text-lg text-fg-primary"><CalendarDays size={18} />업무 달력</h2><p className={note}>근무 요일과 날짜 예외를 일정 이동 및 자동 계획에 적용합니다.</p></div><Button variant="ghost" disabled={saving} onClick={reload}><RefreshCw size={14} />최신 달력</Button></header>
    {current.version > version && dirty && <p className={cn(settingsError, 'mb-5')} role="alert">다른 작업자가 달력을 변경했습니다. 작성 중인 내용은 버전 {version} 기준으로 유지됩니다.</p>}
    <form onSubmit={save}><fieldset className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0 disabled:opacity-75" disabled={saving}>
      <label className={cn(settingsFieldLabel, 'max-w-[430px]')}>달력 이름<Input aria-label="업무 달력 이름" value={draft.name} maxLength={120} required onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))} /></label>
      <div className="flex gap-2" role="group" aria-label="근무 요일">{WEEKDAYS.map((label, day) => {
        const working = draft.workingWeekdays.includes(day);
        /* Day tile: the Radix checkbox covers the tile invisibly, so the letter is the visible state. */
        return <label key={day} className={cn('relative flex h-10 w-11 cursor-pointer items-center justify-center rounded-md border text-sm has-focus-visible:ring-3 has-focus-visible:ring-ring',
          working ? 'border-brand-border bg-brand-subtle text-brand-fg' : 'border-border-default bg-surface-1 text-fg-tertiary')}>
          <Checkbox aria-label={`${label} 근무`} checked={working} onCheckedChange={() => toggleDay(day)} className="absolute inset-0 size-full cursor-pointer rounded-md border-0 bg-transparent opacity-0" />
          <span aria-hidden="true">{label.slice(0, 1)}</span></label>;
      })}</div>
      <div className="flex items-center justify-between gap-3.5 max-[700px]:flex-col max-[700px]:items-start"><div><h3 className="m-0 text-sm text-fg-secondary">날짜 예외 <span className="ml-1 text-xs text-fg-tertiary">{draft.exceptions.length}</span></h3><p className={note}>지정한 날짜는 위 근무 요일보다 우선합니다. 공휴일은 직접 등록하세요.</p></div><Button variant="outline" type="button" onClick={() => setDraft(previous => ({ ...previous, exceptions: [...previous.exceptions, { date: '', isWorking: false, label: '' }] }))}><Plus size={14} />예외 날짜 추가</Button></div>
      <div className="flex flex-col gap-2">{draft.exceptions.map((exception, index) => <div className="grid grid-cols-[145px_110px_minmax(100px,1fr)_32px] items-center gap-2 max-[700px]:grid-cols-[1fr_1fr_32px]" key={index}><Input className="text-xs" type="date" aria-label={`예외 ${index + 1} 날짜`} value={exception.date} required onChange={event => setDraft(previous => ({ ...previous, exceptions: previous.exceptions.map((value, at) => at === index ? { ...value, date: event.target.value } : value) }))} /><NativeSelect wrapperClassName="w-full" className="text-xs" aria-label={`예외 ${index + 1} 근무 여부`} value={String(exception.isWorking)} onChange={event => setDraft(previous => ({ ...previous, exceptions: previous.exceptions.map((value, at) => at === index ? { ...value, isWorking: event.target.value === 'true' } : value) }))}><option value="false">쉬는 날</option><option value="true">근무일</option></NativeSelect><Input className="text-xs max-[700px]:col-span-2 max-[700px]:row-start-2" aria-label={`예외 ${index + 1} 설명`} placeholder="예: 팀 휴무 · 대체 근무" maxLength={120} value={exception.label} onChange={event => setDraft(previous => ({ ...previous, exceptions: previous.exceptions.map((value, at) => at === index ? { ...value, label: event.target.value } : value) }))} /><Button variant="ghost" size="icon" className="text-fg-tertiary max-[700px]:col-start-3 max-[700px]:row-start-1" type="button" aria-label={`예외 ${index + 1} 삭제`} onClick={() => setDraft(previous => ({ ...previous, exceptions: previous.exceptions.filter((_, at) => at !== index) }))}><Trash2 size={15} /></Button></div>)}{!draft.exceptions.length && <p className="m-0 rounded-md border border-dashed border-border-default bg-layer-1 p-4 text-xs text-fg-tertiary">등록된 예외가 없습니다. 선택한 근무 요일만 적용됩니다.</p>}</div>
      {error && <div className={settingsError} role="alert">{error} 작성 내용은 유지됩니다.</div>}
      <footer className="flex items-center justify-between gap-3.5 border-t border-border-subtle pt-4 max-[700px]:flex-col max-[700px]:items-start"><span className="text-xs text-fg-tertiary">버전 {version} · 날짜 변경은 미리보기 후 별도로 적용합니다.</span><Button type="submit" disabled={saving || !dirty}><Save size={15} />{saving ? '저장 중…' : '업무 달력 저장'}</Button></footer>
    </fieldset></form>
  </SettingsCard>;
}
