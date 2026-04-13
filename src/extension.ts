/**
 * extension.ts — entry point
 *
 * Wires up:
 *   1. ReviewManager  (comment controller + data model)
 *   2. ReviewTreeProvider  (sidebar)
 *   3. All VS Code commands
 *   4. Document lifecycle listeners
 */

import * as vscode from 'vscode';
import { ReviewManager, MdComment } from './reviewManager';
import { ReviewTreeProvider }        from './treeViewProvider';

export function activate(context: vscode.ExtensionContext): void {

  const manager      = new ReviewManager(context);
  const treeProvider = new ReviewTreeProvider(manager);

  // ── Tree view ──────────────────────────────────────────────────────────

  const treeView = vscode.window.createTreeView('markdownReviewComments', {
    treeDataProvider: treeProvider,
    showCollapseAll:  true,
  });
  context.subscriptions.push(treeView);

  // ── Commands ───────────────────────────────────────────────────────────

  context.subscriptions.push(

    vscode.commands.registerCommand(
      'markdownReview.createComment',
      (reply: vscode.CommentReply) => manager.createComment(reply),
    ),

    vscode.commands.registerCommand(
      'markdownReview.resolveThread',
      (arg: vscode.CommentThread | { thread?: vscode.CommentThread }) => {
        // Called from both comments/commentThread/title (arg = CommentThread)
        // and from view/item/context (arg may be a tree-node wrapper).
        const vst = isCommentThread(arg) ? arg : undefined;
        if (vst) return manager.resolveThread(vst);
      },
    ),

    vscode.commands.registerCommand(
      'markdownReview.unresolveThread',
      (arg: vscode.CommentThread | unknown) => {
        if (isCommentThread(arg)) return manager.unresolveThread(arg);
      },
    ),

    vscode.commands.registerCommand(
      'markdownReview.deleteThread',
      (arg: vscode.CommentThread | unknown) => {
        if (isCommentThread(arg)) return manager.deleteThread(arg);
      },
    ),

    vscode.commands.registerCommand(
      'markdownReview.editComment',
      // VS Code passes the MdComment object directly (with .parent set)
      (mc: MdComment) => manager.editComment(mc),
    ),

    vscode.commands.registerCommand(
      'markdownReview.saveComment',
      (mc: MdComment) => manager.saveComment(mc),
    ),

    vscode.commands.registerCommand(
      'markdownReview.cancelSaveComment',
      (mc: MdComment) => manager.cancelSaveComment(mc),
    ),

    vscode.commands.registerCommand(
      'markdownReview.deleteComment',
      (mc: MdComment) => manager.deleteComment(mc),
    ),

    vscode.commands.registerCommand(
      'markdownReview.navigateToThread',
      (uri: vscode.Uri, threadId: string) =>
        navigateToThread(manager, uri, threadId),
    ),

    vscode.commands.registerCommand(
      'markdownReview.refreshTree',
      () => treeProvider.refresh(),
    ),
  );

  // ── Document events ────────────────────────────────────────────────────

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(
      doc => manager.handleOpen(doc),
    ),
    vscode.workspace.onDidChangeTextDocument(
      e => manager.handleChange(e),
    ),
    vscode.workspace.onDidSaveTextDocument(
      doc => manager.handleSave(doc),
    ),
    vscode.workspace.onDidCloseTextDocument(
      doc => manager.handleClose(doc),
    ),
  );

  // Load any markdown files already open when the extension activates
  // (e.g. VS Code was reloaded or another extension opened a file earlier)
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.languageId === 'markdown') {
      manager.handleOpen(doc).catch(() => { /* silent */ });
    }
  }
}

export function deactivate(): void { /* nothing to clean up explicitly */ }

// ── Helpers ──────────────────────────────────────────────────────────────────

async function navigateToThread(
  manager: ReviewManager,
  uri: vscode.Uri,
  threadId: string,
): Promise<void> {
  const doc    = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  const range  = manager.getThreadRange(threadId);
  if (range) {
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    editor.selection = new vscode.Selection(range.start, range.start);
  }
}

/** Type guard: is `v` a vscode.CommentThread? */
function isCommentThread(v: unknown): v is vscode.CommentThread {
  return (
    v !== null &&
    typeof v === 'object' &&
    'uri' in (v as object) &&
    'range' in (v as object) &&
    'comments' in (v as object)
  );
}
