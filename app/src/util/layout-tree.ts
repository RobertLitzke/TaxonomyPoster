// Tree bookkeeping over a LayoutResult's flat node/link lists.

import type { LayoutLink, LayoutNode, LayoutResult } from '../types';

/** Outgoing links by source node. One pass, so lookups inside loops stay O(1)
 *  instead of scanning every link per node. */
export function childrenMap(links: LayoutLink[]): Map<LayoutNode, LayoutLink[]> {
  const out = new Map<LayoutNode, LayoutLink[]>();
  for (const lk of links) {
    const list = out.get(lk.source);
    if (list) list.push(lk); else out.set(lk.source, [lk]);
  }
  return out;
}

/** Reset every node's depth from its parent chain (the hub is 0). */
export function recomputeDepths(result: LayoutResult): void {
  for (const n of result.nodes) {
    let d = 0;
    for (let cur: LayoutNode | undefined = n; cur.parent; cur = cur.parent) d++;
    n.depth = d;
  }
}

/** Number of leaves in a layout: nodes below the hub with no children. */
export function countLeaves(result: LayoutResult): number {
  return result.nodes.filter((n) => (n.node.children?.length ?? 0) === 0 && n.depth > 0).length;
}
