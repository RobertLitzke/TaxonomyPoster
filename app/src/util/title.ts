// The saved shape of the corner title block, declared structurally so the layout
// file format does not depend on the UI module that edits it.

export type TitleCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'top-center' | 'bottom-center';

export const TITLE_CORNERS: readonly TitleCorner[] = ['bottom-left', 'bottom-right', 'top-left', 'top-right', 'top-center', 'bottom-center'];

export type TitleBox = 'none' | 'outline' | 'panel';

export const TITLE_BOXES: readonly TitleBox[] = ['none', 'outline', 'panel'];

export interface SavedTitle {
  show: boolean;
  title: string;
  subtitle: string;
  region: string;
  source: string;
  corner: TitleCorner;
  box: TitleBox;
}
