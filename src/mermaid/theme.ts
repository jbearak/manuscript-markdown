// How diagrams look: one quiet, print-friendly palette and the sizes that
// go with it, in px (CSS px, 96 to the inch, as Word export sizes images).
// A node's or subgraph's own style (style, classDef) overrides its colors.

export const THEME = {
  background: '#ffffff',
  flowchart: {
    fontSize: 14,
    lineHeight: 18,
    padX: 16,
    padY: 9,
    minWidth: 48,
    wrapWidth: 200,
    diamondWrap: 130,
    cornerRadius: 3,
    roundedRadius: 12,
    subroutineInset: 8,
    cylinderRy: 7,
    minCircleRadius: 18,
    doubleCircleGap: 4,
    placeholderSize: 24,
    loopSize: 22,

    nodeFill: '#eef2f8',
    nodeStroke: '#50617d',
    nodeStrokeWidth: 1.25,
    textColor: '#1b2430',

    edgeColor: '#5b6576',
    edgeWidth: 1.25,
    thickWidth: 2.75,
    dottedDash: [4, 3] as number[],
    arrowLength: 9,
    arrowWidthRatio: 0.8,
    circleHead: 3.5,
    crossHead: 8,

    labelFontSize: 12.5,
    labelLineHeight: 16,
    labelPadX: 5,
    labelPadY: 2,
    labelFill: '#ffffff',
    labelColor: '#3a4352',

    clusterFill: '#f7f9fc',
    clusterStroke: '#c5cdd9',
    clusterStrokeWidth: 1,
    clusterRadius: 6,
    clusterPad: 14,
    titleFontSize: 12.5,
    titleLineHeight: 16,
    titleGap: 4,
    titleColor: '#3a4658',
    fallbackSlack: 1.15,

    nodeSep: 32,
    rankSep: 46,
    edgeSep: 14,
    portGap: 12,
    margin: 8,
  },
} as const;
