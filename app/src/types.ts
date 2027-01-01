// Shared types across the app.

/**
 * A rank id, e.g. 'order' or 'species'. Deliberately a bare string: each dataset
 * ships its own ladder (birds have superfamily and subfamily tiers, GBIF has
 * neither, and a whale poster roots at an order), so ranks cannot be a fixed
 * union. Never compare one against a literal — ask `taxonomy/ranks.ts` instead.
 */
export type Rank = string;

/** A node in the taxonomy tree as produced by the taxonomy-data tool. */
export interface TaxonNode {
  name: string;
  rank: Rank;
  common?: string;
  count: number;
  status?: string[];
  children?: TaxonNode[];
}

/** A positioned node ready to render. */
export interface LayoutNode {
  id: string;
  node: TaxonNode;
  rank: Rank;
  depth: number;
  x: number;
  y: number;
  r: number;          // circle radius
  angle: number;      // radial angle (radians) from hub
  hue: string;        // resolved base hue for this node's branch (order hue, optionally family-shifted)
  hueIndex: number;   // order-branch index into palette.hues (palette-stable; -1 for hub)
  hueShift?: number;  // family-branch hue rotation (deg) off the order hue; 0/absent = none
  lightJog?: number;  // small per-family lightness nudge for adjacency separation; 0/absent = none
  color: string;      // resolved fill
  stroke: string;     // resolved stroke
  parent?: LayoutNode;
  labelSide: 'left' | 'right';
  tilt?: number;      // leaf-label rotation in radians (set by the fill algorithm)
  flipped?: boolean;  // mirror the label 180° about its pivot (up/down arrows) so it reads outward on the far side of the circle
  fontScale?: number; // per-node label size multiplier (+/- keys while dragging); 1 = default
  /** On the hub only: its connectors leave facing their targets, kept a little apart,
   *  rather than evenly spaced all round (the Perimeter fill sets this). */
  spokes?: 'facing';
}

/** A user-set control point stored in the link's segment-relative frame:
 *  `t` runs along the source→target axis (0 = source, 1 = target), `u` is the
 *  perpendicular offset (both normalized by the segment length). Storing it this
 *  way means the hand-tuned curve follows its endpoints as nodes are dragged. */
export interface CurveHandle {
  t: number;
  u: number;
}

export interface LayoutLink {
  id: string;
  source: LayoutNode;
  target: LayoutNode;
  color: string;
  /** Optional hand-edited Bezier control points (see {@link CurveHandle}). When
   *  present the connector is drawn through these instead of the computed
   *  incidence-locked radial path. */
  curve?: { c1: CurveHandle; c2: CurveHandle };
}

/** Corner title/attribution block, as configured in the UI and saved with a layout. */
export interface TitleConfig {
  show: boolean;
  title: string;
  subtitle: string;
  region: string;
  source: string;
  corner: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'top-center' | 'bottom-center';
  /** Frame around the block: none, a ruled outline, or a paper-filled panel. */
  box: 'none' | 'outline' | 'panel';
}

export interface LayoutResult {
  nodes: LayoutNode[];
  links: LayoutLink[];
  width: number;
  height: number;
  cx: number;
  cy: number;
  /** 'down' for the top-down tree (layout/down.ts), where (cx, cy) sits far above
   *  the page; absent for the hub-and-spoke layout. */
  flow?: 'down';
}

/** The two ways to lay a poster out from scratch. */
export type LayoutStyle = 'radial' | 'down';
