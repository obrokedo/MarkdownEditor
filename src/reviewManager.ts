/**
 * reviewManager.ts
 *
 * Central orchestrator. Owns:
 *   - The vscode.CommentController (one instance, serves all markdown files)
 *   - Per-document FileReviewData (parsed from each file)
 *   - A WeakMap sidecar linking live vscode.CommentThread → our thread id
 *   - A WeakMap sidecar linking live vscode.Comment → our comment id
 *   - Debounced re-anchor logic on document change
 *   - Write-guard to ignore document change events caused by our own writes
 */

import * as vscode from 'vscode';
import * as os     from 'os';
import { randomUUID } from 'crypto';
import { CommentStore }  from './commentStore';
import { AnchorEngine }  from './anchorEngine';
import { ReviewThread, ReviewComment, FileReviewData } from './types';

// ── Custom comment class ─────────────────────────────────────────────────────

/**
 * We extend vscode.Comment with `commentId` (our stable id) and `savedBody`
 * (the body at the time editing started, so we can restore on cancel).
 * We also set `parent` manually so commands can reach the owning thread.
 */
export class MdComment implements vscode.Comment {
  public savedBody: string | vscode.MarkdownString;

  constructor(
    public readonly commentId: string,
    public body: string | vscode.MarkdownString,
    public mode: vscode.CommentMode,
    public author: vscode.CommentAuthorInformation,
    public timestamp: Date | undefined,
    public contextValue: string | undefined,
    /** Set manually; VS Code passes back the whole object in command handlers */
    public parent?: vscode.CommentThread,
  ) {
    this.savedBody = body;
  }
}

// ── ReviewManager ────────────────────────────────────────────────────────────

export class ReviewManager {

  private readonly controller: vscode.CommentController;
  private readonly store  = new CommentStore();
  private readonly anchor = new AnchorEngine();

  /** uri.toString() → in-memory review data (parsed from file) */
  private readonly dataMap = new Map<string, FileReviewData>();

  /** our thread id → live vscode.CommentThread */
  private readonly threadById = new Map<string, vscode.CommentThread>();

  /** live vscode.CommentThread → our thread id  (weak so GC can collect) */
  private readonly idByThread = new WeakMap<vscode.CommentThread, string>();

  /** URIs we are currently writing to — ignore change events for these */
  private readonly writingUris = new Set<string>();

  /** Per-document debounce timers */
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Decoration type for "anchor lost" warning */
  private readonly lostDecoration = vscode.window.createTextEditorDecorationType({
    gutterIconPath: new vscode.ThemeIcon('warning').id as unknown as vscode.Uri,
    after: {
      contentText: ' ⚠ comment anchor lost',
      color: new vscode.ThemeColor('editorWarning.foreground'),
    },
  });

  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  constructor(context: vscode.ExtensionContext) {
    this.controller = vscode.comments.createCommentController(
      'markdown-review',
      'Markdown Review',
    );

    this.controller.options = {
      placeHolder: 'Write a review comment…',
      prompt:      'Add Review Comment',
    };

    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (doc: vscode.TextDocument) => {
        if (doc.languageId !== 'markdown') return [];
        // Exclude the metadata block from being commentable
        const text       = doc.getText();
        const metaOffset = this.store.metadataStartOffset(text);
        const metaPos    = doc.positionAt(metaOffset);
        const lastUseful = Math.max(0, metaPos.line - 1);
        return [new vscode.Range(0, 0, lastUseful, 0)];
      },
    };

    context.subscriptions.push(
      this.controller,
      this.lostDecoration,
      this._onDidChange,
    );
  }

  // ── Document lifecycle ───────────────────────────────────────────────────

  async handleOpen(document: vscode.TextDocument): Promise<void> {
    if (document.languageId !== 'markdown') return;
    await this.sync(document);
  }

  handleChange(event: vscode.TextDocumentChangeEvent): void {
    if (event.document.languageId !== 'markdown') return;
    const key = event.document.uri.toString();
    if (this.writingUris.has(key)) return; // our own write

    const ms = vscode.workspace.getConfiguration('markdownReview')
      .get<number>('debounceMs', 600);

    const existing = this.debounceTimers.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      this.sync(event.document).catch(() => { /* silent */ });
    }, ms);

    this.debounceTimers.set(key, timer);
  }

  async handleSave(document: vscode.TextDocument): Promise<void> {
    if (document.languageId !== 'markdown') return;
    if (this.writingUris.has(document.uri.toString())) return;
    // Cancel any pending debounce and sync immediately on save
    const key = document.uri.toString();
    const t   = this.debounceTimers.get(key);
    if (t) { clearTimeout(t); this.debounceTimers.delete(key); }
    await this.sync(document);
  }

  handleClose(document: vscode.TextDocument): void {
    if (document.languageId !== 'markdown') return;
    const key  = document.uri.toString();
    const data = this.dataMap.get(key);
    if (data) {
      for (const t of data.threads) this.disposeThread(t.id);
      this.dataMap.delete(key);
      this._onDidChange.fire();
    }
  }

  // ── Core sync: parse file → create/update VS Code threads ───────────────

  private async sync(document: vscode.TextDocument): Promise<void> {
    const key        = document.uri.toString();
    const text       = document.getText();
    const data       = this.store.parse(text);
    const searchText = this.store.stripMetadata(text);

    // Dispose threads that were removed from the file
    const oldData = this.dataMap.get(key);
    if (oldData) {
      const newIds = new Set(data.threads.map(t => t.id));
      for (const t of oldData.threads) {
        if (!newIds.has(t.id)) this.disposeThread(t.id);
      }
    }

    this.dataMap.set(key, data);

    // Create or update a VS Code CommentThread for each thread
    const lostRanges: vscode.Range[] = [];

    for (const thread of data.threads) {
      const { range, lost } = this.anchor.resolve(searchText, thread.anchor, document);

      if (lost) lostRanges.push(new vscode.Range(0, 0, 0, 0));

      const existing = this.threadById.get(thread.id);
      if (existing) {
        existing.range    = range;
        existing.comments = this.buildComments(thread, existing);
        this.applyMeta(existing, thread);
      } else {
        const vst = this.controller.createCommentThread(
          document.uri, range, this.buildComments(thread, null),
        );
        vst.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
        this.applyMeta(vst, thread);
        this.threadById.set(thread.id, vst);
        this.idByThread.set(vst, thread.id);
      }
    }

    // Show "lost" decorations in the active editor if it matches
    const editor = vscode.window.visibleTextEditors.find(
      e => e.document.uri.toString() === key,
    );
    if (editor) {
      editor.setDecorations(this.lostDecoration, lostRanges);
    }

    this._onDidChange.fire();
  }

  private applyMeta(vst: vscode.CommentThread, t: ReviewThread): void {
    vst.state        = t.resolved
      ? vscode.CommentThreadState.Resolved
      : vscode.CommentThreadState.Unresolved;
    vst.contextValue = t.resolved ? 'resolved' : 'open';
    vst.label        = t.resolved ? '✓ Completed' : 'Open';
  }

  private buildComments(t: ReviewThread, vst: vscode.CommentThread | null): MdComment[] {
    return t.comments.map(c => {
      const mc = new MdComment(
        c.id,
        new vscode.MarkdownString(c.body),
        vscode.CommentMode.Preview,
        { name: c.author },
        new Date(c.timestamp),
        'canEdit canDelete',
        vst ?? undefined,
      );
      return mc;
    });
  }

  private disposeThread(threadId: string): void {
    const vst = this.threadById.get(threadId);
    if (vst) { vst.dispose(); this.threadById.delete(threadId); }
  }

  // ── Command handlers ─────────────────────────────────────────────────────

  /**
   * Called from comments/commentThread/context.
   * Handles both "new thread" (reply.thread not in idByThread) and
   * "reply to existing thread" (reply.thread IS in idByThread).
   */
  async createComment(reply: vscode.CommentReply): Promise<void> {
    const doc = vscode.workspace.textDocuments.find(
      d => d.uri.toString() === reply.thread.uri.toString(),
    );
    if (!doc) return;

    const key    = doc.uri.toString();
    const data   = this.dataMap.get(key) ?? emptyData();
    const author = getAuthorName();
    const now    = new Date().toISOString();

    const newRc: ReviewComment = {
      id:        'cmt_' + randomUUID().replace(/-/g, '').slice(0, 8),
      body:      reply.text,
      author,
      timestamp: now,
    };

    const existingId = this.idByThread.get(reply.thread);

    if (existingId) {
      // ── Reply to existing thread ──────────────────────────────────────
      const thread = data.threads.find(t => t.id === existingId);
      if (!thread) return;

      thread.comments.push(newRc);

      const mc = new MdComment(
        newRc.id,
        new vscode.MarkdownString(newRc.body),
        vscode.CommentMode.Preview,
        { name: author },
        new Date(now),
        'canEdit canDelete',
        reply.thread,
      );
      reply.thread.comments = [...reply.thread.comments, mc];
    } else {
      // ── New thread ────────────────────────────────────────────────────
      const editor = vscode.window.activeTextEditor;
      const threadStart = reply.thread.range?.start ?? new vscode.Position(0, 0);
      const sel    = editor?.document.uri.toString() === key
        ? editor.selection
        : new vscode.Selection(threadStart, threadStart);

      const anchorData = this.anchor.capture(doc, sel);
      const newThread: ReviewThread = {
        id:       'thr_' + randomUUID().replace(/-/g, '').slice(0, 8),
        anchor:   anchorData,
        comments: [newRc],
        resolved: false,
      };

      data.threads.push(newThread);

      // Take over the temporary VS Code thread VS Code created
      this.threadById.set(newThread.id, reply.thread);
      this.idByThread.set(reply.thread, newThread.id);

      const mc = new MdComment(
        newRc.id,
        new vscode.MarkdownString(newRc.body),
        vscode.CommentMode.Preview,
        { name: author },
        new Date(now),
        'canEdit canDelete',
        reply.thread,
      );
      reply.thread.comments = [mc];
      this.applyMeta(reply.thread, newThread);
    }

    this.dataMap.set(key, data);
    await this.write(doc, data);
    this._onDidChange.fire();
  }

  async resolveThread(vst: vscode.CommentThread): Promise<void> {
    await this.setResolved(vst, true);
  }

  async unresolveThread(vst: vscode.CommentThread): Promise<void> {
    await this.setResolved(vst, false);
  }

  private async setResolved(vst: vscode.CommentThread, resolved: boolean): Promise<void> {
    const tid  = this.idByThread.get(vst);
    if (!tid) return;
    const key  = vst.uri.toString();
    const data = this.dataMap.get(key);
    if (!data) return;
    const t = data.threads.find(x => x.id === tid);
    if (!t) return;

    t.resolved = resolved;
    this.applyMeta(vst, t);

    const doc = this.docForKey(key);
    if (doc) await this.write(doc, data);
    this._onDidChange.fire();
  }

  async deleteThread(vst: vscode.CommentThread): Promise<void> {
    const tid  = this.idByThread.get(vst);
    if (!tid) return;
    const key  = vst.uri.toString();
    const data = this.dataMap.get(key);
    if (!data) return;

    data.threads = data.threads.filter(t => t.id !== tid);
    this.disposeThread(tid);

    const doc = this.docForKey(key);
    if (doc) await this.write(doc, data);
    this._onDidChange.fire();
  }

  /** Put comment into edit mode. VS Code will show an inline text editor. */
  editComment(mc: MdComment): void {
    mc.savedBody = mc.body;
    mc.mode      = vscode.CommentMode.Editing;
    if (mc.parent) {
      mc.parent.comments = mc.parent.comments.map(c => c === mc ? mc : c);
    }
  }

  /**
   * Save edited comment. VS Code updates mc.body with the user's typed text
   * before calling this command.
   */
  async saveComment(mc: MdComment): Promise<void> {
    if (!mc.parent) return;
    const tid  = this.idByThread.get(mc.parent);
    if (!tid) return;
    const key  = mc.parent.uri.toString();
    const data = this.dataMap.get(key);
    if (!data) return;

    const t  = data.threads.find(x => x.id === tid);
    const rc = t?.comments.find(c => c.id === mc.commentId);
    if (rc) {
      rc.body = mc.body instanceof vscode.MarkdownString
        ? mc.body.value
        : mc.body;
    }

    mc.savedBody = mc.body;
    mc.mode      = vscode.CommentMode.Preview;
    mc.parent.comments = mc.parent.comments.map(c => c === mc ? mc : c);

    const doc = this.docForKey(key);
    if (doc) await this.write(doc, data);
  }

  /** Discard edits and restore the saved body. */
  cancelSaveComment(mc: MdComment): void {
    mc.body = mc.savedBody;
    mc.mode = vscode.CommentMode.Preview;
    if (mc.parent) {
      mc.parent.comments = mc.parent.comments.map(c => c === mc ? mc : c);
    }
  }

  async deleteComment(mc: MdComment): Promise<void> {
    if (!mc.parent) return;
    const vst  = mc.parent;
    const tid  = this.idByThread.get(vst);
    if (!tid) return;
    const key  = vst.uri.toString();
    const data = this.dataMap.get(key);
    if (!data) return;

    const t = data.threads.find(x => x.id === tid);
    if (!t) return;

    t.comments      = t.comments.filter(c => c.id !== mc.commentId);
    vst.comments    = vst.comments.filter(c => c !== mc);

    if (t.comments.length === 0) {
      // Thread is empty — remove it entirely
      await this.deleteThread(vst);
      return;
    }

    const doc = this.docForKey(key);
    if (doc) await this.write(doc, data);
    this._onDidChange.fire();
  }

  // ── Tree-view helpers ────────────────────────────────────────────────────

  /** Returns all open documents that have at least one review thread. */
  getDocumentsWithThreads(): { uri: vscode.Uri; data: FileReviewData }[] {
    const result: { uri: vscode.Uri; data: FileReviewData }[] = [];
    for (const [uriStr, data] of this.dataMap) {
      if (data.threads.length > 0) {
        result.push({ uri: vscode.Uri.parse(uriStr), data });
      }
    }
    return result;
  }

  /** Returns the current resolved range for a thread (for navigation). */
  getThreadRange(threadId: string): vscode.Range | undefined {
    return this.threadById.get(threadId)?.range;
  }

  // ── Internal helpers ─────────────────────────────────────────────────────

  private async write(document: vscode.TextDocument, data: FileReviewData): Promise<void> {
    const key = document.uri.toString();
    this.writingUris.add(key);
    try {
      await this.store.updateFile(document, data);
    } finally {
      this.writingUris.delete(key);
    }
  }

  private docForKey(key: string): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find(d => d.uri.toString() === key);
  }
}

// ── Utilities ────────────────────────────────────────────────────────────────

function getAuthorName(): string {
  const gitName = vscode.workspace.getConfiguration('git').get<string>('user.name');
  if (gitName) return gitName;
  try { return os.userInfo().username; } catch { return 'Reviewer'; }
}

function emptyData(): FileReviewData {
  return { version: 1, threads: [] };
}
