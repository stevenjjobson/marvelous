import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FileText, X } from 'lucide-react';
import { useRecentStore, type RecentDoc } from '../stores/recentStore';
import { openFileByPath } from '../lib/open-file';
import { basename, dirname } from '../lib/path';
import { chooseDocument } from './choose-document';
import mark from '../assets/branding/mark.png';

/** Enough to find yesterday's document again. */
const SHOWN = 12;

/** What the window shows with no document open: a way to open one, and the
 *  documents opened lately. */
export function ViewerStart() {
  const docs = useRecentStore((s) => s.docs).slice(0, SHOWN);

  return (
    <div className="h-full overflow-auto">
      <div className="w-full max-w-[560px] mx-auto px-6 py-14 flex flex-col gap-6">
        <div className="flex items-center gap-3">
          <img src={mark} alt="" draggable={false} className="h-8 w-auto" />
          <div>
            <h1 className="text-[15px] font-medium text-[var(--color-text-primary)]">Open a document</h1>
            <p className="text-[12px] text-[var(--color-text-secondary)]">
              Markdown, pictures, sound, video and PDF. Drop a file anywhere in this window to open it.
            </p>
          </div>
        </div>

        <div>
          <button
            onClick={() => void chooseDocument()}
            className="flex items-center gap-2 px-3 py-1.5 text-[12px] rounded-[var(--radius-md)] border border-[var(--color-accent)] text-[var(--color-text-primary)] bg-[var(--color-accent-muted)] hover:bg-[var(--color-bg-hover)] cursor-pointer transition-colors"
          >
            Open a file
            <kbd className="px-1 py-[1px] text-[10px] font-mono rounded border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)]">
              Ctrl+O
            </kbd>
          </button>
        </div>

        <section className="flex flex-col">
          <h2 className="px-2 pb-1 text-[11px] font-medium text-[var(--color-text-primary)]">Recent documents</h2>
          {docs.length === 0 ? (
            <p className="px-2 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
              Documents you open will be listed here.
            </p>
          ) : docs.map((d) => <Row key={d.path} doc={d} />)}
        </section>
      </div>
    </div>
  );
}

function Row({ doc }: { doc: RecentDoc }) {
  const forget = useRecentStore((s) => s.forget);
  const [gone, setGone] = useState(false);

  const open = async () => {
    if (gone) { forget(doc.path); return; }
    // Opening says nothing when it fails, and this list is how a file that has
    // since been moved or deleted gets noticed.
    if (!(await invoke('file_facts', { path: doc.path }))) { setGone(true); return; }
    await openFileByPath(doc.path);
  };

  return (
    <div className="group flex items-center rounded-[var(--radius-sm)] hover:bg-[var(--color-bg-hover)]">
      <button
        onClick={() => void open()}
        title={gone ? `${doc.path} is no longer there. Click again to remove it.` : doc.path}
        className={`flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left cursor-pointer ${gone ? 'opacity-60' : ''}`}
      >
        <FileText size={13} className="shrink-0 text-[var(--color-text-muted)]" />
        <span className="shrink-0 max-w-[55%] truncate text-[12px] text-[var(--color-text-primary)]">
          {basename(doc.path)}
        </span>
        <span className="flex-1 min-w-0 truncate text-[11px] text-[var(--color-text-muted)]">
          {gone ? 'no longer there, click to remove' : dirname(doc.path)}
        </span>
      </button>
      <button
        onClick={() => forget(doc.path)}
        title="Remove from this list"
        className="shrink-0 p-1.5 opacity-0 group-hover:opacity-100 focus:opacity-100 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
      >
        <X size={12} />
      </button>
    </div>
  );
}
