// Hand-lettered fonts for the naturalist look. The first group is self-hosted
// (all OFL): each maps to a CSS file under public/fonts/ that is linked in
// index.html; `family` is the CSS font-family the SVG uses, and `css` is the
// path the exporter inlines so exports are portable.
//
// The second group draws on hand-lettering faces that ship with Windows. They
// render fine on screen, but since there's no self-hosted webfont to embed
// (`css` is empty), an SVG exported with one of them falls back to the named
// family — it only looks right on a machine that has that font installed.

export interface FontOption {
  id: string;
  label: string;
  family: string;
  css: string; // '' for system fonts that aren't self-hosted (not embeddable on export)
}

export const FONTS: FontOption[] = [
  // Self-hosted (embed cleanly on export)
  { id: 'caveat', label: 'Caveat (flowing)', family: "'Caveat', cursive", css: 'fonts/caveat.css' },
  { id: 'patrick', label: 'Patrick Hand (print)', family: "'Patrick Hand', cursive", css: 'fonts/patrickhand.css' },
  { id: 'kalam', label: 'Kalam (casual)', family: "'Kalam', cursive", css: 'fonts/kalam.css' },
  { id: 'architects', label: "Architect's Daughter", family: "'Architects Daughter', cursive", css: 'fonts/architectsdaughter.css' },
  // System hand-lettering faces (Windows) — screen only, no embed on export
  { id: 'segoe-print', label: 'Segoe Print (system)', family: "'Segoe Print', 'Caveat', cursive", css: '' },
  { id: 'segoe-script', label: 'Segoe Script (system)', family: "'Segoe Script', 'Caveat', cursive", css: '' },
  { id: 'ink-free', label: 'Ink Free (system)', family: "'Ink Free', 'Caveat', cursive", css: '' },
  { id: 'gabriola', label: 'Gabriola (calligraphic, system)', family: "'Gabriola', 'Caveat', cursive", css: '' },
  { id: 'bradley-hand', label: 'Bradley Hand (system)', family: "'Bradley Hand', 'Bradley Hand ITC', 'Caveat', cursive", css: '' },
];

export function fontById(id: string): FontOption {
  return FONTS.find((f) => f.id === id) ?? FONTS[0];
}
