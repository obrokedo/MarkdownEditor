/**
 * A single comment within a thread.
 */
export interface ReviewComment {
  /** Stable unique id (e.g. "cmt_a1b2c3d4") */
  id: string;
  /** Markdown body text */
  body: string;
  /** Display name of the author */
  author: string;
  /** ISO-8601 timestamp */
  timestamp: string;
}

/**
 * Context stored around the comment anchor point so the comment can be
 * re-located after the document is edited (not line-number based).
 */
export interface AnchorData {
  /** Up to N chars immediately before the anchor */
  before: string;
  /** The literal text that was selected (or empty string) */
  selected: string;
  /** Up to N chars immediately after the anchor / selection */
  after: string;
  /** Best-effort hint — updated on every write, never treated as authoritative */
  hint: { line: number; character: number };
}

/**
 * One review thread (parent comment + replies).
 */
export interface ReviewThread {
  /** Stable unique id (e.g. "thr_e5f6g7h8") */
  id: string;
  anchor: AnchorData;
  comments: ReviewComment[];
  /** true = work done / no further action needed */
  resolved: boolean;
}

/**
 * Full review data for one markdown file.
 */
export interface FileReviewData {
  /** Schema version for future migrations */
  version: number;
  threads: ReviewThread[];
}
