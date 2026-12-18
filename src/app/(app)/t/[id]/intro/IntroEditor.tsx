"use client";

import { useEffect, useId, useRef, useState } from 'react';
import { EditorContent, Node, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Button, Callout, Card, Dialog, Field, IconButton, Input } from '@/ds';
import { ProductDialog } from '@/components/ProductDialog';
import { INTRO_ASSET_LIMIT, introLinkFromInput, introOwnerMediaPath, isIntroAssetId, youtubeIdFromInput, type IntroContent } from '@/lib/intro/content';
import { fromEditorDocument, sanitizeIntroPaste, toEditorDocument } from './editor-document';
import { introUploadRequest, resizeIntroFile, sendIntroImage, uploadMessages } from './editor-upload';
import styles from './editor.module.css';

type Status = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
type Progress = { file: string; percent: number; canceled?: boolean };
interface Upload {
  assetId?: string;
  canceled: boolean;
  abort?: () => void;
}

function ImageBlock({ node, extension, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const [editAlt, setEditAlt] = useState(false);
  const id = useId();
  return <NodeViewWrapper className={styles.imageBlock} data-selected={selected || undefined} contentEditable={false}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={introOwnerMediaPath(extension.options.tournamentId, node.attrs.assetId)} alt={node.attrs.alt} />
    <div className={styles.imageControls}>
      <IconButton size="sm" variant="ghost" icon="pencil" aria-label="編輯替代文字" onClick={() => setEditAlt(true)} />
      <IconButton size="sm" variant="ghost" icon="trash-2" aria-label="刪除圖片" onClick={deleteNode} />
    </div>
    <Dialog title="圖片替代文字" open={editAlt} onClose={() => setEditAlt(false)}
      footer={<Button onClick={() => setEditAlt(false)}>完成</Button>}>
      <Field label="替代文字" htmlFor={id}>
        <Input id={id} value={node.attrs.alt} onChange={(event) => updateAttributes({ alt: event.target.value })} />
      </Field>
    </Dialog>
  </NodeViewWrapper>;
}

const Image = Node.create({
  name: 'introImage', group: 'block', atom: true, draggable: true,
  addOptions: () => ({ tournamentId: '' }),
  addAttributes: () => ({ assetId: { default: '' }, alt: { default: '' } }),
  renderHTML: () => ['div', { 'data-intro-image': '' }],
  addNodeView: () => ReactNodeViewRenderer(ImageBlock),
});

function VideoBlock({ deleteNode }: NodeViewProps) {
  return <NodeViewWrapper className={styles.videoBlock} contentEditable={false}>
    <span>YouTube 影片</span><IconButton size="sm" variant="ghost" icon="trash-2" aria-label="刪除影片" onClick={deleteNode} />
  </NodeViewWrapper>;
}

const Video = Node.create({
  name: 'introVideo', group: 'block', atom: true,
  addAttributes: () => ({ videoId: { default: '' } }),
  renderHTML: () => ['div', { 'data-intro-video': '' }],
  addNodeView: () => ReactNodeViewRenderer(VideoBlock),
});

interface Props {
  tournamentId: string;
  content: IntroContent;
  assetCount: number | null;
  status: Status;
  switching: boolean;
  onChange: (content: IntroContent) => void;
  onSave: () => void;
  onCount: (count?: number) => void;
}

export default function IntroEditor({ tournamentId, content, assetCount, status, switching, onChange, onSave, onCount }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useRef<Upload | null>(null);
  const startFiles = useRef<(files: File[]) => Promise<void>>(async () => {});
  const [progress, setProgress] = useState<Progress | null>(null);
  const [errors, setErrors] = useState<{ file: string; message: string }[]>([]);
  const [dialog, setDialog] = useState<'heading' | 'list' | 'link' | 'youtube' | null>(null);
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const urlId = useId();
  const urlErrorId = `${urlId}-error`;
  const full = assetCount === null || assetCount >= INTRO_ASSET_LIMIT;
  const uploadPath = `/t/${tournamentId}/intro/upload`;
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [StarterKit.configure({
      blockquote: false, code: false, codeBlock: false, horizontalRule: false, italic: false,
      strike: false, underline: false, heading: { levels: [2, 3, 4] },
      link: { autolink: false, linkOnPaste: false, openOnClick: false, protocols: ['https'] },
    }), TableKit.configure({ table: { resizable: false } }), Image.configure({ tournamentId }), Video],
    content: toEditorDocument(content),
    onUpdate: ({ editor }) => onChange(fromEditorDocument(editor.getJSON())),
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': '宣傳與活動內文', 'aria-multiline': 'true' },
      transformPastedHTML: sanitizeIntroPaste,
      handlePaste: (view, event, slice) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'));
        if (files.length > 0) {
          event.preventDefault();
          void startFiles.current(files);
          return true;
        }
        const text = event.clipboardData?.getData('text/plain');
        if (slice.size === 0 && text) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(text));
          return true;
        }
        return false;
      },
      handleDrop: (_view, event, _slice, moved) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!moved && files.length) {
          event.preventDefault();
          void startFiles.current(files);
          return true;
        }
        return false;
      },
    },
  });

  async function discard(id: string) {
    try {
      const result = await introUploadRequest(`${uploadPath}/cancel`, { 'x-intro-asset': id });
      onCount(result.count);
    } catch { onCount(); }
  }

  useEffect(() => {
    startFiles.current = async (files) => {
      if (!editor || upload.current || switching) return;
      setErrors([]);
      const operation: Upload = { canceled: false };
      let previousAssetId: string | undefined;
      upload.current = operation;
      try {
        for (const file of files) {
          operation.assetId = undefined;
          operation.abort = undefined;
          if (full) {
            setErrors((items) => [...items, { file: file.name, message: uploadMessages.full }]);
            continue;
          }
          setProgress({ file: file.name, percent: 0 });
          try {
            const { body, extension } = await resizeIntroFile(file);
            if (operation.canceled) break;
            const reservation = await introUploadRequest(`${uploadPath}/reserve`, { 'x-intro-request': crypto.randomUUID() });
            if (!isIntroAssetId(reservation.assetId)) throw new Error('unavailable');
            operation.assetId = reservation.assetId;
            if (operation.canceled) { void discard(reservation.assetId); break; }
            onCount(reservation.count);
            const sender = sendIntroImage(uploadPath, reservation.assetId, body, extension, (percent) => {
              if (!operation.canceled) setProgress({ file: file.name, percent });
            });
            operation.abort = sender.abort;
            const result = await sender.result;
            if (operation.canceled) break;
            onCount(result.count);
            // Tiptap may select the inserted image. Insert after it to avoid replacing it.
            let insertAfter: number | undefined;
            if (previousAssetId !== undefined) {
              editor.state.doc.descendants((node, position) => {
                if (node.type.name === 'introImage' && node.attrs.assetId === previousAssetId) {
                  insertAfter = position + node.nodeSize;
                }
              });
            }
            const image = { type: 'introImage', attrs: { assetId: result.assetId, alt: '' } };
            const chain = editor.chain().focus();
            const added = (insertAfter === undefined ? chain.insertContent(image) : chain.insertContentAt(insertAfter, image)).run();
            if (!added) throw new Error('unavailable');
            previousAssetId = result.assetId;
            operation.assetId = undefined;
          } catch (error) {
            if (operation.canceled) break;
            if (operation.assetId) void discard(operation.assetId);
            const message = error instanceof Error && Object.hasOwn(uploadMessages, error.message) ? uploadMessages[error.message] : '無法完成上傳，請稍後再試';
            setErrors((items) => [...items, { file: file.name, message }]);
            onCount();
          }
        }
      } finally {
        if (upload.current === operation) upload.current = null;
        if (!operation.canceled) setProgress(null);
      }
    };
  });

  useEffect(() => { editor?.setEditable(!switching, false); }, [editor, switching]);
  useEffect(() => () => {
    const operation = upload.current;
    if (operation) { operation.canceled = true; operation.abort?.(); }
  }, []);

  function cancelUpload() {
    const operation = upload.current;
    if (!operation) return;
    operation.canceled = true;
    upload.current = null;
    setProgress((result) => result && { ...result, canceled: true });
    if (operation.assetId) void discard(operation.assetId);
    operation.abort?.();
  }

  function open(kind: NonNullable<typeof dialog>, trigger: HTMLButtonElement) {
    // ProductDialog restores the active element, including on browsers that don't focus a clicked button.
    trigger.focus({ preventScroll: true });
    setUrl(kind === 'link' ? String(editor?.getAttributes('link').href ?? '') : '');
    setUrlError(null);
    setDialog(kind);
  }

  function insert() {
    if (!editor) return;
    // Commands use the stored TipTap selection. A queued focus() would steal the restored toolbar focus.
    if (dialog === 'youtube') {
      const videoId = youtubeIdFromInput(url);
      if (!videoId) { setUrlError('請輸入有效的 YouTube 影片網址'); return; }
      editor.commands.insertContent({ type: 'introVideo', attrs: { videoId } });
    } else {
      const href = introLinkFromInput(url);
      if (!href) { setUrlError('請輸入完整的 HTTPS 網址'); return; }
      const chain = editor.chain();
      if (editor.state.selection.empty && !editor.isActive('link')) {
        chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
      } else chain.extendMarkRange('link').setLink({ href }).run();
    }
    setDialog(null);
  }

  const disabled = !editor || switching;
  const busy = progress !== null && !progress.canceled;
  const uploadDisabled = disabled || busy || full;
  return <Card padding="0" className={styles.card}>
    <div className={styles.header}>
      <h3>宣傳與活動</h3><span className={styles.count} data-full={full || undefined}>圖片 {assetCount ?? '—'}／20</span>
    </div>
    <div className={styles.toolbar} role="group" aria-label="格式">
      <Button size="sm" variant="ghost" aria-label="標題" aria-haspopup="dialog" disabled={disabled} onClick={(event) => open('heading', event.currentTarget)}>H</Button>
      <Button size="sm" variant="ghost" aria-label="粗體" disabled={disabled} onClick={() => editor?.chain().focus().toggleBold().run()}>B</Button>
      <IconButton size="sm" variant="ghost" icon="list" aria-label="清單" aria-haspopup="dialog" disabled={disabled} onClick={(event) => open('list', event.currentTarget)} />
      <IconButton size="sm" variant="ghost" icon="link" aria-label="連結" aria-haspopup="dialog" disabled={disabled} onClick={(event) => open('link', event.currentTarget)} />
      <IconButton size="sm" variant="ghost" icon="image" aria-label="圖片" disabled={uploadDisabled} onClick={() => fileInput.current?.click()} />
      <IconButton size="sm" variant="ghost" icon="table" aria-label="表格" disabled={disabled}
        onClick={() => editor?.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run()} />
      <IconButton size="sm" variant="ghost" icon="square-play" aria-label="YouTube 影片" aria-haspopup="dialog" disabled={disabled} onClick={(event) => open('youtube', event.currentTarget)} />
      <input type="file" ref={fileInput} accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="選擇圖片"
        onChange={(event) => { void startFiles.current(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    </div>
    {progress && <div className={styles.progress} role="status">
      <span>{progress.file}</span><span>{progress.canceled ? '已取消上傳' : `上傳中 ${progress.percent}%`}</span>
      {!progress.canceled && <><progress max="100" value={progress.percent} aria-label="上傳進度" />
        <Button variant="secondary" size="sm" onClick={cancelUpload}>取消</Button></>}
    </div>}
    {errors.length > 0 && <div className={styles.errors}><Callout tone="danger" role="alert" title={`無法上傳 ${errors.length} 張圖片`}
      body={<ul>{errors.map(({ file, message }, index) => <li key={index}>{file}：{message}</li>)}</ul>} /></div>}
    <div className={styles.document}><EditorContent editor={editor} /></div>
    <div className={styles.footer}>
      <span role="status">{status === 'saving' ? '儲存中' : status === 'saved' ? '已儲存' : status === 'dirty' ? '有未儲存的變更' : ''}</span>
      <Button size="sm" variant="secondary" disabled={disabled || status === 'idle' || status === 'saved'} loading={status === 'saving'} onClick={onSave}>儲存</Button>
    </div>
    <ProductDialog open={dialog !== null} width={440} onClose={() => setDialog(null)} title={dialog === 'heading' ? '標題' : dialog === 'list' ? '清單' : dialog === 'link' ? '連結' : 'YouTube 影片'}>
      {dialog === 'heading' ? <div className={styles.choices}>
        <Button variant="secondary" onClick={() => { editor?.commands.setParagraph(); setDialog(null); }}>內文</Button>
        {([2, 3, 4] as const).map((level) => <Button key={level} variant="secondary"
          onClick={() => { editor?.commands.setHeading({ level }); setDialog(null); }}>標題 {level}</Button>)}
      </div> : dialog === 'list' ? <div className={styles.choices}>
        <Button variant="secondary" onClick={() => { editor?.commands.toggleBulletList(); setDialog(null); }}>項目清單</Button>
        <Button variant="secondary" onClick={() => { editor?.commands.toggleOrderedList(); setDialog(null); }}>編號清單</Button>
      </div> : <form onSubmit={(event) => { event.preventDefault(); insert(); }}>
        <Field label="網址" htmlFor={urlId}>
          <Input id={urlId} inputMode="url" value={url} invalid={Boolean(urlError)} aria-invalid={urlError ? true : undefined}
            aria-describedby={urlError ? urlErrorId : undefined} onChange={(event) => { setUrl(event.target.value); setUrlError(null); }} />
          {urlError && <span id={urlErrorId} className={styles.urlError} role="alert">{urlError}</span>}
        </Field>
        <div className={styles.choices}>
          <Button type="submit">插入</Button>
          {dialog === 'link' && <Button type="button" variant="secondary" onClick={() => { editor?.chain().extendMarkRange('link').unsetLink().run(); setDialog(null); }}>移除連結</Button>}
        </div>
      </form>}
    </ProductDialog>
  </Card>;
}
