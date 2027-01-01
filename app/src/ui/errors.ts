// The app-wide error box (#app-error in index.html). Used for anything that
// fails outside the user's direct input — a data file that won't load, storage
// that is blocked — so a failure is visible instead of a blank or stale poster.

/** Show an error above the poster. Replaces any earlier message. */
export function showError(message: string): void {
  const box = document.getElementById('app-error');
  if (!box) { console.error(message); return; }
  const text = box.querySelector('.app-error-text');
  if (text) text.textContent = message;
  box.hidden = false;
  console.error(message);
}

export function clearError(): void {
  const box = document.getElementById('app-error');
  if (box) box.hidden = true;
}

let statusTimer: number | undefined;
/** Say briefly, at the foot of the poster, that something worked; or, with `stay`, that
 *  something is under way, until the next message. */
export function showStatus(message: string, stay = false): void {
  const box = document.getElementById('app-status');
  if (!box) return;
  box.textContent = message;
  clearTimeout(statusTimer);
  if (!stay) statusTimer = window.setTimeout(() => { box.textContent = ''; }, 6000);
}

/** Wire the box's dismiss button. Called once at boot. */
export function initErrorBox(): void {
  document.querySelector('#app-error .app-error-close')?.addEventListener('click', clearError);
}

/** A readable one-liner for a caught value. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
