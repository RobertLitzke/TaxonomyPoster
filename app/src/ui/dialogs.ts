// The app's modal dialogs: the keyboard and mouse reference, and naming a layout to
// save. Both use <dialog>, which traps focus, closes on Escape and puts focus back
// where it was.

import { button, textInput } from './widgets';

/** Build a closed dialog with a heading, attached to the page. */
function dialog(id: string, title: string): { box: HTMLDialogElement; body: HTMLDivElement } {
  const box = document.createElement('dialog');
  box.id = id;
  box.className = 'dialog';
  const heading = document.createElement('h2');
  heading.id = `${id}-title`;
  heading.textContent = title;
  box.setAttribute('aria-labelledby', heading.id);
  const body = document.createElement('div');
  body.className = 'dialog-body';
  box.append(heading, body);
  // Keys pressed here are for the dialog, not for the label selected on the poster.
  box.addEventListener('keydown', (ev) => ev.stopPropagation());
  // The body covers the dialog, so a click on the element itself is on the backdrop.
  box.addEventListener('pointerdown', (ev) => {
    if (ev.target !== box) return;
    const r = box.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) box.close();
  });
  document.body.appendChild(box);
  return { box, body };
}

/** What each gesture does. Keys are wrapped in [brackets]. */
const HELP: [string, [string, string][]][] = [
  ['View', [
    ['Scroll', 'Zoom'],
    ['Drag empty space', 'Pan'],
    ['Double-click', 'Show the whole poster'],
  ]],
  ['Labels', [
    ['Drag', 'Move one'],
    ['[Shift] drag', 'Move it with everything under it'],
    ['[←] [→]', 'Rotate the selected label'],
    ['[Shift] [←] [→]', 'Rotate everything under it'],
    ['[↑] [↓]', 'Flip'],
    ['[+] [-]', 'Resize'],
    ['[Delete]', 'Remove a group that has only one child'],
    ['[Esc]', 'Deselect'],
  ]],
  ['Connectors', [
    ['Click', 'Show the two curve handles'],
    ['Drag a handle', 'Bend the connector'],
    ['Double-click a handle', 'Reset the curve'],
  ]],
  ['Images', [
    ['Drop a file', 'Add an SVG, PNG, JPG or WebP'],
    ['Drag a corner', 'Resize; [Shift] keeps the proportions'],
    ['Drag the knob', 'Rotate'],
    ['[H] [V]', 'Flip'],
    ['[+] [-]', 'Resize'],
    ['[[] []]', 'Send behind the poster, bring in front'],
    ['[Delete]', 'Remove'],
  ]],
  ['Anywhere', [
    ['[Ctrl] [Z]', 'Undo'],
    ['[Ctrl] [Y]', 'Redo; [Ctrl] [Shift] [Z] also works'],
    ['[Ctrl] [S]', 'Save the layout'],
  ]],
];

/** Text with each [key] as a <kbd>. */
function withKeys(text: string): DocumentFragment {
  const out = document.createDocumentFragment();
  for (const part of text.split(/(\[(?:\[|\]|[^[\]]+)\])/)) {
    if (part.length > 2 && part.startsWith('[') && part.endsWith(']')) {
      const key = document.createElement('kbd');
      key.textContent = part.slice(1, -1);
      out.append(key);
    } else if (part) out.append(part);
  }
  return out;
}

/** The keyboard and mouse reference. Returns a function that opens it. */
export function helpDialog(): () => void {
  const { box, body } = dialog('help', 'Keyboard and mouse');
  body.classList.add('help');
  for (const [title, rows] of HELP) {
    const section = document.createElement('section');
    const h = document.createElement('h3');
    h.textContent = title;
    const list = document.createElement('dl');
    for (const [keys, effect] of rows) {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.append(withKeys(keys));
      const dd = document.createElement('dd');
      dd.append(withKeys(effect));
      row.append(dt, dd);
      list.appendChild(row);
    }
    section.append(h, list);
    body.appendChild(section);
  }
  const foot = document.createElement('div');
  foot.className = 'dialog-actions';
  foot.appendChild(button('Close', 'primary', () => box.close()));
  box.appendChild(foot);
  return () => { if (!box.open) { box.showModal(); body.scrollTop = 0; } };
}

/** Ask for a name and save under it. The dialog stays open, with the reason, until
 *  the save works. Returns a function that opens it with a suggested name. */
export function saveDialog(save: (name: string) => Promise<{ saved: boolean; problem?: string }>): (suggested: string) => void {
  const { box, body } = dialog('save-layout', 'Save layout');
  const form = document.createElement('form');
  const name = textInput('Layout name', '', form);
  name.maxLength = 100;
  name.autocomplete = 'off';
  const problem = document.createElement('div');
  problem.className = 'field-error';
  problem.setAttribute('role', 'alert');
  const foot = document.createElement('div');
  foot.className = 'dialog-actions';
  const go = button('Save', 'primary', () => {});
  go.type = 'submit';
  foot.append(button('Cancel', 'ghost', () => box.close()), go);
  form.append(problem, foot);
  body.appendChild(form);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (go.disabled) return;
    go.disabled = true;
    problem.textContent = '';
    const outcome = await save(name.value);
    go.disabled = false;
    if (outcome.saved) box.close();
    else problem.textContent = outcome.problem ?? '';
  });
  return (suggested) => {
    if (box.open) return;
    name.value = suggested;
    problem.textContent = '';
    box.showModal();
    name.focus();
    name.select();
  };
}
