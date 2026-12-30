// Saving a file from the browser.
//
// The one module here that touches the DOM, kept separate so the rest of the
// library stays importable under Node (tests, static render scripts).

/** Trigger a download of `blob` as `filename`. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  // Firefox needs the anchor in the document for the click to take effect.
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking in the same tick can cancel the download in some browsers before
  // it has started reading the blob, so let the click settle first.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save an SVG document string, XML declaration and all. */
export function downloadSvgText(svg: string, filename: string): void {
  downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
}
