// How diagrams look: one quiet, print-friendly palette and the sizes that
// go with it, in px (CSS px, 96 to the inch, as Word export sizes images).
// A node's or subgraph's own style (style, classDef) overrides its colors.

export const THEME = {
  background: '#ffffff',
  /** Colors that tell categories apart (a pie's slices; a chart's series),
   *  given out in this order and from the start again past its end, as
   *  Mermaid's twelve pie colors are. Each is told from the next, and the
   *  last from the first, with red-green color blindness too; each holds
   *  text in white or in #1b2430 at a contrast of 4.5:1 or more (see
   *  legibleText) */
  categorical: ['#3570b8', '#e8743b', '#2aa58a', '#e0a526', '#d9719f', '#357d31', '#7059c9', '#c43f3e', '#5aa9d6', '#9c5a2a', '#a3478f', '#8a9a1f'] as readonly string[],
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
  sequence: {
    fontSize: 14,
    lineHeight: 18,
    actorPadX: 14,
    actorPadY: 9,
    actorMinWidth: 72,
    actorGap: 40,
    actorFill: '#eef2f8',
    actorStroke: '#50617d',
    actorStrokeWidth: 1.25,
    actorRadius: 3,
    textColor: '#1b2430',
    figureHeight: 36,
    figureGap: 4,
    /** A collections box's copy behind it, up and right by this */
    stackOffset: 6,
    /** A database's cylinder, as wide as this times its height */
    cylinderWidthRatio: 1.1,
    /** The dot a central connection (->>()) puts on a lifeline */
    centralRadius: 5,
    /** How far short of a created or destroyed participant a message stops */
    createGap: 3,

    lifelineColor: '#aab3c1',
    lifelineWidth: 1,

    messageColor: '#3f4a5b',
    messageWidth: 1.25,
    dottedDash: [4, 3] as number[],
    messageFontSize: 13,
    messageLineHeight: 16,
    labelGap: 5,
    labelPadX: 10,
    rowGap: 16,
    arrowLength: 9,
    arrowWidthRatio: 0.8,
    crossSize: 8,
    selfLoopWidth: 30,
    selfLoopHeight: 20,

    activationWidth: 10,
    activationOffset: 5,
    activationFill: '#dde4ef',
    activationStroke: '#50617d',
    activationStrokeWidth: 1,

    noteFontSize: 13,
    noteLineHeight: 16,
    noteWrap: 220,
    noteMinWidth: 60,
    notePadX: 10,
    notePadY: 6,
    noteGap: 8,
    noteOverhang: 24,
    noteRadius: 2,
    noteFill: '#fcf5d7',
    noteStroke: '#cdb76d',
    noteStrokeWidth: 1,
    noteColor: '#3a3422',

    blockFontSize: 12.5,
    blockLineHeight: 16,
    blockStroke: '#8892a3',
    blockStrokeWidth: 1,
    blockTextColor: '#3a4658',
    blockGap: 8,
    blockPad: 12,
    blockPadBottom: 8,
    tabHeight: 20,
    tabPadX: 7,
    tabCut: 6,
    tabFill: '#eef2f8',
    sectionDash: [4, 3] as number[],
    rectPad: 8,
    rectFill: '#f1f4f9',

    boxFontSize: 12.5,
    boxLineHeight: 16,
    boxTitleGap: 2,
    boxPad: 10,
    boxRadius: 6,
    boxStroke: '#c5cdd9',
    boxStrokeWidth: 1,
    boxTextColor: '#3a4658',

    numberRadius: 8,
    numberFill: '#50617d',
    numberColor: '#ffffff',
    numberFontSize: 10,
    /** Between a two-way self message's number and its head */
    badgeGap: 2,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    margin: 10,
  },
  /** A state diagram's own shapes; its edges, edge labels and spacing are
   *  the flowchart's */
  state: {
    fontSize: 14,
    lineHeight: 18,
    padX: 14,
    padY: 8,
    minWidth: 50,
    wrapWidth: 200,
    radius: 5,
    stateFill: '#eef2f8',
    stateStroke: '#50617d',
    strokeWidth: 1.25,
    textColor: '#1b2430',

    /** Start, end, fork and join: filled in this */
    special: '#2f3a4a',
    startRadius: 7,
    endRadius: 8,
    endInner: 4.5,
    endStrokeWidth: 1.5,
    barLength: 70,
    barThickness: 8,
    choiceSize: 28,

    compositeStroke: '#7f8ba0',
    compositeStrokeWidth: 1.25,
    /** The title band's fill, and the body's, alternating with depth */
    bandFill: '#e3e9f1',
    bodyFills: ['#ffffff', '#f3f5f9'] as readonly string[],
    titleColor: '#2c3646',
    bandPadY: 4,
    /** Space round what a composite drawn on its own holds */
    innerPad: 12,

    regionFill: '#f6f8fb',
    regionStroke: '#9aa5b6',
    regionDash: [6, 4] as number[],

    noteFontSize: 13,
    noteLineHeight: 16,
    noteWrap: 200,
    notePadX: 10,
    notePadY: 6,
    noteGap: 24,
    /** Between notes on one side of a state */
    noteStack: 8,
    noteFill: '#fcf5d7',
    noteStroke: '#cdb76d',
    noteStrokeWidth: 1,
    noteColor: '#3a3422',
    noteDash: [4, 3] as number[],
  },
  pie: {
    radius: 130,
    /** How far out a slice's percentage is, from its center (0) to its rim (1) */
    textPosition: 0.75,
    /** The least share of the whole, in percent, a slice is drawn at */
    minPercent: 1,
    sliceFontSize: 14,
    sliceLineHeight: 18,
    sliceStroke: '#ffffff',
    sliceStrokeWidth: 1.5,
    ringColor: '#50617d',
    ringWidth: 1.25,
    textColor: '#1b2430',
    lightText: '#ffffff',

    legendFontSize: 14,
    legendLineHeight: 18,
    legendSquare: 14,
    legendRow: 20,
    legendTextGap: 6,
    legendGap: 28,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    margin: 10,
  },
  treemap: {
    /** Mermaid's canvas (nodeWidth by nodeHeight, times ten) is scaled to
     *  this width where it's wider, a 6.5-inch column */
    fitWidth: 624,
    /** A section's header band, and the room round its rows, in px of
     *  Mermaid's canvas, as are the strokes and header offsets below */
    headerHeight: 25,
    sectionPad: 10,
    /** A palette color is first lightened to this share of itself, as
     *  Mermaid's section colors are pastel; then a section is drawn at 60%
     *  over what is behind it and a leaf at 30% over its section, as
     *  Mermaid's opacities draw them */
    pastel: 0.5,
    sectionTint: 0.6,
    leafTint: 0.3,
    /** A section's outline: its color this much toward black, at 40% */
    peerShade: 0.25,
    sectionStrokeTint: 0.4,
    sectionStrokeWidth: 2,
    leafStrokeWidth: 3,
    /** The least a header band is, in the picture's px, for its name */
    minBand: 15,
    /** The least width or height a box with a value is drawn at */
    hairline: 0.5,
    /** Leaves at the top level, outside any section */
    plainColor: '#50617d',
    textColor: '#1b2430',
    lightText: '#ffffff',

    sectionFontSize: 12,
    sectionValueFontSize: 10,
    sectionLabelX: 6,
    sectionValueRight: 10,
    labelValueGap: 10,

    /** A leaf's name starts at this size and shrinks to fit its box, its
     *  value 0.6 of it; with more leaves than complexLeaves, the smaller
     *  sizes */
    leafFontSize: 24,
    leafValueMax: 17,
    leafMinFontSize: 7,
    leafPad: 4,
    leafMinRoom: 10,
    leafSpacing: 2,
    complexLeaves: 20,
    complexFontSize: 14,
    complexValueMax: 12,
    complexMinFontSize: 6,
    complexPad: 2,
    complexMinRoom: 8,
    complexSpacing: 1,
    minValueFontSize: 6,
    valueShare: 0.6,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 10,
    margin: 8,
  },
  xychart: {
    /** The picture's size, the plot taking what the title, axes and
     *  legend leave; Mermaid's is 700 by 500, this fits a 6.5-inch column */
    width: 600,
    height: 420,
    /** The least the plot may be across or down, the picture growing past
     *  its size to keep it so */
    minPlot: 120,
    margin: 10,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    textColor: '#1b2430',

    axisColor: '#50617d',
    axisWidth: 1.25,
    tickLength: 5,
    labelFontSize: 12.5,
    labelLineHeight: 16,
    labelPad: 5,
    /** The widest a category's label may be on a horizontal chart's left
     *  axis, as a share of the picture's width, before it wraps */
    sideLabelShare: 0.3,
    /** The longest a turned category label may run, as a share of the
     *  picture's height, before it wraps */
    turnedLabelShare: 0.3,
    axisTitleFontSize: 14,
    axisTitleLineHeight: 18,
    axisTitlePad: 5,

    lineWidth: 2,
    /** How much of the room between categories a bar takes, and the share
     *  of that left as a gap, as Mermaid's bars take */
    barShare: 0.7,
    barGap: 0.05,
    pointLabelFontSize: 12,
    pointLabelLineHeight: 15,
    pointLabelOffset: 10,

    legendFontSize: 13,
    legendLineHeight: 17,
    legendMarker: 11,
    legendRow: 20,
    legendTextGap: 6,
    legendGap: 16,
  },
  quadrant: {
    /** The picture's size, as Mermaid's, the quadrants taking what the
     *  title and axis labels leave; it grows where a point's circle
     *  reaches past the quadrants' edge, or the quadrants would be smaller
     *  than minPlot. 500 px is about 5.2 inches, inside a 6.5-inch column */
    width: 500,
    height: 500,
    minPlot: 160,
    margin: 8,
    /** The least room between the quadrants and the axis labels or the
     *  picture's edge */
    quadrantPad: 5,

    /** quadrant-1 (top right) to quadrant-4 (bottom right): light tints of
     *  the categorical green, blue, yellow and orange, told apart in print
     *  and holding text in textColor */
    fills: ['#dff2ee', '#e1eaf4', '#faf2df', '#fbeae2'] as readonly string[],
    textColor: '#1b2430',
    borderColor: '#50617d',
    outerBorderWidth: 2,
    innerBorderWidth: 1,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    quadrantFontSize: 14,
    quadrantLineHeight: 18,
    quadrantTextPad: 5,
    axisFontSize: 14,
    axisLineHeight: 18,
    axisPad: 5,

    pointRadius: 5,
    pointFill: '#34497a',
    /** The largest circle and widest stroke a point is drawn with */
    maxRadius: 100,
    maxStrokeWidth: 20,
    pointLabelFontSize: 12,
    pointLabelLineHeight: 15,
    pointLabelGap: 3,
    pointLabelWrap: 150,
    /** The most lines any text takes, the last cut short with … past them,
     *  so a hostile one can't grow the picture without end */
    maxLines: 6,
    /** The most px² the points' discs may cover in all (a stroked point is
     *  two, see quadrant-render.ts), so the PNG is quick to draw */
    maxPointArea: 1_500_000,
  },
  class: {
    nameFontSize: 14,
    nameLineHeight: 18,
    annotationFontSize: 12.5,
    annotationLineHeight: 16,
    memberFontSize: 13,
    memberLineHeight: 17,
    padX: 12,
    padY: 6,
    emptyCompartment: 10,
    minWidth: 80,

    boxFill: '#eef2f8',
    boxStroke: '#50617d',
    boxStrokeWidth: 1.25,
    textColor: '#1b2430',
    annotationColor: '#3a4658',

    interfaceFontSize: 13,
    interfaceLineHeight: 17,
    interfacePad: 4,

    edgeColor: '#5b6576',
    edgeWidth: 1.25,
    dashed: [5, 3] as number[],
    triangleLength: 14,
    triangleWidth: 13,
    diamondLength: 17,
    diamondWidth: 10,
    arrowLength: 10,
    arrowWidth: 9,
    arrowNotch: 0.3,
    lollipopRadius: 6,
    loopSize: 22,

    labelFontSize: 12.5,
    labelLineHeight: 16,
    labelPadX: 5,
    labelPadY: 2,
    labelFill: '#ffffff',
    labelColor: '#3a4352',
    wrapWidth: 200,
    cardinalityFontSize: 11.5,
    cardinalityLineHeight: 14,
    cardinalityGap: 4,

    noteFontSize: 13,
    noteLineHeight: 16,
    notePadX: 10,
    notePadY: 6,
    noteFill: '#fcf5d7',
    noteStroke: '#cdb76d',
    noteStrokeWidth: 1,
    noteColor: '#3a3422',
    noteLinkDash: [4, 3] as number[],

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

    nodeSep: 40,
    rankSep: 64,
    edgeSep: 14,
    portGap: 24,
    margin: 8,
  },
  mindmap: {
    // 6.5 inches at 96 px an inch, the text column a mind map is laid out
    // to fit where narrower labels let it
    width: 624,
    /** The widths labels wrap at, tried in turn until the map fits: first
     *  Mermaid's own (maxNodeWidth, 200) */
    wrapWidths: [200, 170, 140, 120, 100] as readonly number[],
    /** A circle's label wraps at this share of the others' width */
    circleWrap: 0.7,
    fontSize: 14,
    lineHeight: 18,
    padX: 14,
    padY: 6,
    minWidth: 36,
    defaultRadius: 4,
    roundedRadius: 12,
    circlePad: 5,
    minCircleRadius: 18,
    /** Each bump of a cloud's outline, or point of a bang's, about this long */
    cloudBump: 26,
    bangBump: 22,
    /** The default shape's line along its bottom: its fill this much darker */
    underlineShade: 0.35,
    underlineWidth: 2,

    rootFill: '#33415c',
    textColor: '#1b2430',
    lightText: '#ffffff',

    /** Between the root and its children; a node and its children */
    rootGap: 40,
    levelGap: 28,
    /** Between siblings' subtrees; the root's children's subtrees */
    siblingGap: 8,
    branchGap: 16,
    /** Between the two sides, where a branch sits over or under the root */
    centerGap: 16,
    /** An edge's width where it leaves a node at each depth, the root's
     *  first; it narrows to the next one's on its way to the child, and
     *  the last holds for those deeper */
    edgeWidths: [7, 5, 3.5, 2.25, 1.5] as readonly number[],
    /** How far an edge's end reaches under its node, at most */
    edgeInset: 12,
    margin: 8,
  },
  gantt: {
    // 6.5 inches at 96 px an inch: a US Letter page's text column with
    // one-inch margins, so Word shows the chart at the size it's drawn
    width: 624,
    margin: 8,

    fontSize: 12,
    lineHeight: 15,
    barHeight: 20,
    rowHeight: 24,
    rowsGap: 6,
    barRadius: 3,
    barStrokeWidth: 1.5,
    textGap: 5,
    textPad: 4,

    sectionFontSize: 12,
    sectionLineHeight: 15,
    sectionPadX: 10,
    sectionMaxWidth: 190,
    sectionFills: ['#e8ecf6', '#ffffff', '#faf3d7', '#ffffff'] as string[],
    sectionTextColor: '#1b2430',

    axisFontSize: 11,
    axisLineHeight: 14,
    axisGap: 4,
    axisTextColor: '#3a4352',
    gridColor: '#d8dde5',
    gridWidth: 1,
    excludeFill: '#eceef2',

    taskFill: '#6f7fbc',
    taskStroke: '#46558f',
    taskTextColor: '#ffffff',
    activeFill: '#c9d1f2',
    activeStroke: '#46558f',
    doneFill: '#d4d8df',
    doneStroke: '#8a919d',
    critFill: '#c8463f',
    critStroke: '#e39591',
    darkTextColor: '#1b2430',
    outsideTextColor: '#1b2430',
    milestoneScale: 0.8,

    vertColor: '#2a3a78',
    vertWidth: 1.6,
    vertFontSize: 12,
    vertLineHeight: 15,
    todayColor: '#d9443c',
    todayWidth: 2,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 10,
  },
  /** A user journey: sizes smaller than Mermaid's (whose tasks are 150 px
   *  wide, 50 apart) so five tasks and a short legend, as in Mermaid's
   *  example, fit a 6.5-inch column (624 px) */
  journey: {
    margin: 8,
    fontSize: 13,
    lineHeight: 16,
    taskWidth: 98,
    taskGap: 10,
    padX: 6,
    padY: 8,
    taskMinHeight: 40,
    sectionMinHeight: 30,
    sectionPadY: 6,
    /** Between the section row and the task row, where the dots stand */
    rowGap: 10,
    radius: 3,
    textColor: '#1b2430',
    lightText: '#ffffff',
    /** A task before any section, which has no section's color */
    plainFill: '#d4d8df',

    actorRadius: 6,
    actorStroke: '#1b2430',
    actorStrokeWidth: 1,
    /** A task's first dot from its left edge, and the next so far on */
    dotInset: 14,
    dotStep: 10,

    legendFontSize: 13,
    legendLineHeight: 16,
    legendRow: 20,
    legendWrap: 120,
    legendTextGap: 6,
    legendGap: 20,
    legendTextColor: '#3a4352',

    axisColor: '#2f3a4a',
    axisWidth: 2.5,
    arrowLength: 11,
    arrowWidth: 10,
    /** From the tasks' bottom down to the axis */
    axisGap: 26,
    /** How far past the last task the arrow's tip reaches */
    axisOverrun: 14,

    lineColor: '#7a8291',
    lineWidth: 1,
    lineDash: [4, 2] as number[],
    /** How far past the lowest face the dashed lines run */
    lineOverrun: 10,

    faceRadius: 13,
    /** Between the faces of scores one apart */
    faceStep: 28,
    /** From the axis down to the top of a 5's face */
    faceGap: 20,
    faceFill: '#fff6d6',
    faceStroke: '#9a9488',
    faceStrokeWidth: 1.5,
    featureColor: '#4a5260',
    eyeRadius: 1.8,
    mouthWidth: 1.5,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 10,
  },
  er: {
    nameFontSize: 14,
    nameLineHeight: 18,
    namePadY: 7,
    attrFontSize: 13,
    attrLineHeight: 17,
    rowPadY: 4,
    /** Each side of a column's text */
    cellPadX: 8,
    /** Round the name of an entity with no attributes */
    plainPadX: 14,
    plainPadY: 14,
    minWidth: 100,

    headerFill: '#eef2f8',
    rowOdd: '#ffffff',
    rowEven: '#f4f6fa',
    boxStroke: '#50617d',
    boxStrokeWidth: 1.25,
    dividerWidth: 0.75,
    textColor: '#1b2430',
    commentColor: '#3a4658',

    edgeColor: '#5b6576',
    edgeWidth: 1.25,
    dashed: [6, 4] as number[],
    /** The crow's-foot marks, each so far back from the box along its line */
    markWidth: 1.1,
    barSpread: 8,
    crowLength: 16,
    crowSpread: 8,
    circleRadius: 5,
    oneBars: [8, 14] as number[],
    zeroOrOneBar: 8,
    zeroOrOneCircle: 19,
    oneOrMoreBar: 22,
    zeroOrMoreCircle: 27,
    /** How far back from the box the marks reach, the line straight there */
    markReach: 34,
    /** The least room past the straight part for the line to bend in */
    stubSlack: 8,
    loopSize: 40,
    /** The least length of a box's side each loop on it has, so the marks
     *  of its ends and its neighbours' stay apart (ends are 0.4 of a band
     *  from the next loop's) */
    loopBand: 50,

    labelFontSize: 12.5,
    labelLineHeight: 16,
    labelPadX: 5,
    labelPadY: 2,
    labelFill: '#ffffff',
    labelColor: '#3a4352',
    wrapWidth: 200,

    placeholderSize: 24,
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

    nodeSep: 50,
    rankSep: 80,
    edgeSep: 16,
    portGap: 44,
    /** The least gap between ends on a face, for their marks */
    portGapMin: 22,
    /** How much of a face its ends spread over */
    portSpan: 0.8,
    margin: 8,
  },
  timeline: {
    fontSize: 14,
    lineHeight: 18,
    padX: 8,
    padY: 8,
    cornerRadius: 5,
    /** The darker band along a box's bottom, and how far toward black its
     *  color is from the box's */
    accentHeight: 3,
    accentShade: 0.3,
    textColor: '#1b2430',
    lightText: '#ffffff',
    /** Periods before the first section, which has no color of its own */
    plainFill: '#eef2f8',

    // Left to right: periods in a row, events in a column below each.
    // Boxes narrow from boxWidth to minBoxWidth so that the row fits
    // fitWidth, a 6.5-inch column, which Word scales a wider picture to
    boxWidth: 120,
    minBoxWidth: 90,
    fitWidth: 624,
    gap: 10,
    eventGap: 8,
    sectionGap: 14,
    /** From the periods to the line across, and from it to the events */
    axisGap: 22,
    axisLead: 16,
    axisTail: 16,
    axisColor: '#50617d',
    axisWidth: 3,
    axisArrowLength: 12,
    axisArrowWidth: 11,
    connectorColor: '#8892a3',
    connectorWidth: 1.25,
    connectorDash: [4, 3] as number[],
    connectorTail: 16,
    connectorArrowLength: 8,
    connectorArrowWidth: 7,

    // Top down: periods left of the line down, events right of it
    periodWidth: 170,
    eventWidth: 250,
    periodToAxis: 16,
    axisToEvent: 36,
    rowGap: 16,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    margin: 10,
  },
  /** Block diagrams: blocks, edges and composites as flowcharts draw
   *  nodes, edges and subgraphs */
  block: {
    /** Between blocks in a grid and inside a composite's sides, as
     *  Mermaid's block padding */
    padding: 8,
    /** Around a block arrow's label */
    arrowPad: 8,
    margin: 8,
  },
  /** Columns side by side, each a tinted box with its title at the top
   *  and its tasks as white cards stacked below, as Mermaid draws them */
  kanban: {
    /** A column's width, Mermaid's sectionWidth, and the least and most
     *  the front matter may set it to */
    sectionWidth: 200,
    minSectionWidth: 80,
    maxSectionWidth: 1000,
    columnGap: 5,
    columnRadius: 5,
    /** Column fills: the categorical colors, in turn, this far to white */
    columnTint: 0.82,
    titleFontSize: 14,
    titleLineHeight: 18,
    titlePadX: 8,
    titlePadY: 4,
    /** The least height of the band the titles are in, alike in every column */
    titleBand: 25,
    /** Below a column's last card, and an empty column's room below its title */
    columnPadBottom: 10,
    emptyHeight: 25,

    /** A card's inset from its column's sides, and the gap between cards */
    cardInset: 7.5,
    cardGap: 5,
    cardRadius: 5,
    cardFill: '#ffffff',
    cardStroke: '#50617d',
    cardStrokeWidth: 1,
    fontSize: 14,
    lineHeight: 18,
    /** Text's inset from a card's left, and from its right */
    padX: 10,
    /** A card written in [ ], ( ) or {{ }}, which Mermaid pads twice */
    framedPadX: 20,
    padRight: 10,
    /** Above and below a card's text; Mermaid takes a quarter of a line
     *  off both where a ticket or assignee is under the title */
    padY: 10,
    /** The least gap between a ticket and an assignee on one row */
    metaGap: 8,
    textColor: '#1b2430',

    /** The line down a card's left edge for its priority, by Mermaid's
     *  names for them; Medium has none */
    priority: { 'Very High': '#c43f3e', High: '#e8743b', Low: '#3570b8', 'Very Low': '#8fbce6' } as Readonly<Record<string, string>>,
    priorityInset: 2,
    priorityWidth: 4,
    margin: 10,
  },
  requirement: {
    typeFontSize: 12.5,
    typeLineHeight: 16,
    nameFontSize: 14,
    nameLineHeight: 18,
    fieldFontSize: 13,
    fieldLineHeight: 17,
    padX: 12,
    padY: 7,
    /** Between the fields and the divider above them */
    fieldGap: 5,
    /** A field's text wraps to this width */
    wrapWidth: 260,
    minWidth: 100,

    boxFill: '#eef2f8',
    boxStroke: '#50617d',
    boxStrokeWidth: 1.25,
    dividerWidth: 1,
    textColor: '#1b2430',
    typeColor: '#3a4658',

    edgeColor: '#5b6576',
    edgeWidth: 1.25,
    dashed: [6, 4] as number[],
    /** The open arrow at a relationship's target: its length back along
     *  the line and its half-width */
    arrowLength: 11,
    arrowSpread: 6,
    /** The crossed circle at a container's end of contains */
    containsRadius: 7,
    loopSize: 22,

    labelFontSize: 12.5,
    labelLineHeight: 16,
    labelPadX: 5,
    labelPadY: 2,
    labelFill: '#ffffff',
    labelColor: '#3a4352',

    nodeSep: 40,
    rankSep: 64,
    edgeSep: 14,
    portGap: 24,
    /** The least gap between ends on a face, for their marks */
    portGapMin: 18,
    /** How much of a face its ends spread over */
    portSpan: 0.7,
    margin: 8,
  },
  /** A Sankey diagram's sizes are Mermaid's (its config can change most);
   *  its nodes take the categorical colors */
  sankey: {
    /** The extent nodes are laid out in, labels aside: Mermaid's 600 by
     *  400, which with its margin fits a 6.5-inch column at its size */
    width: 600,
    height: 400,
    /** What a config's width and height are kept within */
    minExtent: 1,
    maxExtent: 2400,
    nodeWidth: 10,
    nodePadding: 12,
    maxNodeWidth: 200,
    maxNodePadding: 200,
    /** Added to the padding between nodes where values are shown, as
     *  Mermaid adds it */
    valuePadding: 15,
    /** The least height a node or a link is drawn at, so one of no value
     *  still shows */
    minThickness: 1,
    /** The least share of the height that nodes take in a full column:
     *  where the padding would leave less, it's narrowed (Mermaid keeps it,
     *  and its nodes and links shrink to nothing) */
    minNodeShare: 1 / 3,
    /** The least room between columns for links, or a third of the width
     *  for each column and each room where that's less: where the width
     *  leaves less, nodes are narrowed */
    minColumnGap: 20,
    /** The most characters of a prefix or suffix */
    maxAffix: 100,

    fontSize: 14,
    lineHeight: 18,
    labelGap: 6,
    textColor: '#1b2430',
    /** An outlined label's backing, and the space it leaves round the text */
    outlineFill: '#ffffff',
    outlinePadX: 2,
    outlinePadY: 1,
    outlineRadius: 2,
    /** How much of a link's color is white: Mermaid draws links at half
     *  opacity, on white here */
    linkWhite: 0.5,
    /** A gradient link is drawn as slices, each a step of the gradient of
     *  at most `sliceStep` in any of red, green and blue (of 255), and no
     *  narrower than `sliceWidth`, each overlapping the next by
     *  `sliceOverlap` */
    sliceStep: 4,
    sliceWidth: 8,
    maxSlices: 32,
    sliceOverlap: 0.6,
    margin: 8,
  },
  venn: {
    /** The box the circles are fitted in, Mermaid's 16:9 at the width of
     *  a 6.5-inch text column, less `padding` all round */
    width: 624,
    height: 351,
    padding: 12,
    /** How much of its color a set's fill shows, over white: Mermaid's
     *  circles are 0.1 opaque; a little more reads in print */
    fillOpacity: 0.2,
    strokeWidth: 2,
    /** The most area overlaps' fills may cover, in all, as a multiple of
     *  the box's: past it, deeper overlaps are left undrawn, so a picture
     *  of many sets all overlapping draws in good time */
    overlapBudget: 8,
    /** The same for see-through unions' fills laid over the overlaps:
     *  past it, they're laid over the shallower overlaps only */
    unionBudget: 1.5,
    /** The most paints, in all, see-through unions' fills are checked
     *  against, so a diagram of many draws in good time */
    unionChecks: 4000,
    /** How much darker than its circle, in HSL lightness points, a set's
     *  label is, as Mermaid has it */
    labelDarken: 30,
    setFontSize: 17,
    setLineHeight: 21,
    unionFontSize: 15,
    unionLineHeight: 19,
    textFontSize: 13,
    textLineHeight: 16,
    /** Between an area's label and its text nodes, and between their rows */
    textGap: 6,
    /** Between text nodes side by side */
    textColumnGap: 10,
    /** The least width text nodes are set out across, where their part
     *  is narrower */
    textMinWidth: 60,
    textColor: '#1b2430',

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 8,
    margin: 8,
  },
  git: {
    // Mermaid's sizes. Along the way commits run, one commit is a step
    // from the next (more where flat labels or tags need room); across,
    // one branch's line is a lane step from the next, more where commit
    // labels are turned
    commitStep: 50,
    laneStep: 50,
    turnedLabelRoom: 40,
    commitRadius: 10,
    mergeInnerRadius: 6,
    highlightOuter: 20,
    highlightInner: 12,
    crossHalf: 5,
    crossWidth: 3,
    cherryRadius: 2.75,
    /** A merge's inner circle, a reverse commit's cross, a highlight's
     *  inner square and a cherry-pick's cherries */
    innerFill: '#ffffff',
    cherryPickFill: '#3a4352',
    arrowWidth: 8,
    curveRadius: 20,
    reroutedRadius: 10,
    /** Rerouted edges keep this far from branches' lines and each other */
    laneClearance: 10,

    branchLineColor: '#8892a3',
    branchLineWidth: 1,
    branchLineDash: [2, 2] as number[],
    branchFontSize: 13,
    branchLineHeight: 16,
    branchPadX: 9,
    branchPadY: 2,
    branchRadius: 4,
    textColor: '#1b2430',
    lightText: '#ffffff',

    labelFontSize: 11,
    labelLineHeight: 13,
    labelPad: 2,
    labelFill: '#e9edf3',
    tagFontSize: 11,
    tagLineHeight: 13,
    tagPad: 4,
    tagPoint: 8,
    tagFill: '#f7f9fc',
    tagStroke: '#8892a3',
    tagHole: '#50617d',
    tagStep: 20,
    /** Room kept between labels, or tags, of neighboring commits */
    gap: 6,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
    margin: 8,
  },
  radar: {
    /** The chart's square, its radius half the smaller side, as Mermaid's
     *  width and height (600) make it; these leave room in a 6.5-inch
     *  column for the labels and legend */
    width: 340,
    height: 340,
    margin: 10,
    textColor: '#1b2430',

    axisColor: '#50617d',
    axisWidth: 1.5,
    labelFontSize: 12,
    labelLineHeight: 15,
    /** Past the label's spot (axisLabelFactor of the radius), outward */
    labelPad: 4,
    labelWrap: 150,
    /** The least room between two axes' labels */
    labelGap: 2,

    /** Rings stacked as Mermaid's see-through ones: each the fill at this
     *  opacity over those it covers */
    graticuleColor: '#d3d9e2',
    graticuleFill: '#dfe4eb',
    graticuleOpacity: 0.3,
    graticuleWidth: 1,

    /** A curve's fill is its color at this opacity on white, as Mermaid's
     *  curveOpacity */
    curveOpacity: 0.5,
    curveWidth: 2,

    legendFontSize: 12,
    legendLineHeight: 15,
    legendBox: 12,
    legendRow: 20,
    legendTextGap: 4,
    legendGap: 16,
    legendWrap: 160,

    titleFontSize: 16,
    titleLineHeight: 20,
    titleGap: 12,
  },
  ishikawa: {
    fontSize: 14,
    lineHeight: 17,
    textColor: '#1b2430',
    lineColor: '#50617d',
    fill: '#eef2f8',
    spineWidth: 2,
    boneWidth: 2,
    causeWidth: 1,
    /** Arrowheads where a bone meets the spine, and where a cause's meets
     *  its parent's: as long as they are wide, as Mermaid's */
    boneArrow: 10,
    causeArrow: 6,

    /** The head's text wraps at this; the head is at least so big, and as
     *  tall as twice its text and headPadY */
    headWrap: 110,
    headMinWidth: 60,
    headMinHeight: 40,
    headPadY: 40,
    /** Between the head and the first bones */
    headGap: 20,
    /** A category's box round its label */
    boxPadX: 20,
    boxPadY: 2,
    /** A cause's label wraps at this */
    labelWrap: 100,

    /** Bones' length, shared between the two sides by their causes, the
     *  least share of it a side has, and a cause with no causes' share of
     *  its side's */
    boneLength: 250,
    minShare: 0.3,
    leafShare: 0.2,
    /** A bone's slant from the spine, in degrees */
    angle: 82,
    /** A level bone's length: stub with no causes, base and perCause with */
    stub: 30,
    boneBase: 60,
    bonePerCause: 5,
    /** The least room down a bone between causes' labels, past their height */
    labelGap: 8,
    /** Between a pair of bones and the pair before it, where they'd meet */
    pairGap: 10,
    margin: 10,
  },
  packet: {
    blockFill: '#eef2f8',
    blockStroke: '#50617d',
    blockStrokeWidth: 1,
    textColor: '#1b2430',
    /** The bit numbers over each box */
    bitColor: '#3a4658',
    labelFontSize: 14,
    /** The least size a label shrinks to, to fit its box */
    minLabelFontSize: 7,
    /** A label's line height, as a share of its size */
    labelLeading: 1.25,
    /** Between a label and its box's sides, and its top and bottom */
    labelPadX: 2,
    labelPadY: 1,
    bitFontSize: 11,
    bitLineHeight: 13,
    /** The band Mermaid adds above each row for its bit numbers */
    bitBand: 10,
    /** The least room between two bit numbers on a row */
    bitGap: 2,
    titleFontSize: 16,
    titleLineHeight: 20,
  },
} as const;
