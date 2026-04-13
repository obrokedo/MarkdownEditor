/**
 * treeViewProvider.ts
 *
 * Sidebar tree view showing all open markdown files with review threads.
 *
 * Hierarchy:
 *   DocItem  (filename)
 *     ThreadItem  (first ~60 chars of first comment)
 *       CommentItem  (each subsequent comment / reply)
 *
 * Clicking any item navigates to the thread location in the editor.
 */

import * as vscode from 'vscode';
import * as path   from 'path';
import { ReviewManager } from './reviewManager';
import { ReviewThread, ReviewComment } from './types';

// ── Node types ───────────────────────────────────────────────────────────────

type TreeNode = DocItem | ThreadItem | CommentItem;

class DocItem extends vscode.TreeItem {
  readonly kind = 'doc' as const;
  constructor(
    public readonly uri: vscode.Uri,
    public readonly threads: ReviewThread[],
  ) {
    const open     = threads.filter(t => !t.resolved).length;
    const resolved = threads.length - open;
    super(
      path.basename(uri.fsPath),
      vscode.TreeItemCollapsibleState.Expanded,
    );
    this.tooltip     = uri.fsPath;
    this.iconPath    = new vscode.ThemeIcon('markdown');
    this.description = open > 0
      ? `${open} open${resolved > 0 ? `, ${resolved} done` : ''}`
      : `${resolved} done`;
    this.contextValue = 'doc';
  }
}

class ThreadItem extends vscode.TreeItem {
  readonly kind = 'thread' as const;
  constructor(
    public readonly thread: ReviewThread,
    public readonly uri: vscode.Uri,
  ) {
    const firstBody = thread.comments[0]?.body ?? '';
    const preview   = firstBody.length > 60
      ? firstBody.slice(0, 60) + '…'
      : firstBody || '(empty)';

    super(preview, vscode.TreeItemCollapsibleState.Collapsed);

    this.tooltip = firstBody;

    if (thread.resolved) {
      this.iconPath    = new vscode.ThemeIcon(
        'pass-filled',
        new vscode.ThemeColor('testing.iconPassed'),
      );
      this.description = `✓ ${thread.comments[0]?.author ?? ''} · completed`;
    } else {
      this.iconPath    = new vscode.ThemeIcon('comment-discussion');
      this.description = `${thread.comments.length} comment${thread.comments.length !== 1 ? 's' : ''} · ${thread.comments[0]?.author ?? ''}`;
    }

    this.contextValue = thread.resolved ? 'threadResolved' : 'threadOpen';

    this.command = {
      command:   'markdownReview.navigateToThread',
      title:     'Go to Thread',
      arguments: [uri, thread.id],
    };
  }
}

class CommentItem extends vscode.TreeItem {
  readonly kind = 'comment' as const;
  constructor(
    public readonly comment: ReviewComment,
    public readonly thread: ReviewThread,
    public readonly uri: vscode.Uri,
    public readonly index: number,
  ) {
    const preview = comment.body.length > 72
      ? comment.body.slice(0, 72) + '…'
      : comment.body;

    super(preview, vscode.TreeItemCollapsibleState.None);

    this.description  = `${comment.author} · ${formatDate(comment.timestamp)}`;
    this.tooltip      = comment.body;
    this.iconPath     = index === 0
      ? new vscode.ThemeIcon('comment')
      : new vscode.ThemeIcon('comment-discussion');
    this.contextValue = 'comment';

    this.command = {
      command:   'markdownReview.navigateToThread',
      title:     'Go to Comment',
      arguments: [uri, thread.id],
    };
  }
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short', day: 'numeric',
    });
  } catch {
    return '';
  }
}

// ── Provider ─────────────────────────────────────────────────────────────────

export class ReviewTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<TreeNode | undefined | null>();

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly manager: ReviewManager) {
    manager.onDidChange(() => this._onDidChangeTreeData.fire(undefined));
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (!element) {
      // Root: one DocItem per open markdown document with threads
      return this.manager.getDocumentsWithThreads().map(
        ({ uri, data }) => new DocItem(uri, data.threads),
      );
    }

    if (element instanceof DocItem) {
      return element.threads.map(t => new ThreadItem(t, element.uri));
    }

    if (element instanceof ThreadItem) {
      return element.thread.comments.map(
        (c, i) => new CommentItem(c, element.thread, element.uri, i),
      );
    }

    return [];
  }
}
