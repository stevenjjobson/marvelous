import { lazy, Suspense, useMemo } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { open as openExternal } from '@tauri-apps/plugin-shell';
import { useFileOperations } from '../../hooks/useFileOperations';
import { TABLE_CELL_MAX_CH } from '../../lib/table-layout';
import { wikilinkRe, resolveWikilink } from '../../lib/wikilink';

// mermaid is ~550 KB gz and only needed when markdown contains a mermaid
// code fence. Lazy-load so the dependency is pulled on first render of a
// mermaid block, not on app startup.
const MermaidBlock = lazy(() =>
  import('./MermaidBlock').then((m) => ({ default: m.MermaidBlock })),
);
import { useWorkspaceStore } from '../../stores/workspaceStore';

interface MarkdownPreviewProps {
  content: string;
}

/**
 * GitHub-style heading slug for anchor links — shared by the preview (sets each
 * heading `id`) and the OutlineBar (computes the scroll target). Inline markdown
 * markers are stripped first so the slug is identical whether computed from the
 * preview's RENDERED children or the parser's VERBATIM source text. Phase 14.3 Track 5b.
 */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [label](url) -> label
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Flatten react-markdown heading children (strings + nested inline nodes) to plain text. */
function childrenToText(node: ReactNode): string {
  if (node == null || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(childrenToText).join('');
  if (typeof node === 'object' && 'props' in node) {
    return childrenToText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

const WIKI_PREFIX = 'marvelous-wiki:';

/**
 * Preprocess wikilinks before handing the body to react-markdown.
 * Supports `[[Note Name]]` and `[[Note Name|Display Text]]`. The wikilinks
 * become regular markdown links with a `marvelous-wiki:` href that the custom
 * `a` component renderer detects and turns into a clickable button.
 */
function preprocessWikilinks(body: string): string {
  return body.replace(wikilinkRe(), (_, target: string, display?: string) => {
    const trimmedTarget = target.trim();
    const text = (display || trimmedTarget).trim();
    return `[${text}](${WIKI_PREFIX}${encodeURIComponent(trimmedTarget)})`;
  });
}


export function MarkdownPreview({ content }: MarkdownPreviewProps) {
  const { openFileInEditor } = useFileOperations();
  // Content arrives DFD-stripped from the store boundary — no re-strip.
  const processed = useMemo(() => preprocessWikilinks(content), [content]);

  /**
   * Resolve a wikilink target against the workspace markdown list and open
   * it. Targets may carry a `#heading` suffix — resolution keys on the stem.
   *
   * Shares the editor's rule via lib/wikilink, which also gains this side the
   * tolerant spaces-hyphens-underscores fallback it never had: `[[Some Note]]`
   * opened from the editor but not from here.
   */
  async function resolveAndOpen(target: string) {
    const match = resolveWikilink(target, useWorkspaceStore.getState().markdownFiles);
    if (match) {
      await openFileInEditor(match.path);
    } else {
      console.warn(`Wikilink target not found: ${target}`);
    }
  }

  return (
    <div
      data-zoom-region="preview"
      className="p-6 prose-custom"
      style={{ fontFamily: 'var(--font-preview)', zoom: 'var(--preview-zoom, 1)' }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '');
            if (match?.[1] === 'mermaid') {
              return (
                <Suspense fallback={<pre className="text-xs text-[var(--color-text-muted)]">Loading diagram…</pre>}>
                  <MermaidBlock code={String(children).trim()} />
                </Suspense>
              );
            }
            if (match) {
              return (
                <pre className="bg-[var(--color-bg-primary)] rounded-[var(--radius-md)] p-4 overflow-x-auto" style={{ fontFamily: 'var(--font-editor)' }}>
                  <code className={className} {...props}>{children}</code>
                </pre>
              );
            }
            return (
              <code className="bg-[var(--color-bg-primary)] px-1.5 py-0.5 rounded-[var(--radius-sm)] text-[var(--color-accent)] text-[12px]" style={{ fontFamily: 'var(--font-editor)' }} {...props}>
                {children}
              </code>
            );
          },
          h1: ({ children }) => <h1 id={slugifyHeading(childrenToText(children))} className="text-2xl font-bold text-[var(--color-text-primary)] mt-6 mb-3 pb-2 border-b border-[var(--color-border)] scroll-mt-4">{children}</h1>,
          h2: ({ children }) => <h2 id={slugifyHeading(childrenToText(children))} className="text-xl font-semibold text-[var(--color-text-primary)] mt-5 mb-2 scroll-mt-4">{children}</h2>,
          h3: ({ children }) => <h3 id={slugifyHeading(childrenToText(children))} className="text-lg font-semibold text-[var(--color-text-primary)] mt-4 mb-2 scroll-mt-4">{children}</h3>,
          h4: ({ children }) => <h4 id={slugifyHeading(childrenToText(children))} className="text-base font-semibold text-[var(--color-text-primary)] mt-3 mb-1.5 scroll-mt-4">{children}</h4>,
          h5: ({ children }) => <h5 id={slugifyHeading(childrenToText(children))} className="text-sm font-semibold text-[var(--color-text-secondary)] mt-3 mb-1 scroll-mt-4">{children}</h5>,
          h6: ({ children }) => <h6 id={slugifyHeading(childrenToText(children))} className="text-sm font-medium text-[var(--color-text-muted)] mt-2 mb-1 scroll-mt-4">{children}</h6>,
          p: ({ children }) => <p className="text-sm text-[var(--color-text-secondary)] mb-3 leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="list-disc list-inside text-sm text-[var(--color-text-secondary)] mb-3 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal list-inside text-sm text-[var(--color-text-secondary)] mb-3 space-y-1">{children}</ol>,
          a: ({ children, href }) => {
            if (href?.startsWith(WIKI_PREFIX)) {
              const target = decodeURIComponent(href.slice(WIKI_PREFIX.length));
              return (
                <button
                  type="button"
                  onClick={(e) => { e.preventDefault(); void resolveAndOpen(target); }}
                  title={`Open note: ${target}`}
                  className="text-[var(--color-accent)] hover:text-[var(--color-accent-hover)] underline decoration-dashed underline-offset-2 cursor-pointer bg-transparent border-0 p-0 font-inherit"
                >
                  {children}
                </button>
              );
            }
            // External http(s) links — hand off to the OS default
            // browser via shell.open. A naked <a href> in the Tauri
            // webview navigates the whole app away (or, with target=
            // _blank, opens fullscreen-with-no-chrome inside the
            // webview). Neither is what the user expects when they
            // click a link in feed-item / extracted-document content.
            if (href && /^https?:\/\//i.test(href)) {
              return (
                <a
                  href={href}
                  onClick={(e) => {
                    e.preventDefault();
                    void openExternal(href);
                  }}
                  className="text-[var(--color-accent)] hover:text-[var(--color-accent-hover)] underline cursor-pointer"
                >
                  {children}
                </a>
              );
            }
            return <a href={href} className="text-[var(--color-accent)] hover:text-[var(--color-accent-hover)] underline">{children}</a>;
          },
          blockquote: ({ children }) => <blockquote className="border-l-3 border-[var(--color-accent)] pl-4 italic text-[var(--color-text-muted)] my-3">{children}</blockquote>,
          // w-max, not w-full: a table forced to 100% can never exceed its
          // container, so the overflow-x on the wrapper had nothing to scroll and
          // auto table layout wrapped every cell to fit instead. Sizing to content
          // and capping individual cells (TABLE_CELL_MAX_CH) lets a many-column
          // data table scroll with its rows aligned while a prose table still fits.
          // w-0 min-w-full seals the scroll at the table (see cm-lp-table-scroll):
          // without it the table's max-content width inflates the prose column and
          // paragraphs outside the table stop wrapping at the pane edge.
          table: ({ children }) => <div className="w-0 min-w-full overflow-x-auto mb-3"><table className="w-max max-w-none text-sm border-collapse">{children}</table></div>,
          th: ({ children }) => <th style={{ maxWidth: `${TABLE_CELL_MAX_CH}ch` }} className="border border-[var(--color-border)] px-3 py-1.5 bg-[var(--color-bg-secondary)] text-left font-semibold text-[var(--color-text-primary)]">{children}</th>,
          td: ({ children }) => <td style={{ maxWidth: `${TABLE_CELL_MAX_CH}ch` }} className="border border-[var(--color-border)] px-3 py-1.5 text-[var(--color-text-secondary)]">{children}</td>,
          hr: () => <hr className="border-[var(--color-border)] my-6" />,
        }}
      >{processed}</ReactMarkdown>
    </div>
  );
}
