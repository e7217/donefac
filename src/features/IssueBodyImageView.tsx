'use client';

import { createContext, useContext } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { ImageOff, LoaderCircle, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';

export const IssueBodyUploadContext = createContext<{ retry(uploadId: string): void; remove(uploadId: string): void } | null>(null);

export function IssueBodyImageView({ node, selected, editor }: NodeViewProps) {
  const uploads = useContext(IssueBodyUploadContext);
  const { src, alt, uploadId, uploadState } = node.attrs as { src: string; alt: string | null; uploadId: string | null; uploadState: string | null };
  const pending = uploadState === 'uploading';
  const failed = uploadState === 'error';

  if (!pending && !failed) {
    return <NodeViewWrapper as="figure" className="m-0 my-3" data-drag-handle>
      {/* eslint-disable-next-line @next/next/no-img-element -- attachment content served by the app, not a static asset */}
      <img src={src} alt={alt ?? ''} draggable={false}
        className={cn('block h-auto max-w-full rounded-md', selected && 'outline-2 outline-offset-2 outline-ring')} />
    </NodeViewWrapper>;
  }

  return <NodeViewWrapper as="figure" contentEditable={false} data-uploading={pending ? '' : undefined} data-upload-error={failed ? '' : undefined}
    className={cn('m-0 my-3 flex flex-col gap-2 rounded-md border p-3', failed ? 'border-danger-border bg-danger-subtle' : 'border-border-subtle bg-layer-1',
      selected && 'outline-2 outline-offset-2 outline-ring')}>
    {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the file being uploaded */}
    {pending && src && <img src={src} alt="" draggable={false} className="block h-auto max-h-60 max-w-full rounded-sm opacity-60" />}
    {pending
      ? <span className="flex items-center gap-1.5 text-sm text-fg-secondary" role="status">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />{alt ? `${alt} 이미지를 올리는 중…` : '이미지를 올리는 중…'}
      </span>
      : <div className="flex flex-wrap items-center gap-2" role="alert">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm text-danger-fg">
          <ImageOff className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{alt ? `${alt} 이미지를 올리지 못했습니다.` : '이미지를 올리지 못했습니다.'}</span>
        </span>
        {uploadId && uploads && editor.isEditable && <span className="flex gap-1">
          <Button type="button" size="sm" variant="outline" onClick={() => uploads.retry(uploadId)}><RotateCcw aria-hidden="true" />다시 시도</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => uploads.remove(uploadId)}><Trash2 aria-hidden="true" />삭제</Button>
        </span>}
      </div>}
  </NodeViewWrapper>;
}
