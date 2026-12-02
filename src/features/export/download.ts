// Saves text as a local file (QueryVerdict never uploads anything: the file goes from this tab to
// the user's disk). A Blob object URL is allowed by the page CSP (img-src includes blob:; a
// download link is navigation, not a fetch). Call it only from a user action such as a click:
// browsers may block downloads that no gesture started.

/** Downloads `text` as `filename` with the given MIME type, then releases the object URL. */
export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // Revoked on the next task: some browsers start reading the URL only after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
