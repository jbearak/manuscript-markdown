import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from 'bun:test';
import fc from 'fast-check';
import JSZip from 'jszip';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { inflateSync } from 'zlib';
import MarkdownIt from 'markdown-it';
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { main } from '../cli';
import { convertDocx } from '../converter';
import { convertMdToHtml } from '../html-export';
import { findCrossRefProblems, scanCrossRefLabels } from '../lsp/crossref-language';
import { parseMd, promoteMermaidDiagrams } from '../md-to-docx';
import { convertMdToDocx } from '../../test/paper';
import { convertDocxToPdf } from '../pdf-export';
import { FontSet } from '../pdf/fonts';
import { compileSvg } from '../pdf/svg';
import { manuscriptMarkdownPlugin, type ManuscriptMarkdownIt } from '../preview/manuscript-markdown-plugin';
import { diagramFigure, diagramSize, sizedScale, withFigureOptions } from './cell-options';
import { parseFlowchart } from './flowchart-parse';
import { MAX_NODES } from './flowchart-render';
import { isMermaidInfo, renderMermaid, type MermaidDiagram } from './index';
import { MAX_DOCUMENT_DIAGRAM_SVG } from './info';
import { sceneToPng } from './raster';
import * as renderer from './renderer';
import type { Scene, Shape } from './scene';
import { diagramMetadata, diagramSource, fenceMarkdown } from './source';

function draw(source: string): MermaidDiagram {
  const r = renderMermaid(source);
  if (!r.ok) throw new Error(r.error);
  return r.diagram;
}

const GALLERY: Record<string, string> = {
  branch: 'graph TD\n  A[Start] --> B{Is it working?}\n  B -->|Yes| C[Great]\n  B -->|No| D[Debug]\n  D --> B\n  C --> E((End))',
  lr: 'flowchart LR\n  A[Hard edge] -->|Link text| B(Round edge)\n  B --> C{Decision}\n  C -->|One| D[Result one]\n  C -->|Two| E[Result two]',
  subgraphs: 'flowchart TB\n  c1-->a2\n  subgraph one\n  a1-->a2\n  end\n  subgraph two\n  b1-->b2\n  end\n  one --> two\n  two --> c2',
  nested: 'graph BT\n  subgraph outer [Outer box]\n    subgraph inner [Inner box]\n      x --> y\n    end\n    y --> z\n  end\n  start --> x',
  shapes: 'graph RL\n  a([stadium]) --> b[[sub]] --> c[(db)] --> d((circle))\n  d --> e>flag] --> f{{hex}} --> g[/lr/] --> h[\\ll\\]\n  h --> i[/tr\\] --> j[\\ta/] --> k(((double)))',
  metaShapes: 'flowchart LR\n  A@{ shape: doc, label: "Report" } --> B@{ shape: cyl, label: "Store" } --> C@{ shape: docs, label: "Copies" }\n  C --> D@{ shape: procs, label: "Batch" } --> E@{ shape: bucket, label: "Bucket" }\n  E --> F@{ shape: das } --> G@{ shape: tri, label: "Extract" } --> H@{ shape: fork }\n  H --> I@{ shape: sm-circ } --> J@{ shape: comment, label: "A note" }\n  K@{ icon: "fa:user", form: "square", label: "User", pos: "t" } --> L@{ img: "https://example.com/a.png", label: "Image", w: 60, h: 40 }',
  edgeIds: 'flowchart TB\n  A e1@==> B\n  A e2@--> C\n  B e3@-->|miss| D@{ shape: lin-cyl, label: "Disk" }\n  e1@{ curve: linear }\n  e2@{ animate: true }\n  classDef hot stroke:#c43f3e\n  class e3 hot',
  long: 'graph TD\n  A["A long label that wraps across more than one line in its box"] --> B\n  A --> C --> D --> E\n  A --> E\n  B --> E',
  sequence: 'sequenceDiagram\n  title Login\n  autonumber\n  actor U as User\n  participant W as Web app\n  U->>+W: Open\n  W-->>-U: Form\n  U-)W: Submit\n  activate W\n  W->>W: Check\n  Note right of W: Hash and compare\n  alt Valid\n    W-->>U: Welcome\n  else Invalid\n    W--xU: Error\n  end\n  deactivate W\n  Note over U,W: One hour',
  gantt: 'gantt\n  title Adding Gantt diagram functionality\n  dateFormat YYYY-MM-DD\n  excludes weekends\n  section A section\n  Completed task :done, des1, 2014-01-06, 2014-01-08\n  Active task :active, des2, 2014-01-09, 3d\n  Future task : des3, after des2, 5d\n  section Critical tasks\n  Completed task in the critical line :crit, done, 2014-01-06, 24h\n  Create tests for parser :crit, active, 3d\n  Add to mermaid :until isadded\n  Functionality added :milestone, isadded, 2014-01-25, 0d\n  section Documentation\n  Describe gantt syntax :active, a1, after des1, 3d\n  Add another diagram to demo page :doc1, after a1, 48h',
  ganttCompact: '---\ndisplayMode: compact\n---\ngantt\n  dateFormat HH:mm\n  axisFormat %H:%M\n  topAxis\n  todayMarker off\n  section Morning\n  Initial vert : vert, v1, 17:30, 2m\n  Task A : a, 17:31, 3m\n  Task B : b, 17:32, 8m\n  section Later\n  Final milestone : milestone, m2, 17:58, 4m\n  Task C : after b, 10m',
  sequenceBlocks: 'sequenceDiagram\n  participant C as Clinic\n  box rgba(0, 160, 255, 0.12) Central\n  participant R as Registry\n  participant S as Statistician\n  end\n  rect rgb(230, 240, 255)\n  C->>R: Result\n  end\n  par Notify\n    R->>C: Report\n  and Analyse\n    R->>S: Extract\n  end\n  loop Daily\n    opt Outlier\n      Note left of C: Checked<br>twice\n    end\n  end\n  critical Lock\n    S->>R: Freeze\n  option Timeout\n    S->>S: Retry\n  end\n  break Missing\n    R--)C: Again\n  end\n  C<<-->>S: Sync',
  // Participant types (a collections box's copy overlaps it, so it's in sequence.test.ts), create and destroy, half heads, central connections
  sequenceTypes: 'sequenceDiagram\n  autonumber\n  participant W@{ "type": "boundary", "alias": "Web" }\n  participant C@{ "type": "control" } as Checker\n  participant Q@{ "type": "queue" }\n  actor U\n  W->>C: Check\n  create participant D@{ "type": "database" } as Store\n  C->>()D: Read\n  create participant E@{ "type": "entity" }\n  D-|\\E: Row\n  destroy E\n  E/|--C: Done\n  C<<->>C: Retry\n  C()-//Q: Queue\n  Q-->>U: Notify',
  pie: 'pie showData title Key elements in Product X\n  "Calcium" : 42.96\n  "Potassium" : 50.05\n  "Magnesium" : 10.01\n  "Iron" :  5',
  pieWhole: 'pie\n  accTitle: One slice\n  "All of it" : 99.5\n  "A sliver" : 0.4 %% under 1%, in the legend only',
  gitGraph: 'gitGraph\n  commit id: "ZERO" tag: "v0"\n  branch develop\n  branch release order: 1\n  commit id:"A"\n  checkout main\n  commit id:"ONE" type: HIGHLIGHT\n  checkout develop\n  commit id:"B" type: REVERSE\n  checkout main\n  merge develop id:"MERGE"\n  checkout release\n  cherry-pick id:"MERGE" parent:"B"\n  checkout develop\n  commit\n  merge main',
  gitGraphDown: '---\ntitle: Releases\nconfig:\n  gitGraph:\n    rotateCommitLabel: false\n    parallelCommits: true\n---\ngitGraph TB:\n  commit\n  branch "feature/login"\n  commit id: "form"\n  commit id: "check" tag: "rc1"\n  checkout main\n  commit\n  merge "feature/login" tag: "v1.0"',
  classes: 'classDiagram\n  note "From Duck till Zebra"\n  Animal <|-- Duck\n  note for Duck "can fly<br>can swim"\n  Animal <|-- Fish\n  Animal : +int age\n  Animal: +isMammal()\n  class Duck{\n    <<bird>>\n    +String beakColor\n    +swim()$\n    +quack()* bool\n  }\n  Duck "1" *-- "2" Wing : has\n  Fish o-- Fin\n  Fish ..> Water\n  Fish ..|> Swimmer\n  Wing -- Feather\n  Fin .. Scale\n  Swimmer --() Diving',
  classNamespaces: 'classDiagram\n  direction LR\n  namespace Shop["Online shop"] {\n    class Customer {\n      +String name\n    }\n    class Order~T~ {\n      +total() Money\n    }\n  }\n  namespace Pay.Cards {\n    class Card\n  }\n  Customer "1" --> "*" Order : places\n  Order --> Card : paid by\n  Card <|--|> Order\n  class Order:::hot\n  classDef hot fill:#ffe0e0',
  state: 'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Submitted : submit\n  state Review {\n    [*] --> Screening\n    state Decide <<choice>>\n    Screening --> Decide\n  }\n  Submitted --> Review\n  Review --> Published : approved\n  note right of Published : Public now\n  Published --> [*]',
  stateConcurrent: 'stateDiagram\n  direction LR\n  state fork_state <<fork>>\n  [*] --> fork_state\n  fork_state --> Active\n  state Active {\n    a1 --> a2\n    --\n    b1 --> b2\n  }\n  s1 : Title\n  s1 : Body\n  fork_state --> s1\n  s1 --> x\n  state Outer {\n    x --> y\n  }\n  classDef hot fill:#f96\n  class y hot',
  er: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains\n  CUSTOMER }|..|{ DELIVERY-ADDRESS : uses\n  PRODUCT |o--o| LINE-ITEM : "appears in"\n  CUSTOMER {\n    string name\n    string email PK "login"\n  }\n  ORDER {\n    int id PK, FK\n    date? placedAt\n  }\n  NODE ||--o{ NODE : "leads to"',
  erSubgraphs: 'erDiagram\n  direction LR\n  subgraph billing [Billing]\n    INVOICE ||--|{ LINE : has\n    subgraph empty\n    end\n  end\n  p[Person]:::hot\n  p one or more optionally to zero or one CAR : drives\n  p 1 to many(0) billing : pays\n  classDef hot fill:#ffe0e0\n  style CAR stroke:#c00,stroke-dasharray: 4 2',
  timeline: 'timeline\n  title England\'s History\n  section Stone Age\n    7600 BC : Britain\'s oldest known house was built in Orkney, Scotland\n    6000 BC : Sea levels rise and Britain becomes an island.<br> The people who live here are hunter-gatherers.\n  section Bronze Age\n    2300 BC : People arrive from Europe and settle in Britain.\n            : New styles of pottery appear.\n    2200 BC : The last major building works are completed at Stonehenge.',
  timelineDown: 'timeline TD\n  accTitle: Releases\n  2021 : Alpha : Beta\n  2022 : 1.0\n       : 1.1 #59; patch\n  2023',
  xychart: 'xychart\n  title "Sales Revenue"\n  x-axis [jan, feb, mar, apr, may, jun]\n  y-axis "Revenue (in $)" 4000 --> 11000\n  bar "Sales" [5000, 6000, 7500, 8200, 9500, 10500]\n  line "Trend" [5000, 6000, 7500, 8200, 9500, 10500]',
  quadrant: 'quadrantChart\n  title Reach and engagement of campaigns\n  x-axis Low Reach --> High Reach\n  y-axis Low Engagement --> High Engagement\n  quadrant-1 We should expand\n  quadrant-2 Need to promote\n  quadrant-3 Re-evaluate\n  quadrant-4 May be improved\n  Campaign A: [0.3, 0.6]\n  Campaign B:::big: [0.45, 0.23] color: #e8743b\n  Campaign C: [0, 1] radius: 9, stroke-color: #1b2430, stroke-width: 2px\n  classDef big radius: 12',
  quadrantText: 'quadrantChart\n  accTitle: Priorities\n  x-axis Urgent --> Not Urgent\n  y-axis "Not important" --> "Important ❤"\n  quadrant-1 Plan\n  quadrant-2 Do\n  quadrant-3 Delegate\n  quadrant-4 Delete',
  xychartHorizontal: 'xychart-beta horizontal\n  accTitle: Doses\n  x-axis "Dose (mg)" 0 --> 50\n  y-axis "Response"\n  bar [2.3, 45, .98, -3.4]\n  line [1 "low", 20, 30 "high", 4]',
  requirement: 'requirementDiagram\n  requirement test_req {\n    id: 1\n    text: the test text.\n    risk: high\n    verifymethod: test\n  }\n  functionalRequirement test_req2 {\n    id: 1.1\n    text: "the **second** test text."\n  }\n  element test_entity {\n    type: simulation\n    docRef: reqs/test_entity\n  }\n  test_entity - satisfies -> test_req2\n  test_req - contains -> test_req2\n  test_req <- copies - test_entity\n  test_req - traces -> test_req',
  requirementLR: 'requirementDiagram\n  direction LR\n  designConstraint "c one":::hot {\n    risk: low\n  }\n  element e {\n  }\n  e - verifies -> "c one"\n  "c one" - refines -> e\n  classDef hot fill:#ffe0e0\n  style e stroke:#c00',
  mindmap: 'mindmap\n  root((mindmap))\n    Origins\n      Long history\n      ::icon(fa fa-book)\n      Popularisation\n        British popular psychology author Tony Buzan\n    Research\n      On effectiveness<br/>and features\n      On Automatic creation\n        Uses\n            Creative techniques\n            Strategic planning\n    Tools\n      Pen and paper\n      Mermaid',
  mindmapShapes: 'mindmap\n  %% each shape\n  id1["`**Shapes** of\nnodes`"]\n    a[Square]\n      b(Rounded)\n    c((Circle))\n    d))Bang((\n      e)Cloud(\n    f{{Hexagon}}\n    :::urgent large\n    Default #9829;',
  sankey: 'sankey\n\n%% source,target,value\nSolar,Grid,60\nWind,Grid,290\nGas,"Thermal, gas",150\n"Thermal, gas",Grid,95\n"Thermal, gas",Losses,55\nGrid,Homes,250\nGrid,Industry,195',
  sankeyConfig: '---\nconfig:\n  sankey:\n    showValues: false\n    linkColor: source\n    nodeAlignment: left\n    labelStyle: outlined\n---\nsankey-beta\nA,B,10\nA,C,4\nB,D,6\nC,D,3',
  journey: 'journey\n  title My working day\n  section Go to work\n    Make tea: 5: Me\n    Go upstairs: 3: Me\n    Do work: 1: Me, Cat\n  section Go home\n    Go downstairs: 5: Me\n    Sit down: 5: Me',
  journeyPlain: 'journey\n  accTitle: Errands\n  Wake up: 2: Me # before any section\n  section Errands #amp; chores\n    Buy groceries for the week<br>and pay: 4: Me, Partner, Kid\n    Wait in line: 1: Partner',
  venn: 'venn-beta\n  title What makes a good feature\n  set Desirable\n  set Feasible\n  set Viable\n  union Desirable,Feasible["Buildable"]\n  union Feasible,Viable["Sustainable"]\n  union Desirable,Viable["Marketable"]\n  union Desirable,Feasible,Viable["Ship it"]',
  vennStyled: 'venn-beta\n  set A["Frontend"]:20\n    text A1["React"]\n    text A2["Design Systems"]\n  set B["Backend"]:12\n    text B1["API"]\n  union A,B["Shared"]:3\n    text AB1["OpenAPI"]\n  set C["Ops"]:6\n  style A fill:#ff6b6b\n  style A,B color:#333, fill:#fff0c0\n  style A1 color:red',
  radar: 'radar-beta\n  title Restaurant Comparison\n  axis food["Food Quality"], service["Service"], price["Price"]\n  axis ambiance["Ambiance"]\n  curve a["Restaurant A"]{4, 3, 2, 4}\n  curve b["Restaurant B"]{3, 4, 3, 3}\n  curve c{ ambiance: 1, food: 5, price: 2, service: 3 }\n  max 5',
  radarPolygon: '---\nconfig:\n  radar:\n    axisScaleFactor: 0.8\n    curveTension: 0.1\n---\nradar-beta\n  axis a, b, c, d, e\n  curve c1{1,2,3,4,5}, c2{5,4,3,2,1}\n  graticule polygon\n  ticks 4\n  showLegend false',
  ishikawa: 'ishikawa-beta\n  Blurry Photo\n  Process\n    Out of focus\n    Shutter speed too slow\n  User\n    Shaky hands\n  Equipment\n    LENS\n      Inappropriate lens\n      Dirty lens\n    SENSOR\n      Dirty sensor\n  Environment',
  treemap: 'treemap-beta\n  title Budget\n"Operations"\n    "Salaries": 700000\n    "Equipment": 200000\n    "Supplies": 100000\n"Marketing"\n    "Advertising": 400000\n    "Events": 100000\n"Reserve": 50000',
  treemapStyled: '---\nconfig:\n  treemap:\n    valueFormat: "$,.0f"\n    padding: 6\n---\ntreemap\n"Section 1"\n    "Leaf 1.1": 12\n    "Section 1.2":::class1\n      "Leaf 1.2.1": 12\n"Section 2"\n    "Leaf 2.1": 20:::class1\n    "Leaf 2.2", 25\nclassDef class1 fill:red,color:blue,stroke:#FFD600;',
  packet: '---\ntitle: "TCP Packet"\n---\npacket\n  0-15: "Source Port"\n  16-31: "Destination Port"\n  32-63: "Sequence Number"\n  64-95: "Acknowledgment Number"\n  96-99: "Data Offset"\n  100-105: "Reserved"\n  106: "URG"\n  107: "ACK"\n  108: "PSH"\n  109: "RST"\n  110: "SYN"\n  111: "FIN"\n  112-127: "Window"\n  128-143: "Checksum"\n  144-159: "Urgent Pointer"\n  160-191: "(Options and Padding)"\n  192-255: "Data (variable length)"',
  packetDescending: '---\nconfig:\n  packet:\n    bitsPerRow: 16\n    bitOrder: descending\n---\npacket-beta\n  title Control register\n  +8: "DATA"\n  +4: "TYPE"\n  12: "EN"\n  13-15: "RESERVED"\n  +20: "A field that wraps onto the next two rows"',
  block: 'block-beta\n  columns 3\n  a["A label"] b:2\n  block:g["Group"]:2\n    columns 2\n    h i j(("J"))\n  end\n  r<["Next"]>(right)\n  space db[("Store")] e{"Pick"}\n  a --> db\n  h -- "uses" --> e\n  classDef hot fill:#ffe0e0\n  class b hot\n  style e stroke:#c00',
  blockArrows: 'block\n  columns 4\n  x1<["Both"]>(x) y1<["Up and down"]>(y) d1<["Fork"]>(x, down) all<[" "]>(x, y)\n  s1[/"lean"/] s2[\\"other"\\] s3[/"trap"\\] s4[\\"inv"/]\n  p1>"flag"] p2{{"hex"}} p3[["sub"]] p4((("double")))\n  p1 <--> p2\n  p2 -.-> p3\n  p3 ==x p4',
  kanban: 'kanban\n  todo[Todo]\n    a[Write the protocol]@{ assigned: \'jb\', priority: \'High\' }\n    b[Pilot the survey instrument with ten respondents]\n  [In progress]\n    c[Clean wave 2]@{ ticket: DATA-12, assigned: \'ab\', priority: \'Very Low\' }\n  done[Done]'
};

/** The box a shape covers */
function bounds(s: Shape): { x0: number; y0: number; x1: number; y1: number } | undefined {
  if (s.kind === 'rect') return { x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h };
  if (s.kind === 'ellipse') return { x0: s.cx - s.rx, y0: s.cy - s.ry, x1: s.cx + s.rx, y1: s.cy + s.ry };
  if (s.kind === 'polygon') {
    const xs = s.points.map(p => p[0]), ys = s.points.map(p => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  return undefined;
}

describe('which fences are diagrams', () => {
  it('reads mermaid and Quarto\'s {mermaid} as the first word of the info string', () => {
    expect(isMermaidInfo('mermaid')).toBe(true);
    expect(isMermaidInfo(' Mermaid  title')).toBe(true);
    expect(isMermaidInfo('{mermaid}')).toBe(true);
    expect(isMermaidInfo('mermaidx')).toBe(false);
    expect(isMermaidInfo('python')).toBe(false);
    expect(isMermaidInfo(undefined)).toBe(false);
  });
});

describe('flowchart syntax', () => {
  it('reads shapes, labels, quoted labels and entity codes', () => {
    const c = parseFlowchart('graph LR\n  a([one]) --> b{"two #quot;2#quot;"}\n  c[(three)]:::hot\n  d["line<br/>break"]');
    expect(c.direction).toBe('LR');
    expect(c.nodes.get('a')).toMatchObject({ shape: 'stadium', label: 'one' });
    expect(c.nodes.get('b')).toMatchObject({ shape: 'diamond', label: 'two "2"' });
    expect(c.nodes.get('c')).toMatchObject({ shape: 'cylinder', classes: ['hot'] });
    expect(c.nodes.get('d')!.label).toBe('line\nbreak');
  });

  it('reads edges of each stroke, head and length, with labels both ways', () => {
    const c = parseFlowchart('graph TD\nA --> B\nA --- C\nA -.-> D\nA ==> E\nA --o F\nA --x G\nA <--> H\nA ---> I\nA -- yes --> J\nA -->|no| K\nA ~~~ L\nA -. maybe .-> M');
    const e = (to: string) => c.edges.find(x => x.to === to)!;
    expect(e('B')).toMatchObject({ stroke: 'solid', head: 'arrow', tail: 'none', length: 1 });
    expect(e('C')).toMatchObject({ stroke: 'solid', head: 'none' });
    expect(e('D')).toMatchObject({ stroke: 'dotted', head: 'arrow' });
    expect(e('E')).toMatchObject({ stroke: 'thick', head: 'arrow' });
    expect(e('F').head).toBe('circle');
    expect(e('G').head).toBe('cross');
    expect(e('H')).toMatchObject({ head: 'arrow', tail: 'arrow' });
    expect(e('I').length).toBe(2);
    expect(e('J').label).toBe('yes');
    expect(e('K').label).toBe('no');
    expect(e('L').stroke).toBe('invisible');
    expect(e('M')).toMatchObject({ stroke: 'dotted', label: 'maybe' });
  });

  it('reads labels written without spaces, and quoted labels over several lines, as Mermaid does', () => {
    expect(parseFlowchart('graph LR\nA-.option.->B\nC-.x.->D').edges.map(e => e.from + '>' + e.to + ':' + e.label + ':' + e.stroke)).toEqual(['A>B:option:dotted', 'C>D:x:dotted']);
    const c = parseFlowchart('graph TD\nA--text-->B\nC-.maybe.->D\nE==big==>F\nG--option-->H\nI --x J --> K\nL["`one\ntwo`"] --o M\nN---oO\nP--xQ');
    // An x or o right after a stroke is its head, as Mermaid's lexer reads
    // it, so G--option-->H is G --o ption --> H
    expect(c.edges.map(e => e.from + '>' + e.to + ':' + e.label + ':' + e.stroke + ':' + e.head)).toEqual([
      'A>B:text:solid:arrow', 'C>D:maybe:dotted:arrow', 'E>F:big:thick:arrow', 'G>ption::solid:circle', 'ption>H::solid:arrow',
      'I>J::solid:cross', 'J>K::solid:arrow', 'L>M::solid:circle', 'N>O::solid:circle', 'P>Q::solid:cross',
    ]);
    expect(c.nodes.get('L')!.label).toBe('one\ntwo');
    expect([...c.nodes.keys()]).not.toContain('text');
  });

  it('reads chains, & groups and semicolons', () => {
    const c = parseFlowchart('graph TD; A --> B --> C; D & E --> F & G');
    expect(c.edges.map(e => e.from + e.to)).toEqual(['AB', 'BC', 'DF', 'DG', 'EF', 'EG']);
  });

  it('puts a node in the innermost subgraph it is first named in, and reads styles', () => {
    const c = parseFlowchart([
      'flowchart TB', 'subgraph outer [Outer]', '  subgraph inner', '    x --> y', '  end', '  y --> z', 'end',
      'classDef hot fill:#f00,stroke:#333,stroke-width:3px', 'class z hot', 'style x fill:lightblue', 'linkStyle 0 stroke:#00f',
    ].join('\n'));
    expect(c.subgraphs.get('inner')!.nodes).toEqual(['x', 'y']);
    expect(c.subgraphs.get('outer')!).toMatchObject({ nodes: ['z'], children: ['inner'], title: 'Outer' });
    expect(c.nodes.get('z')!.classes).toEqual(['hot']);
    expect(c.classDefs.get('hot')).toEqual({ fill: '#ff0000', stroke: '#333333', strokeWidth: 3 });
    expect(c.nodes.get('x')!.style.fill).toBe('#add8e6');
    expect(c.edges[0].style.stroke).toBe('#0000ff');
  });

  it('gives the default class only to nodes with no class of their own, and reads a \\, in a value', () => {
    const c = parseFlowchart('graph TD\nA:::hot --> B\nclassDef default fill:#0000ff\nclassDef hot fill:#ff0000,stroke-dasharray:5\\,3');
    expect(c.classDefs.get('hot')).toEqual({ fill: '#ff0000', dash: [5, 3] });
    const { scene } = draw('graph TD\nA:::hot --> B\nclassDef default fill:#0000ff\nclassDef hot fill:#ff0000');
    const fills = scene.shapes.filter(s => s.kind === 'rect' && s.w < scene.width - 1).map(s => s.kind === 'rect' && s.paint.fill);
    expect(fills.sort()).toEqual(['#0000ff', '#ff0000']);
  });

  it('refuses a fan-out of more edges than it draws before making them', () => {
    const many = Array.from({ length: 30 }, (_, i) => 'a' + i).join(' & ');
    expect(() => parseFlowchart('graph TD\n' + many + ' --> ' + many.replace(/a/g, 'b'))).toThrow(/Too many edges/);
  });

  it('says which line is wrong', () => {
    expect(() => parseFlowchart('graph TD\n  A --> B\n  A -->')).toThrow(/line 3/);
    expect(() => parseFlowchart('graph TD\n  subgraph s\n  A')).toThrow(/no end/);
  });
});

describe('drawing', () => {
  it('draws each diagram of the gallery, the same every time', () => {
    for (const [name, source] of Object.entries(GALLERY)) {
      const r = renderMermaid(source);
      expect(r.ok, name).toBe(true);
      if (!r.ok) continue;
      // Not the cached result: a fresh one, drawn alike
      const again = renderMermaid(source + '\n');
      expect(again.ok && again.diagram.svg).toBe(r.diagram.svg);
    }
  });

  it('writes only the SVG subset every reader draws alike', () => {
    const allowed = new Set(['svg', 'g', 'rect', 'path', 'polygon', 'ellipse', 'line', 'text', 'tspan']);
    for (const source of Object.values(GALLERY)) {
      const { svg } = draw(source);
      for (const m of svg.matchAll(/<([a-zA-Z:]+)/g)) expect(allowed.has(m[1])).toBe(true);
      expect(svg).not.toMatch(/<style|var\(|marker|url\(|href|class=/);
    }
  });

  it('keeps nodes from overlapping', () => {
    for (const [name, source] of Object.entries(GALLERY)) {
      const { scene } = draw(source);
      // Nodes' shapes: those with a fill of the node color's
      const boxes = scene.shapes.filter(s => (s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'ellipse') && s.paint.fill === '#eef2f8').map(bounds).filter(b => b !== undefined);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1;
        // A double circle's inner ring sits inside its outer one
        const nested = (a.x0 <= b.x0 && a.x1 >= b.x1 && a.y0 <= b.y0 && a.y1 >= b.y1) || (b.x0 <= a.x0 && b.x1 >= a.x1 && b.y0 <= a.y0 && b.y1 >= a.y1);
        expect(overlap && !nested, name + ' ' + i + ' ' + j).toBe(false);
      }
    }
  });

  it('keeps everything drawn inside the picture', () => {
    for (const source of Object.values(GALLERY)) {
      const { scene } = draw(source);
      for (const s of scene.shapes) {
        const b = bounds(s);
        if (!b) continue;
        expect(b.x0).toBeGreaterThanOrEqual(-0.01);
        expect(b.y0).toBeGreaterThanOrEqual(-0.01);
        expect(b.x1).toBeLessThanOrEqual(scene.width + 0.01);
        expect(b.y1).toBeLessThanOrEqual(scene.height + 0.01);
      }
    }
  });

  it('widens a subgraph for its title without overlapping the one beside it, each way', () => {
    for (const [dir, edge] of ['TB', 'BT', 'LR', 'RL'].flatMap(d => [[d, ''], [d, '\n  x --> y']])) {
      const { scene } = draw('flowchart ' + dir + '\n  subgraph a [Review committee initial assessment]\n    x\n  end\n  subgraph b [Review committee final assessment]\n    y\n  end' + edge);
      const boxes = scene.shapes.filter(s => s.kind === 'rect' && s.paint.fill === '#f7f9fc' && !!s.paint.stroke).map(bounds).filter(b => b !== undefined);
      expect(boxes.length).toBe(2);
      const [p, q] = boxes;
      const apart = p.x1 <= q.x0 || q.x1 <= p.x0 || p.y1 <= q.y0 || q.y1 <= p.y0;
      expect(apart, dir + edge).toBe(true);
    }
  });

  it('ends an arrow into a subgraph from beside it on the box, bottom to top too', () => {
    for (const dir of ['TB', 'BT', 'LR', 'RL']) {
      const { scene } = draw('flowchart ' + dir + '\n  subgraph g\n    A --> B --> C\n  end\n  A --> X\n  X --> g');
      const box = scene.shapes.find(s => s.kind === 'rect' && s.paint.fill === '#f7f9fc' && !!s.paint.stroke)!;
      if (box.kind !== 'rect') throw new Error();
      // Each arrowhead's tip is on a node or on the box's edge
      const tips = scene.shapes.filter(s => s.kind === 'polygon' && s.points.length === 3).map(s => s.kind === 'polygon' ? s.points[0] : [0, 0]);
      const onBox = tips.some(([x, y]) => (Math.abs(x - box.x) < 1 || Math.abs(x - box.x - box.w) < 1 || Math.abs(y - box.y) < 1 || Math.abs(y - box.y - box.h) < 1)
        && x >= box.x - 1 && x <= box.x + box.w + 1 && y >= box.y - 1 && y <= box.y + box.h + 1);
      expect(onBox, dir).toBe(true);
    }
  });

  it('draws no picture of an empty diagram', () => {
    expect(renderMermaid('graph TD')).toEqual({ ok: false, error: 'Empty diagram' });
  });

  it('escapes labels', () => {
    const { svg } = draw('graph TD\n  A["<script>alert(1)</script> & #quot;x#quot;"] -->|"<b>"| B');
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<b>');
    expect(svg).toContain('&lt;script&gt;');
  });

  it('draws no other kind of diagram, and says which it is', () => {
    const r = renderMermaid('zenuml\n  A.method()');
    expect(r).toEqual({ ok: false, error: 'ZenUML diagrams are not supported yet' });
    expect(renderMermaid('nonsense here')).toMatchObject({ ok: false, error: expect.stringContaining('Unknown diagram type') });
    expect(renderMermaid('info')).toEqual({ ok: false, error: 'Info diagrams are not supported yet' });
  });

  it('skips front matter, directives and comments before the header', () => {
    expect(renderMermaid('---\ntitle: X\n---\n%%{init: {"theme": "dark"}}%%\n%% note\ngraph TD\n  A --> B').ok).toBe(true);
  });

  it('skips a directive over several lines whose close a comment follows', () => {
    expect(renderMermaid('%%{init: {\n  "theme": "dark"\n}}%% %% a comment\ngraph TD\n  A --> B').ok).toBe(true);
  });

  it('reads front matter after a figure\'s %%| options, which Quarto drops before Mermaid reads the code', () => {
    // Tasks that don't overlap, so compact mode puts them on one row
    const gantt = 'gantt\n  dateFormat YYYY-MM-DD\n  todayMarker off\n  A :a, 2014-01-01, 3d\n  B :b, 2014-01-10, 3d';
    const normal = renderMermaid(gantt);
    const compact = renderMermaid('---\ndisplayMode: compact\n---\n' + gantt);
    const captioned = renderMermaid('%%| label: fig-plan\n%%| fig-cap: "The plan"\n---\ndisplayMode: compact\n---\n' + gantt);
    if (!normal.ok || !compact.ok || !captioned.ok) throw new Error('not drawn');
    expect(compact.diagram.height).toBeLessThan(normal.diagram.height);
    expect(captioned.diagram.svg).toBe(compact.diagram.svg);
  });

  it('refuses a diagram source too long to draw, each time', () => {
    const long = 'graph TD\n' + 'A --> B\n'.repeat(7000);
    const error = 'Diagram is too long to draw (' + long.length + ' characters; at most 50000)';
    expect(renderMermaid(long)).toEqual({ ok: false, error });
    expect(renderMermaid(long, 'Arial')).toEqual({ ok: false, error });
  });

  it('refuses a diagram too large to lay out on each keystroke', () => {
    const big = 'graph TD\n' + Array.from({ length: MAX_NODES + 1 }, (_, i) => 'n' + i + ' --> n' + (i + 1)).join('\n');
    expect(renderMermaid(big)).toMatchObject({ ok: false, error: expect.stringContaining('Too many nodes') });
  });

  it('refuses layouts whose subgraph edges, long edges or deep subgraphs would take too long', () => {
    const members = (p: string) => Array.from({ length: 24 }, (_, i) => p + i).join('\n');
    const groups = 'graph TD\nsubgraph s\n' + members('a') + '\nend\nsubgraph t\n' + members('b') + '\nend\n' + Array.from({ length: 40 }, () => 's --> t').join('\n');
    expect(renderMermaid(groups)).toMatchObject({ ok: false, error: expect.stringContaining('Too many edges') });
    const long = 'graph TD\nA ' + '-'.repeat(2000) + '> B\n' + Array.from({ length: 100 }, () => 'A --> B').join('\n');
    expect(renderMermaid(long)).toMatchObject({ ok: false, error: 'Edges too long to draw' });
    const deep = 'graph TD\n' + Array.from({ length: 200 }, (_, i) => 'subgraph s' + i).join('\n') + '\nA ' + '-'.repeat(3000) + '> B\n' + 'end\n'.repeat(200);
    const r = renderMermaid(deep);
    expect(r.ok).toBe(false);
  });

  it('rasterizes a dash too small to see without hanging', () => {
    const scene: Scene = { width: 20, height: 20, background: '#ffffff', shapes: [{ kind: 'line', x1: 0, y1: 10, x2: 20, y2: 10, paint: { stroke: '#000000', dash: [1e-20, 1e-20] } }] };
    expect(sceneToPng(scene, 1).length).toBeGreaterThan(0);
  });

  it('never throws, on any text', () => {
    fc.assert(fc.property(fc.string({ maxLength: 200 }), fc.constantFrom('graph TD\n', 'flowchart LR\n', ''), (body, head) => {
      const r = renderMermaid(head + body);
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 300 });
    // Edge syntax shuffled, which the parser must reject or draw
    const piece = fc.constantFrom('A', 'B', '-->', '---', '-.', '.->', '==', '|x|', '[', ']', '(', ')', '{', '}', '&', ':::', ' ', '\n', ';', '"', 'subgraph s', 'end', '~~~');
    fc.assert(fc.property(fc.array(piece, { maxLength: 30 }), parts => {
      const r = renderMermaid('graph TD\n' + parts.join(''));
      expect(typeof r.ok).toBe('boolean');
    }), { numRuns: 500 });
  });
});

describe('the PNG beside the SVG', () => {
  it('is a PNG of the scene at twice its size', () => {
    const { scene } = draw(GALLERY.branch);
    const png = sceneToPng(scene, 2);
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(Math.ceil(scene.width * 2));
    expect(view.getUint32(20)).toBe(Math.ceil(scene.height * 2));
  });

  it('paints shapes where they are', () => {
    const scene: Scene = { width: 10, height: 10, background: '#ffffff', shapes: [{ kind: 'rect', x: 2, y: 2, w: 6, h: 6, paint: { fill: '#000000' } }] };
    const png = sceneToPng(scene, 1);
    // Its one IDAT's rows, each a filter byte and RGBA pixels
    const view = new DataView(png.buffer, png.byteOffset);
    const idat = png.subarray(41, 41 + view.getUint32(33));
    const raw = inflateSync(idat);
    const pixel = (x: number, y: number) => raw[y * 41 + 1 + x * 4];
    expect(pixel(5, 5)).toBe(0);
    expect(pixel(0, 0)).toBe(255);
  });
});

describe('the source in the SVG', () => {
  it('comes back as written, whatever it holds', () => {
    fc.assert(fc.property(fc.string(), fc.string().filter(s => !/[\r]/.test(s)), (info, code) => {
      const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿\ud800-\udfff]/g, '');
      const i = clean(info).replace(/\n/g, ' '), c = clean(code);
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><metadata>' + diagramMetadata(i, c) + '</metadata></svg>';
      expect(diagramSource(svg)).toEqual({ info: i, code: c });
    }));
    expect(diagramSource('<svg><metadata>other</metadata></svg>')).toBeUndefined();
  });

  it('writes a fence no line of the code closes', () => {
    expect(fenceMarkdown('mermaid', 'graph TD\n  A["``` x"]\n')).toBe('```mermaid\ngraph TD\n  A["``` x"]\n```');
    expect(fenceMarkdown('mermaid', '```\n')).toBe('````mermaid\n```\n````');
    expect(fenceMarkdown('mer`maid', 'x\n')).toBe('~~~mer`maid\nx\n~~~');
  });
});

describe('Word export and import', () => {
  const doc = (body: string) => '# Title\n\nBefore.\n\n' + body + '\n\nAfter.\n';

  it('writes a diagram as a PNG with the SVG beside it, and reads its fence back', async () => {
    const md = doc('```mermaid\n' + GALLERY.branch + '\n```');
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual([]);
    const zip = await JSZip.loadAsync(docx);
    const media = Object.keys(zip.files).filter(f => f.startsWith('word/media/')).sort();
    expect(media).toEqual(['word/media/image0.png', 'word/media/image1.svg']);
    const document = await zip.file('word/document.xml')!.async('string');
    expect(document).toMatch(/<a:blip r:embed="rId(\d+)"><a:extLst><a:ext uri="\{96DAC541-7B7A-43D3-8B79-37D633B846F1\}"><asvg:svgBlip [^>]*r:embed="rId(\d+)"\/>/);
    const types = await zip.file('[Content_Types].xml')!.async('string');
    expect(types).toContain('Extension="svg" ContentType="image/svg+xml"');
    expect(types).toContain('Extension="png" ContentType="image/png"');
    // Relationships stay numbered without gaps
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    const ids = [...rels.matchAll(/Id="rId(\d+)"/g)].map(m => Number(m[1])).sort((a, b) => a - b);
    expect(ids).toEqual(ids.map((_, i) => ids[0] + i));
    const back = await convertDocx(docx);
    expect(back.markdown).toBe(md);
    expect(back.images?.size ?? 0).toBe(0);
  });

  it('reads back each of several diagrams among code blocks, and Quarto\'s fence', async () => {
    const md = doc('```python\nx = 1\n```\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n```{mermaid}\nflowchart TD\n  P --> Q\n```\n\n```r\ny <- 2\n```');
    const back = await convertDocx((await convertMdToDocx(md)).docx);
    expect(back.markdown).toBe(md);
  });

  it('reads back a diagram before a table or a section\'s fence, or alone in a section', async () => {
    const fence = '```mermaid\ngraph LR\n  A --> B\n```';
    for (const md of [
      'Before.\n\n' + fence + '\n\n| a |\n| --- |\n| x |\n',
      'Before.\n\n<!-- landscape -->\n\n' + fence + '\n\n<!-- /landscape -->\n\nAfter.\n',
      'Before.\n\n' + fence + '\n\n<!-- landscape -->\n\nWide.\n\n<!-- /landscape -->\n\nAfter.\n',
    ]) {
      const back = await convertDocx((await convertMdToDocx(md)).docx);
      expect(back.markdown, md).toBe(md);
    }
  });

  it('leaves a picture whose paragraph mark is a tracked change a picture', async () => {
    const { docx } = await convertMdToDocx(doc('```mermaid\ngraph LR\n  A --> B\n```'));
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const marked = xml.replace(/(<w:p[ >][^>]*>|<w:p>)(<w:r><w:drawing>)/, '$1<w:pPr><w:rPr><w:ins w:id="990" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr>$2');
    expect(marked).not.toBe(xml);
    zip.file('word/document.xml', marked);
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).not.toContain('```mermaid');
  });

  it('reads back a diagram with a Sources node, which is no bibliography\'s heading', async () => {
    const md = doc('```mermaid\ngraph TD\nSources\nSources --> B\n```');
    expect((await convertDocx((await convertMdToDocx(md)).docx)).markdown).toBe(md);
  });

  it('keeps the PNG of a diagram whose copy Word put in a table', async () => {
    const { docx } = await convertMdToDocx(doc('```mermaid\ngraph LR\n  A --> B\n```\n\n| a |\n| --- |\n| x |'));
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    const run = /<w:r><w:drawing>[\s\S]*?<\/w:drawing><\/w:r>/.exec(xml)![0];
    zip.file('word/document.xml', xml.replace('<w:t>x</w:t></w:r>', '<w:t>x</w:t></w:r>' + run));
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).toContain('```mermaid');
    const src = /!\[Flowchart\]\(([^)]*\.png)\)/.exec(back.markdown)![1];
    expect([...(back.images ?? new Map()).keys()].map(k => k.slice(k.lastIndexOf('/') + 1))).toContain(src.slice(src.lastIndexOf('/') + 1));
  });

  it('writes a diagram it can\'t draw as code, with a warning', async () => {
    const md = doc('```mermaid\nzenuml\n  Alice->Bob: Hi\n```');
    const { docx, warnings } = await convertMdToDocx(md);
    expect(warnings).toEqual(['A Mermaid diagram is written as code: ZenUML diagrams are not supported yet']);
    const zip = await JSZip.loadAsync(docx);
    expect(Object.keys(zip.files).some(f => f.startsWith('word/media/'))).toBe(false);
    expect((await convertDocx(docx)).markdown).toBe(md);
  });

  it('leaves a picture Word moved into a paragraph\'s text a picture', async () => {
    const { docx } = await convertMdToDocx(doc('```mermaid\ngraph LR\n  A --> B\n```'));
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    // The drawing's run moved into the paragraph before it
    const run = /<w:r><w:drawing>[\s\S]*?<\/w:drawing><\/w:r>/.exec(xml)![0];
    const moved = xml.replace(run, '').replace('<w:t>Before.</w:t></w:r>', '<w:t>Before.</w:t></w:r>' + run);
    zip.file('word/document.xml', moved);
    const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
    expect(back.markdown).not.toContain('```mermaid');
    expect(back.markdown).toMatch(/Before\.!\[Flowchart\]\([^)]*\.png\)/);
  });

  it('leaves a picture Word moved into a table cell, a list item or a quote a picture', async () => {
    for (const body of ['| a |\n|---|\n| x |', '- item', '> quote']) {
      const { docx } = await convertMdToDocx(doc('```mermaid\ngraph LR\n  A --> B\n```\n\n' + body));
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      const run = /<w:r><w:drawing>[\s\S]*?<\/w:drawing><\/w:r>/.exec(xml)![0];
      // The picture's run moved to after the last text's run
      const text = body.includes('|') ? '<w:t>x</w:t></w:r>' : body.includes('item') ? '<w:t>item</w:t></w:r>' : '<w:t>quote</w:t></w:r>';
      const moved = xml.replace(run, '').replace(text, text + run);
      expect(moved, body).toContain(run);
      zip.file('word/document.xml', moved);
      const back = await convertDocx(await zip.generateAsync({ type: 'uint8array' }));
      expect(back.markdown, body).not.toContain('```mermaid');
      expect(back.markdown, body).toMatch(/!\[Flowchart\]\([^)]*\.png\)/);
    }
  });
});

describe('size', () => {
  // 96 px to the inch, as Word's EMUs, 914400 to the inch, have it
  const extent = async (md: string) => {
    const { docx, warnings } = await convertMdToDocx(md);
    const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
    const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"\/>/.exec(xml)!.map(Number);
    return { width: cx / 914400, height: cy / 914400, warnings, docx };
  };
  const fence = (options: string, body = 'graph LR\n  A --> B\n') => '```{mermaid}\n' + options + body + '```\n';

  it('reads fig-width and fig-height as inches, and says which aren\'t', () => {
    expect(diagramSize('%%| fig-width: 4\n%%| fig-height: 2.5\ngraph LR\n')).toEqual({ width: 4, height: 2.5, invalid: [] });
    expect(diagramSize('%%| fig-width: "3"\ngraph LR\n')).toEqual({ width: 3, invalid: [] });
    expect(diagramSize('%%| fig-width: +3\n%%| fig-height: 2e0\ngraph LR\n')).toEqual({ width: 3, height: 2, invalid: [] });
    expect(diagramSize('%%| fig-width: 1e999\ngraph LR\n')).toEqual({ invalid: ['fig-width'] });
    expect(diagramSize('%%| fig-width: 4in\n%%| fig-height: 0\ngraph LR\n')).toEqual({ invalid: ['fig-width', 'fig-height'] });
    expect(diagramSize('graph LR\n%%| fig-width: 4\n')).toEqual({ invalid: [] });
    // With both, the largest that fits in both, the diagram's shape kept
    expect(sizedScale(192, 96, { width: 4 })).toBe(2);
    expect(sizedScale(192, 96, { height: 4 })).toBe(4);
    expect(sizedScale(192, 96, { width: 4, height: 4 })).toBe(2);
    expect(sizedScale(192, 96, {})).toBeUndefined();
  });

  it('gives a diagram the size its fig-width or fig-height gives it in Word, its shape kept, and reads the fence back', async () => {
    const plain = await extent(fence(''));
    const aspect = plain.height / plain.width;
    const wide = await extent(fence('%%| fig-width: 5\n'));
    expect(wide.warnings).toEqual([]);
    expect(wide.width).toBeCloseTo(5, 4);
    expect(wide.height).toBeCloseTo(5 * aspect, 4);
    const tall = await extent(fence('%%| fig-height: 1\n'));
    expect(tall.height).toBeCloseTo(1, 4);
    expect(tall.width).toBeCloseTo(1 / aspect, 4);
    const both = await extent(fence('%%| fig-width: 5\n%%| fig-height: 1\n'));
    expect([both.width, both.height]).toEqual([tall.width, tall.height]);
    const md = 'Before.\n\n' + fence('%%| label: fig-a\n%%| fig-cap: "A"\n%%| fig-width: 5\n') + '\nAfter.\n';
    expect((await convertDocx((await convertMdToDocx(md)).docx)).markdown).toBe(md);
  });

  it('fits a size larger than the page\'s text in it, with a warning, and ignores one that is no size', async () => {
    const big = await extent(fence('%%| fig-width: 20\n'));
    expect(big.width).toBeCloseTo(6.5, 4);
    expect(big.warnings).toEqual(['A Mermaid diagram is shrunk to fit the page, as its fig-width or fig-height is larger than the page\'s text.']);
    expect((await extent(fence('%%| fig-width: 6.505\n'))).warnings).toEqual(big.warnings);
    expect((await extent(fence('%%| fig-width: 6.5\n'))).warnings).toEqual([]);
    const bad = await extent(fence('%%| fig-width: wide\n'));
    expect(bad.width).toBeCloseTo((await extent(fence(''))).width, 6);
    expect(bad.warnings).toEqual(['A Mermaid diagram\'s fig-width is a size in inches, a number above 0, as %%| fig-width: 4, so it\'s ignored.']);
  });

  it('warns where fitting a diagram to the page makes its text too small to read', async () => {
    const chain = 'flowchart LR\n' + Array.from({ length: 14 }, (_, i) => '  N' + i + '["Step number ' + i + '"] --> N' + (i + 1) + '\n').join('');
    const { width, warnings } = await extent(fence('', chain));
    expect(width).toBeCloseTo(6.5, 4);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^A Mermaid diagram is shrunk to fit the page, and its text is \d\.\d pt, too small to read: /);
    // Sized larger than the page, with the same remedies
    const sized = await extent(fence('%%| fig-width: 30\n', chain));
    expect(sized.warnings[0]).toMatch(/^A Mermaid diagram is shrunk to fit the page, as its fig-width or fig-height is larger than the page's text, and its text is \d\.\d pt, too small to read: .* landscape section\.$/);
    // Not where it's shrunk only a little
    expect((await extent(fence('', 'flowchart LR\n' + Array.from({ length: 5 }, (_, i) => '  N' + i + ' --> N' + (i + 1) + '\n').join('')))).warnings).toEqual([]);
  });

  it('counts each styled run at its own size in the text-size warning', async () => {
    const chain = (label: (i: number) => string, extra = '') => 'flowchart LR\n' + Array.from({ length: 14 }, (_, i) => '  N' + i + '["' + label(i) + '"] --> N' + (i + 1) + '\n').join('') + extra;
    // Every node's words in <big> are drawn as a node whose classDef sets
    // that size: the same size reported
    const runs = await extent(fence('', chain(i => '<big>Step number ' + i + '</big>')));
    const whole = await extent(fence('', chain(i => 'Step number ' + i, Array.from({ length: 15 }, (_, i) => '  style N' + i + ' font-size:' + 14 * 1.2 + 'px\n').join(''))));
    expect(runs.warnings).toHaveLength(1);
    expect(runs.warnings).toEqual(whole.warnings);
    // A few small words don't make the text read as small
    const plain = await extent(fence('', chain(i => 'Step number ' + i)));
    const someSmall = await extent(fence('', chain(i => 'Step number <small>' + i + '</small>')));
    const size = (w: string[]) => Number(/its text is (\d+\.\d) pt/.exec(w[0])![1]);
    expect(size(someSmall.warnings)).toBeGreaterThanOrEqual(size(plain.warnings));
    // Bold words don't change which size most of the text is in: the
    // spaces around them count as the plain text's do
    const mixed = (b: (w: string) => string) => fence('', chain(i => 'a ' + b('b') + ' c ' + b('d') + ' e' + i + ' <span style=\'font-size:28px\'>12345678</span>'));
    const plainMix = size((await extent(mixed(w => w))).warnings), boldMix = size((await extent(mixed(w => '<b>' + w + '</b>'))).warnings);
    expect(boldMix / plainMix).toBeGreaterThan(0.8);
    expect(boldMix / plainMix).toBeLessThan(1.25);
  });

  it('keeps a styled diagram\'s source through Word and back', async () => {
    const md = '```{mermaid}\nflowchart TB\n  A["`**Bold words** and *italic words* plain`"] --> B["<b>HTML bold</b> and <i>HTML italic</i>"]\n'
      + '  B --> C[Class styled]\n  classDef big font-size:22px,font-weight:bold\n  class C big\n```\n';
    const back = await convertDocx((await convertMdToDocx(md)).docx);
    expect(back.markdown).toBe(md);
  });

  it('lays a diagram out in PDF at its fig-height, so it fits the room left on a page', async () => {
    // Twelve paragraphs fill about half a page; a tall diagram shrunk only
    // to fit most of a page goes to the next one, one 3 inches tall doesn't
    const text = Array.from({ length: 12 }, (_, i) => 'Line ' + i + '.').join('\n\n') + '\n\n';
    const chain = 'flowchart TB\n' + Array.from({ length: 16 }, (_, i) => '  N' + i + ' --> N' + (i + 1) + '\n').join('');
    const pages = async (options: string) => {
      const { docx } = await convertMdToDocx(text + fence(options, chain) + '\nAfter.\n');
      return (await PDFDocument.load((await convertDocxToPdf(docx)).pdf)).getPageCount();
    };
    expect(await pages('')).toBe(2);
    expect(await pages('%%| fig-height: 3\n')).toBe(1);
  });

  it('shows a diagram in the preview at the size it has in Word', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagrams = s => { const r = renderMermaid(s); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    const svg = draw('graph LR\n  A --> B\n').svg;
    const [, w, h] = /^<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/.exec(svg)!.map(Number);
    const html = md.render(fence('%%| fig-width: 3\n'));
    const [, sw, sh] = /<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/.exec(html)!.map(Number);
    expect(sw).toBe(288);
    expect(sh).toBeCloseTo(288 * h / w, 1);
    expect(md.render(fence(''))).toContain(svg);
  });
});

describe('PDF export', () => {
  it('draws a label\'s bold and italic words in the bold and italic faces', async () => {
    const md = '```{mermaid}\nflowchart LR\n  A["`**Bold** and *italic* plain`"]\n```\n';
    const doc = await PDFDocument.load((await convertDocxToPdf((await convertMdToDocx(md)).docx)).pdf);
    const fonts: string[] = [];
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font')) fonts.push(String(obj.get(PDFName.of('BaseFont'))));
    }
    expect(fonts.some(f => f.startsWith('/Carlito-Bold-'))).toBe(true);
    expect(fonts.some(f => f.startsWith('/Carlito-Italic-'))).toBe(true);
    // Its runs' tspans, sizes and all, drawn whole
    const pdf = await PDFDocument.create();
    const source = 'flowchart LR\n  A["`**a** *b* <small>c</small> <span style=\'font-size:20px\'>d</span>\ne`"] -- "<b>x</b>" --> B\n  subgraph S ["<i>t</i>"]\n    B\n  end';
    const compiled = await compileSvg(pdf, new TextEncoder().encode(draw(source).svg), new FontSet(pdf, () => []));
    expect([...compiled!.unsupported]).toEqual([]);
  });

  it('draws every part of each diagram\'s SVG', async () => {
    for (const source of Object.values(GALLERY)) {
      const pdf = await PDFDocument.create();
      const compiled = await compileSvg(pdf, new TextEncoder().encode(draw(source).svg), new FontSet(pdf, () => []));
      expect([...compiled!.unsupported]).toEqual([]);
    }
  });
});

describe('the PNG for older Word versions, slow to draw', () => {
  const fence = (label: string) => '```mermaid\ngraph LR\n  A[' + label + '] --> B\n```\n\n';
  const LONG = 'a label longer than what is left of the text a PDF draws of its SVG images';
  const NOT_WHOLE = 'has what the PDF doesn\'t draw (more than the PDF draws of an SVG)';
  let dir: string;
  let drawn: Mock<typeof sceneToPng>;
  /** A paper whose second diagram is past the text a PDF draws of all its
   *  SVG images, as five before it take nearly all, at one letter each */
  let past: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'diagram-png-'));
    past = fence('first');
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(dir, i + '.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><text y="5">' + ' '.repeat(49_990 - i) + 'a</text></svg>');
      past += '![a](' + i + '.svg)\n\n';
    }
    past += fence(LONG);
    drawn = spyOn(renderer, 'sceneToPng');
  });
  afterEach(() => {
    drawn.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
  /** The PDF's images, each as its bytes */
  const images = async (pdf: Uint8Array) => (await PDFDocument.load(pdf)).context.enumerateIndirectObjects()
    .map(([, object]) => object).filter(object => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))
    .map(object => Buffer.from((object as PDFRawStream).contents).toString('base64'));

  it('is drawn for Word, not for a PDF or a web page', async () => {
    const markdown = Object.values(GALLERY).slice(0, 3).map(source => '```mermaid\n' + source + '\n```\n\n').join('');
    const options = { documentPath: join(dir, 'paper.md') };
    await convertMdToDocx(markdown, options);
    expect(drawn).toHaveBeenCalledTimes(3);
    drawn.mockClear();
    const pdf = await convertMdToDocx(markdown, { ...options, format: 'pdf' });
    expect((await convertDocxToPdf(pdf.docx, pdf.latePictures)).warnings).toEqual([]);
    await convertMdToDocx(markdown, { ...options, format: 'html' });
    expect(convertMdToHtml(markdown, options).html.match(/<svg /g)).toHaveLength(3);
    expect(drawn).not.toHaveBeenCalled();
  });

  it('is what the PDF shows of a diagram whose SVG it can\'t draw whole, drawn for that one alone', async () => {
    const word = await convertDocxToPdf((await convertMdToDocx(past, { sourceDir: dir })).docx);
    expect(drawn).toHaveBeenCalledTimes(2);
    drawn.mockClear();
    const { docx, latePictures } = await convertMdToDocx(past, { sourceDir: dir, format: 'pdf' });
    expect(drawn).not.toHaveBeenCalled();
    const { pdf, warnings } = await convertDocxToPdf(docx, latePictures);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([]);
    const shown = await images(pdf);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(await images(word.pdf));
  });

  it('reaches the PDF the command line writes', async () => {
    const input = join(dir, 'paper.md'), output = join(dir, 'paper.pdf');
    writeFileSync(input, past);
    const argv = process.argv, { log, error } = console, lines: string[] = [];
    process.argv = ['node', 'cli', input, '--to', 'pdf'];
    console.log = () => {};
    console.error = (line: string) => { lines.push(line); };
    try { await main(); } finally { process.argv = argv; console.log = log; console.error = error; }
    expect(existsSync(output)).toBe(true);
    expect(lines).toEqual([]);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect((await images(readFileSync(output))).length).toBeGreaterThan(0);
  });

  it('has its part and relationship in a PDF\'s .docx, empty, so the rest are named as in Word\'s', async () => {
    const parts = async (format: 'docx' | 'pdf') => {
      const { docx, latePictures } = await convertMdToDocx(past, { sourceDir: dir, format });
      const { files } = await JSZip.loadAsync(docx);
      const media = Object.keys(files).filter(name => name.startsWith('word/media/'));
      const empty = [];
      for (const name of media) if ((await files[name].async('uint8array')).length === 0) empty.push(name);
      const text = (name: string) => files[name].async('string');
      return { names: Object.keys(files), empty, late: [...latePictures?.keys() ?? []], rels: await text('word/_rels/document.xml.rels'), types: await text('[Content_Types].xml') };
    };
    const word = await parts('docx'), pdf = await parts('pdf');
    expect(pdf).toEqual({ ...word, empty: ['word/media/image0.png', 'word/media/image7.png'], late: ['word/media/image0.png', 'word/media/image7.png'] });
    expect([word.empty, word.late]).toEqual([[], []]);
  });

  it('has a warning where it can\'t be drawn in Word alone, as the PDF gives its own', async () => {
    drawn.mockImplementation(() => { throw new Error('no memory'); });
    const without = 'A Mermaid diagram has no PNG for older Word versions: no memory';
    const word = await convertMdToDocx(past, { sourceDir: dir });
    expect(word.warnings).toEqual([without]);
    expect((await convertMdToDocx(past, { sourceDir: dir, format: 'html' })).warnings).toEqual([]);
    const { docx, latePictures, warnings } = await convertMdToDocx(past, { sourceDir: dir, format: 'pdf' });
    expect(warnings).toEqual([]);
    const pdf = await convertDocxToPdf(docx, latePictures);
    expect(pdf.warnings).toEqual([expect.stringContaining(NOT_WHOLE)]);
    expect(await images(pdf.pdf)).toEqual([]);
  });

  it('gives the PDF a warning, not an error, where a caller leaves the late pictures out', async () => {
    const { docx } = await convertMdToDocx(past, { sourceDir: dir, format: 'pdf' });
    expect((await convertDocxToPdf(docx)).warnings).toEqual([expect.stringContaining(NOT_WHOLE)]);
  });
});

describe('preview', () => {
  const render = (text: string, withDiagrams = true) => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    if (withDiagrams) md.manuscriptDiagrams = s => { const r = renderMermaid(s); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    return md.render(text);
  };

  it('shows a diagram as the SVG export writes, on the fence\'s line', () => {
    const html = render('Text\n\n```mermaid\ngraph LR\n  A --> B\n```\n');
    expect(html).toContain('<div class="manuscript-mermaid code-line" data-line="2"><div role="img" aria-label="Flowchart"><svg ');
    expect(html).toContain(draw('graph LR\n  A --> B\n').svg);
  });

  it('shows one it can\'t draw as code, with why', () => {
    const html = render('```mermaid\nzenuml\n```\n');
    expect(html).toContain('<code class="language-mermaid">zenuml\n</code>');
    expect(html).toContain('<div class="manuscript-mermaid-error">Mermaid: ZenUML diagrams are not supported yet');
  });

  it('draws no diagram where export draws none: in a list, a quote, a note or a style block', () => {
    for (const text of [
      '- item\n\n  ```mermaid\n  graph LR\n    A --> B\n  ```\n',
      '> ```mermaid\n> graph LR\n>   A --> B\n> ```\n',
      'Text[^1]\n\n[^1]: Note\n\n    ```mermaid\n    graph LR\n      A --> B\n    ```\n',
      '<!-- style: Box -->\n\n```mermaid\ngraph LR\n  A --> B\n```\n\n<!-- /style -->\n',
    ]) {
      const html = render(text);
      expect(html, text).not.toContain('<svg');
      expect(html, text).toContain('<code class="language-mermaid">');
    }
  });

  it('leaves the fence to the host where no renderer is given, as the language server\'s parser', () => {
    expect(render('```mermaid\ngraph LR\n  A --> B\n```\n', false)).toContain('<code class="language-mermaid">');
  });

  it('hands the host\'s renderer the code without a figure\'s %%| options where front matter follows them, as Quarto does', () => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    const seen: string[] = [];
    md.renderer.rules.fence = (tokens, idx) => { seen.push(tokens[idx].content); return '<host/>'; };
    md.use(manuscriptMarkdownPlugin);
    const code = '%%| label: fig-plan\n%%| fig-cap: "The plan"\n---\ndisplayMode: compact\n---\ngantt\n  A :a, 2014-01-01, 3d\n';
    expect(md.render('```mermaid\n' + code + '```\n')).toContain('<host/>');
    expect(seen).toEqual(['---\ndisplayMode: compact\n---\ngantt\n  A :a, 2014-01-01, 3d\n']);
    // Blank lines alone before front matter are left as written
    seen.length = 0;
    md.render('```mermaid\n\n---\ntitle: T\n---\ngraph LR\n  A --> B\n```\n');
    expect(seen).toEqual(['\n---\ntitle: T\n---\ngraph LR\n  A --> B\n']);
    // Without front matter after them, the host has the code as written
    seen.length = 0;
    md.render('```mermaid\n%%| label: fig-flow\ngraph LR\n  A --> B\n```\n');
    expect(seen).toEqual(['%%| label: fig-flow\ngraph LR\n  A --> B\n']);
  });
});

describe('captions', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const dir = mkdtempSync(join(tmpdir(), 'mermaid-captions-'));
  writeFileSync(join(dir, 'image1.png'), PNG);
  const flow = (options: string) => '```mermaid\n' + options + 'graph LR\n  A --> B\n```';
  const exported = async (md: string) => {
    const { docx, warnings } = await convertMdToDocx(md, { sourceDir: dir });
    const zip = await JSZip.loadAsync(docx);
    const xml = await zip.file('word/document.xml')!.async('string');
    return { docx, zip, warnings, body: xml.slice(xml.indexOf('<w:body>'), xml.indexOf('<w:sectPr')) };
  };
  const roundTrip = async (md: string) => (await convertDocx((await exported(md)).docx, 'pandoc', { imageFolder: '' })).markdown;
  const preview = (text: string) => {
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagrams = s => { const r = renderMermaid(s); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    return md.render(text).replace(/<svg[\s\S]*?<\/svg>/g, '<svg/>');
  };

  it('reads the options at the top of the code alone, as YAML on their lines', () => {
    expect(diagramFigure('%%| label: fig-a\n%%| fig-cap: "A \\"b\\""\n%%| fig-alt: \'It\'\'s\'\ngraph LR\n')).toEqual({ label: 'fig-a', labelLine: 0, caption: 'A "b"', alt: "It's" });
    expect(diagramFigure('graph LR\n%%| label: fig-a\n')).toEqual({});
    expect(diagramFigure('%%| label: flow # a comment\n')).toEqual({});
    expect(diagramFigure('%%| fig-cap: A\n%%| label: fig-b # a comment\n')).toEqual({ label: 'fig-b', labelLine: 1, caption: 'A' });
  });

  it('writes Word\'s label and caption into the options, keeping lines that are the same', () => {
    const code = '%%| label: fig-a\n%%| fig-cap: "A *b*"\ngraph LR\n';
    expect(withFigureOptions(code, { label: 'fig-a', caption: 'A *b*' })).toBe(code);
    expect(withFigureOptions(code, { label: 'fig-a', caption: "It's" })).toBe("%%| label: fig-a\n%%| fig-cap: 'It''s'\ngraph LR\n");
    expect(withFigureOptions('graph LR\n', { label: 'fig-x', caption: 'X' })).toBe("%%| label: fig-x\n%%| fig-cap: 'X'\ngraph LR\n");
    expect(withFigureOptions('%%| fig-alt: Y\n%%| label: fig-x\ngraph LR\n', { label: 'fig-x', caption: 'X' })).toBe("%%| fig-alt: Y\n%%| label: fig-x\n%%| fig-cap: 'X'\ngraph LR\n");
    expect(withFigureOptions(code, undefined)).toBe('graph LR\n');
    // Not a figure's label, which export gave no caption
    expect(withFigureOptions('%%| label: flow\n%%| fig-cap: A\ngraph LR\n', undefined)).toBe('%%| label: flow\n%%| fig-cap: A\ngraph LR\n');
  });

  it('exports a labeled diagram as a figure, numbered with the images, which a reference before it points at', async () => {
    const { body, warnings } = await exported('See @fig-flow.\n\n![Map](image1.png){#fig-map}\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: "Patient *flow*"\n%%| fig-alt: Arms\n') + '\n');
    expect(warnings).toEqual([]);
    expect(body).toContain(' REF fig_flow \\h ');
    expect(body).toMatch(/<w:t>Figure 2<\/w:t>/);
    expect(body).toMatch(/<w:pPr><w:keepNext\/><\/w:pPr><w:r><w:drawing>.*?descr="Arms".*?<\/w:p><w:p [^>]*><w:pPr><w:pStyle w:val="Caption"\/><\/w:pPr><w:bookmarkStart w:id="\d+" w:name="fig_flow"\/>/s);
    expect(body).toContain('<w:t>flow</w:t>');
  });

  it('reads a caption\'s reference link with the document\'s definitions', async () => {
    const { body, warnings } = await exported(flow('%%| label: fig-a\n%%| fig-cap: See [the site][s]\n') + '\n\n[s]: https://example.com\n');
    expect(warnings).toEqual([]);
    expect(body).toMatch(/<w:hyperlink [^>]*><w:r>(?:<w:rPr>.*?<\/w:rPr>)?<w:t>the site<\/w:t>/);
  });

  it('gives no caption, with a warning, without a figure\'s label or where the caption isn\'t alt text', async () => {
    for (const options of ['%%| fig-cap: A\n', '%%| label: fig-a\n%%| fig-cap: "A ] b"\n', '%%| label: fig-a\n%%| fig-cap: "A\\rB"\n']) {
      const { body, warnings } = await exported(flow(options) + '\n');
      expect(body).not.toContain('Caption');
      expect(warnings.some(w => /fig-cap/.test(w))).toBe(true);
    }
  });

  it('shows the figure in the preview as export numbers it, its caption above it where the frontmatter says', () => {
    const md = 'See @fig-flow.\n\n![Map](map.png){#fig-map}\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: "Patient *flow*"\n%%| fig-alt: Arms\n') + '\n';
    const html = preview(md);
    expect(html).toContain('<a href="#fig-flow" class="manuscript-markdown-cross-reference">Figure 2</a>');
    expect(html).toContain('<figure id="fig-flow" class="manuscript-markdown-figure"><div class="manuscript-mermaid"><div role="img" aria-label="Arms"><svg/></div></div>\n<figcaption>Figure 2: Patient <em>flow</em></figcaption></figure>');
    expect(preview('---\nfig-cap-location: top\n---\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: A\n') + '\n')).toMatch(/<figure [^>]*><figcaption>Figure 1: A<\/figcaption><div class="manuscript-mermaid"/);
    // Nor in a quote, as export draws none there
    expect(preview('> ' + flow('%%| label: fig-q\n%%| fig-cap: Q\n').replace(/\n/g, '\n> ') + '\n')).not.toContain('<figure');
  });

  it('gives the language server the label, where its line has it', () => {
    const text = 'See @fig-flow.\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: \'A @fig-flow cap\'\n') + '\n';
    const labels = scanCrossRefLabels(text);
    expect(labels.map(l => text.slice(l.start, l.end))).toEqual(['fig-flow']);
    expect(labels[0].start).toBe(text.indexOf('fig-flow\n'));
    expect(findCrossRefProblems(text)).toEqual([]);
    // A fence indented, as its code
    const indented = 'See @fig-flow.\n\n  ```mermaid\n  %%| label: fig-flow\n  graph LR\n    A --> B\n  ```\n';
    expect(scanCrossRefLabels(indented).map(l => indented.slice(l.start, l.end))).toEqual(['fig-flow']);
    expect(findCrossRefProblems(indented)).toEqual([]);
  });

  it('reads back as written, first, after a table, in a section and above the picture, with an image\'s figure', async () => {
    for (const md of [
      flow('%%| label: fig-first\n%%| fig-cap: "1. Scope [a] *b*"\n') + '\n\nSee @fig-first.\n',
      'Before.\n\n![Map](image1.png){#fig-map width=1 height=1}\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: Flow\n%%| fig-alt: Arms\n') + '\n\nSee @fig-flow and @fig-map.\n',
      '| a |\n| --- |\n| x |\n\n' + flow('%%| label: fig-t\n%%| fig-cap: \'It\'\'s\'\n') + '\n',
      'Before.\n\n<!-- landscape -->\n\n' + flow('%%| label: fig-l\n%%| fig-cap: Wide\n') + '\n\n<!-- /landscape -->\n\nAfter.\n',
      '---\nfig-cap-location: top\n---\n\nBefore.\n\n' + flow('%%| label: fig-top\n%%| fig-cap: Top\n') + '\n\nAfter.\n',
      flow('%%| fig-cap: No label\n') + '\n',
      // No caption to lose, where export gave none
      flow('%%| label: fig-x\n%%| fig-cap: "A ] b"\n') + '\n',
      flow('%%| label: fig-bare\n') + '\n\nSee @fig-bare.\n',
    ]) expect(await roundTrip(md), md).toBe(md);
  });

  it('writes a caption edited, deleted or added in Word into the options', async () => {
    const md = 'Intro.\n\n' + flow('%%| label: fig-flow\n%%| fig-cap: "Patient *flow*"\n%%| fig-alt: Arms\n') + '\n\nSee @fig-flow.\n';
    const edited = async (edit: (document: string) => string, svg = (s: string) => s) => {
      const { zip } = await exported(md);
      zip.file('word/document.xml', edit(await zip.file('word/document.xml')!.async('string')));
      for (const name of Object.keys(zip.files)) if (name.endsWith('.svg')) zip.file(name, svg(await zip.file(name)!.async('string')));
      return (await convertDocx(await zip.generateAsync({ type: 'uint8array' }))).markdown;
    };
    expect(await edited(d => d.replace('>Patient <', '>Changed <'))).toBe(md.replace('"Patient *flow*"', "'Changed *flow*'"));
    // A $ in it as it is, not a replacement's pattern
    expect(await edited(d => d.replace('>Patient <', () => '>Costs $&amp; $' + '$ <'))).toBe(md.replace('"Patient *flow*"', () => "'Costs $& \\$\\$ *flow*'"));
    expect(await edited(d => d.replace(/<w:p [^>]*><w:pPr><w:pStyle w:val="Caption"\/>.*?<\/w:p>/s, ''))).toBe('Intro.\n\n' + flow('%%| fig-alt: Arms\n') + '\n\nSee Figure 1.\n');
    expect(await edited(d => d, s => s.replace(/%%\| (?:label|fig-cap)[^\n]*\n/g, ''))).toBe(md.replace('"Patient *flow*"', "'Patient *flow*'").replace('%%| label: fig-flow\n%%| fig-cap: \'Patient *flow*\'\n%%| fig-alt: Arms\n', '%%| label: fig-flow\n%%| fig-cap: \'Patient *flow*\'\n%%| fig-alt: Arms\n'));
  });
});

describe('the SVG a document\'s diagrams draw', () => {
  // Each fence is bounded, but a document can repeat one: 300 copies of a
  // flowchart took 90 seconds to export, and 285 MB of the preview's HTML
  const chart = 'flowchart TD\n' + Array.from({ length: 120 }, (_, i) => '  n' + i + '["' + 'label text '.repeat(20) + i + '"] --> n' + (i + 1)).join('\n') + '\n';
  const copies = (n: number) => ('```mermaid\n' + chart + '```\n\n').repeat(n);

  it('draws in the preview no more than 32 million characters, and shows the rest as code', () => {
    const size = draw(chart).svg.length;
    const fit = Math.floor(MAX_DOCUMENT_DIAGRAM_SVG / size);
    const md = new MarkdownIt({ html: true }) as ManuscriptMarkdownIt;
    md.manuscriptDiagrams = s => { const r = renderMermaid(s); return r.ok ? { ok: true, svg: r.diagram.svg, kind: r.diagram.kind } : r; };
    md.use(manuscriptMarkdownPlugin);
    const html = md.render(copies(fit + 20));
    expect(html.match(/<div class="manuscript-mermaid /g)?.length).toBe(fit);
    expect(html.match(/would draw more than 32 million characters of SVG/g)?.length).toBe(20);
    // Each render its own, with the same env, or the same parse's tokens
    // again, as a host renders them from its cache
    const env = {};
    md.render(copies(fit), env);
    expect(md.render(copies(1), env).match(/<div class="manuscript-mermaid /g)?.length).toBe(1);
    const tokens = md.parse(copies(fit), {});
    expect(md.renderer.render(tokens, md.options, {}).match(/<div class="manuscript-mermaid /g)?.length).toBe(fit);
    expect(md.renderer.render(tokens, md.options, {}).match(/<div class="manuscript-mermaid /g)?.length).toBe(fit);
  }, 60000);

  it('writes in export no more than its share, and the rest as code with a warning', () => {
    // As drawn, without the source export's SVG carries, as the preview charges it
    const size = draw(chart).svg.length;
    const warnings: string[] = [];
    const tokens = parseMd(copies(5));
    promoteMermaidDiagrams(tokens, warnings, undefined, 3 * size + 10);
    expect(tokens.filter(t => t.runs?.[0]?.diagram).length).toBe(3);
    expect(tokens.filter(t => t.type === 'code_block').length).toBe(2);
    expect(warnings.filter(w => w.includes('would draw more than 32 million characters of SVG'))).toHaveLength(2);
  });
});
