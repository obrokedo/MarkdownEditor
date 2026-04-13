/**
 * anchorEngine.ts
 *
 * Stores and resolves context-based anchors.
 *
 * An anchor captures the text immediately before and after the cursor/selection
 * so the comment can be re-located even after lines are inserted or deleted
 * above it.  Resolution uses a multi-step fuzzy search:
 *
 *   1. Exact match of (before + selected + after) combined
 *   2. Exact match of just `selected` (for longer selections)
 *   3. Tail of `before` (last 50 chars) as a fallback
 *   4. Head of `after` (first 50 chars) as a final fallback
 *
 * If nothing matches, the comment is placed at line 0 and marked "lost".
 */

import * as vscode from 'vscode';
import { AnchorData } from './types';

const DEFAULT_CTX = 120; // chars on each side

export class AnchorEngine {

  private get ctxChars(): number {
    return vscode.workspace.getConfiguration('markdownReview')
      .get<number>('anchorContextChars', DEFAULT_CTX);
  }

  /**
   * Capture anchor context from the given editor selection.
   * Call this before writing the thread to storage.
   */
  capture(
    document: vscode.TextDocument,
    selection: vscode.Selection,
  ): AnchorData {
    const text   = document.getText();
    const startO = document.offsetAt(selection.start);
    const endO   = document.offsetAt(selection.end);
    const ctx    = this.ctxChars;

    return {
      before:   text.slice(Math.max(0, startO - ctx), startO),
      selected: text.slice(startO, endO),
      after:    text.slice(endO, Math.min(text.length, endO + ctx)),
      hint:     { line: selection.start.line, character: selection.start.character },
    };
  }

  /**
   * Locate the anchor in `searchText` (metadata stripped) and return a
   * VS Code Range.  Returns `{ range, lost }` where `lost` is true when
   * no match was found and the range is a fallback at line 0.
   */
  resolve(
    searchText: string,
    anchor: AnchorData,
    document: vscode.TextDocument,
  ): { range: vscode.Range; lost: boolean } {
    const fallback = { range: new vscode.Range(0, 0, 0, 0), lost: true };

    // ── Strategy 1: exact combined context ──────────────────────────────
    if (anchor.before || anchor.selected || anchor.after) {
      const combined = anchor.before + anchor.selected + anchor.after;
      if (combined.trim()) {
        const idx = searchText.indexOf(combined);
        if (idx !== -1) {
          const pos = document.positionAt(idx + anchor.before.length);
          return { range: new vscode.Range(pos, pos), lost: false };
        }
      }
    }

    // ── Strategy 2: exact selected text (longer selections) ──────────────
    if (anchor.selected.length >= 8) {
      const idx = searchText.indexOf(anchor.selected);
      if (idx !== -1) {
        const pos = document.positionAt(idx);
        return { range: new vscode.Range(pos, pos), lost: false };
      }
    }

    // ── Strategy 3: tail of `before` ────────────────────────────────────
    if (anchor.before.trim().length >= 8) {
      const tail = anchor.before.slice(-50);
      const idx  = searchText.lastIndexOf(tail);
      if (idx !== -1) {
        const pos = document.positionAt(idx + tail.length);
        return { range: new vscode.Range(pos, pos), lost: false };
      }
    }

    // ── Strategy 4: head of `after` ─────────────────────────────────────
    if (anchor.after.trim().length >= 8) {
      const head = anchor.after.slice(0, 50);
      const idx  = searchText.indexOf(head);
      if (idx !== -1) {
        const pos = document.positionAt(idx);
        return { range: new vscode.Range(pos, pos), lost: false };
      }
    }

    // ── Fallback: use line hint if within document bounds ────────────────
    if (anchor.hint.line < document.lineCount) {
      const line = document.lineAt(anchor.hint.line);
      const pos  = new vscode.Position(
        anchor.hint.line,
        Math.min(anchor.hint.character, line.text.length),
      );
      return { range: new vscode.Range(pos, pos), lost: false };
    }

    return fallback;
  }
}
