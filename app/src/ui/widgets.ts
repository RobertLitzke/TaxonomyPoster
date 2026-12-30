// The small form pieces the toolbar, sidebar and dialogs are built from.

/** A panel section headed by a title, exposed to assistive tech as a named group. */
let groupSeq = 0;
export function group(parent: HTMLElement, title?: string): HTMLDivElement {
  const g = document.createElement('div');
  g.className = 'group';
  if (title) {
    const head = document.createElement('div');
    head.className = 'group-title';
    head.id = `group-title-${++groupSeq}`;
    head.textContent = title;
    g.setAttribute('role', 'group');
    g.setAttribute('aria-labelledby', head.id);
    g.appendChild(head);
  }
  parent.appendChild(g);
  return g;
}

/** A panel section whose title is the `<label>` of its one main control. */
export function labelledGroup(parent: HTMLElement, title: string, forId: string): HTMLDivElement {
  const g = document.createElement('div');
  g.className = 'group';
  const label = document.createElement('label');
  label.className = 'group-title';
  label.htmlFor = forId;
  label.textContent = title;
  g.appendChild(label);
  parent.appendChild(g);
  return g;
}

/** A status line that screen readers announce when it changes. */
export function statusBox(cls: string, parent: HTMLElement): HTMLDivElement {
  const box = document.createElement('div');
  box.className = cls;
  box.setAttribute('aria-live', 'polite');
  parent.appendChild(box);
  return box;
}

/** A labelled checkbox mounted into `parent`; returns the input so the panel can
 *  reflect programmatic state changes (e.g. after loading a saved layout). */
export function checkboxInput(label: string, checked: boolean, onChange: (on: boolean) => void, parent: HTMLElement): HTMLInputElement {
  const wrap = document.createElement('label');
  wrap.className = 'checkbox';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(input, span);
  parent.appendChild(wrap);
  return input;
}

/** A text input with a visible label above it, mounted into `parent`. */
export function textInput(label: string, value: string, parent: HTMLElement): HTMLInputElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'text-input';
  input.value = value;
  wrap.append(span, input);
  parent.appendChild(wrap);
  return input;
}

/** A labelled range slider, with a live value readout when `format` is given,
 *  mounted into `parent`. `set` moves the slider and its readout together. */
export function sliderInput(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: ((v: number) => string) | null,
  onInput: (v: number) => void,
  parent: HTMLElement,
): { input: HTMLInputElement; set: (v: number) => void } {
  const wrap = document.createElement('label');
  wrap.className = 'slider-row';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min); input.max = String(max); input.step = String(step);
  input.value = String(value);
  wrap.append(span, input);
  let readout: HTMLSpanElement | null = null;
  if (format) {
    readout = document.createElement('span');
    readout.className = 'slider-value';
    readout.textContent = format(value);
    wrap.appendChild(readout);
  }
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    if (readout && format) readout.textContent = format(v);
    onInput(v);
  });
  parent.appendChild(wrap);
  return {
    input,
    set: (v: number) => {
      input.value = String(v);
      if (readout && format) readout.textContent = format(v);
    },
  };
}

/** A labelled color swatch (`<input type="color">`) mounted into `parent`; returns
 *  the input so callers can reflect programmatic state changes. */
export function colorInput(label: string, value: string, onInput: (v: string) => void, parent: HTMLElement): HTMLInputElement {
  const wrap = document.createElement('label');
  wrap.className = 'slider-row';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'color';
  input.value = value;
  input.className = 'color-input';
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(span, input);
  parent.appendChild(wrap);
  return input;
}

/** Replace a select's options with [value, label] pairs. */
export function setOptions(sel: HTMLSelectElement, options: readonly (readonly [string, string])[], selected: string) {
  sel.replaceChildren();
  for (const [value, label] of options) {
    const opt = document.createElement('option');
    opt.value = value; opt.textContent = label;
    if (value === selected) opt.selected = true;
    sel.appendChild(opt);
  }
}

/** A `<select>` of [value, label] pairs mounted into `parent`; returns it. With a
 *  `label` it is wrapped in one; without, a `<label for>` its `id` must name it. */
export function selectInput(
  options: readonly (readonly [string, string])[],
  selected: string,
  parent: HTMLElement,
  opts: { id?: string; label?: string } = {},
): HTMLSelectElement {
  const sel = document.createElement('select');
  if (opts.id) sel.id = opts.id;
  setOptions(sel, options, selected);
  if (opts.label) {
    const wrap = document.createElement('label');
    wrap.className = 'field';
    const span = document.createElement('span');
    span.textContent = opts.label;
    wrap.append(span, sel);
    parent.appendChild(wrap);
  } else parent.appendChild(sel);
  return sel;
}

export function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn ${cls}`.trim();
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}
