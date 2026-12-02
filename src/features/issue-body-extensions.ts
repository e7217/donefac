import type { Extensions } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { IssueBodyImageView } from './IssueBodyImageView';

export const ISSUE_BODY_HEADING_LEVELS = [1, 2, 3] as const;
export type IssueBodyImageState = 'uploading' | 'error';

const savedImageSrc = /^\/api\/attachment(?:s\/[0-9a-f-]{36}\/content|-versions\/[0-9a-f-]{36}\/download)\?inline=1$/iu;
/** Only inline issue attachments are stored as images in issue Markdown. */
export function isSavedIssueImageSrc(src: unknown): boolean {
  return typeof src === 'string' && savedImageSrc.test(src);
}

/** Image node that can also stand for a pasted file whose upload is still running or has failed. */
export const IssueBodyImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      uploadId: { default: null, rendered: false, parseHTML: () => null },
      uploadState: {
        default: null,
        // Copied placeholders never come back as pending uploads.
        parseHTML: () => null,
        renderHTML: (attributes: Record<string, unknown>) => attributes.uploadState === 'uploading' ? { 'data-uploading': '' }
          : attributes.uploadState === 'error' ? { 'data-upload-error': '' } : {},
      },
    };
  },
  parseHTML() {
    // Anything else never reaches the schema; the editor turns it into a link before parsing (see IssueBodyEditor).
    return [{ tag: 'img[src]', getAttrs: element => isSavedIssueImageSrc(element.getAttribute('src')) ? {} : false }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(IssueBodyImageView);
  },
}).configure({ allowBase64: false });

/** Non-collaborative editor schema limited to blocks that round-trip through issue Markdown. */
export function issueBodyExtensions(options: { placeholder: string }): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [...ISSUE_BODY_HEADING_LEVELS] },
      underline: false,
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: 'https' },
    }),
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    IssueBodyImage,
    Placeholder.configure({ placeholder: options.placeholder }),
  ];
}
