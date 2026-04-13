# Markdown Review

Threaded review comments for Markdown files in VS Code.

## Features

- **Inline comments** anchored to surrounding text — comments survive line insertions and deletions because they track context, not line numbers
- **Threaded replies** using VS Code's native comment UI
- **Complete/Reopen** toggle on any thread — resolved threads are visually dimmed in the gutter
- **Gutter markers** on every line with a comment; click to expand the thread inline
- **Sidebar tree view** lists all open markdown files with their threads; click any item to navigate directly to it
- **Metadata stored in the file** as a hidden HTML comment block at the bottom — invisible in any Markdown renderer, version-controlled alongside the content

## Usage

1. Open any `.md` file
2. Click the `+` icon in the gutter to start a thread, or right-click selected text and choose **Add Review Comment**
3. Type your comment and click **Add Review Comment** to save
4. Click the ✓ button in the thread header to mark a thread as complete
5. Use the **Markdown Review** panel in the activity bar to see all threads across open files

## Comment storage

Review metadata is appended to the bottom of each markdown file in an HTML comment block:

```
<!--review-comments
{ "version": 1, "threads": [ ... ] }
-->
```

This block is invisible in rendered Markdown (GitHub, VS Code preview, etc.) and is tracked by version control alongside the document it annotates.

## Settings

| Setting | Default | Description |
|---|---|---|
| `markdownReview.anchorContextChars` | `120` | Characters of surrounding text stored as anchor context on each side |
| `markdownReview.debounceMs` | `600` | Milliseconds to debounce anchor re-resolution after edits |
