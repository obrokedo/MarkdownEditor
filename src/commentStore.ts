/**
 * commentStore.ts
 *
 * Serialises and deserialises FileReviewData to/from an HTML comment block
 * appended at the very end of the markdown file:
 *
 *   <!--review-comments
 *   { ...json... }
 *   -->
 *
 * This block is invisible to every standard Markdown renderer.
 */

import * as vscode from 'vscode';
import { FileReviewData } from './types';

const BLOCK_START = '<!--review-comments';
const BLOCK_END   = '-->';

export class CommentStore {

  /** Parse FileReviewData out of raw document text. Returns empty data on failure. */
  parse(text: string): FileReviewData {
    const si = text.indexOf(BLOCK_START);
    if (si === -1) return empty();

    const ei = text.indexOf(BLOCK_END, si + BLOCK_START.length);
    if (ei === -1) return empty();

    const json = text.slice(si + BLOCK_START.length, ei).trim();
    try {
      const data = JSON.parse(json) as FileReviewData;
      if (!Array.isArray(data.threads)) data.threads = [];
      return data;
    } catch {
      return empty();
    }
  }

  /**
   * Returns the document text with the metadata block stripped.
   * Used when searching for anchors so the comment JSON doesn't produce
   * false-positive matches.
   */
  stripMetadata(text: string): string {
    const si = text.indexOf(BLOCK_START);
    return si === -1 ? text : text.slice(0, si).trimEnd();
  }

  /**
   * The character offset of the metadata block start in `text`,
   * or `text.length` if not present.  Used to exclude the block from
   * the commentingRangeProvider.
   */
  metadataStartOffset(text: string): number {
    const si = text.indexOf(BLOCK_START);
    return si === -1 ? text.length : si;
  }

  /**
   * Atomically replace the metadata block in `document` with updated data.
   * Uses a WorkspaceEdit so the operation appears in the undo stack and
   * VS Code marks the file as dirty (prompting the user to save).
   */
  async updateFile(document: vscode.TextDocument, data: FileReviewData): Promise<void> {
    const text = document.getText();
    const si   = text.indexOf(BLOCK_START);
    const serialised = this.serialise(data);
    const edit = new vscode.WorkspaceEdit();

    if (si === -1) {
      // No block yet — append after a blank line
      const last    = document.lineAt(document.lineCount - 1);
      const lastEnd = last.range.end;
      const prefix  = last.isEmptyOrWhitespace ? '\n' : '\n\n';
      edit.insert(document.uri, lastEnd, prefix + serialised + '\n');
    } else {
      const ei = text.indexOf(BLOCK_END, si + BLOCK_START.length);
      if (ei === -1) return; // malformed — don't touch

      const startPos = document.positionAt(si);
      const endPos   = document.positionAt(ei + BLOCK_END.length);
      edit.replace(document.uri, new vscode.Range(startPos, endPos), serialised);
    }

    await vscode.workspace.applyEdit(edit);
  }

  private serialise(data: FileReviewData): string {
    return `${BLOCK_START}\n${JSON.stringify(data, null, 2)}\n${BLOCK_END}`;
  }
}

function empty(): FileReviewData {
  return { version: 1, threads: [] };
}
