/** The controller, drawn with every button named. Same layout as PAD in input.ts. */
type Label = [name: string, what: string, y: number, path: string];
const LEFT: Label[] = [
  ['LT', 'Fine control', 34, 'H352 V62'], ['LB', 'Hold position', 92, 'H330'],
  ['Left stick', 'Move and strafe', 168, 'H318'], ['D-pad ↑ ↓', 'Change speed', 244, 'H360'],
  ['Back', 'Hold to finish', 320, 'H436 V178'],
];
const RIGHT: Label[] = [
  ['RT', 'Go faster', 34, 'H588 V62'], ['RB', 'Action', 74, 'H636'], ['X', 'Gripper', 107, 'H582 V149'],
  ['Y', 'Torpedo', 134, 'H637'], ['B', 'Camera', 168, 'H673'], ['A', 'Marker', 204, 'H637'],
  ['Right stick', 'Turn, rise, dive', 250, 'H585'], ['Start', 'Pause', 320, 'H504 V178'],
];
const text = ([n, what, y]: Label, x: number, end: boolean) => `<text x="${x}" y="${y + 7}" ${end ? 'text-anchor="end"' : ''}><tspan class="n ${n}">${n}</tspan><tspan dx="10">${what}</tspan></text>`;
const face = (x: number, y: number, c: string, l: string) => `<circle cx="${x}" cy="${y}" r="17" fill="#16282f" stroke="${c}" stroke-width="3"/><text x="${x}" y="${y + 7}" text-anchor="middle" style="fill:${c};font-weight:600">${l}</text>`;
const stick = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="35" fill="#0b2029"/><circle cx="${x}" cy="${y}" r="25" fill="#2a444e" stroke="#b9d3d6" stroke-width="2.5"/>`;

export const padMap = `<svg class="padmap" viewBox="-56 0 1040 372" role="img" aria-label="Controller layout">
  <path d="M312 62 q4 -30 40 -30 q36 0 40 30z M548 62 q4 -30 40 -30 q36 0 40 30z" fill="#2a444e"/>
  <path d="M296 96 q4 -26 34 -28 h70 q12 2 14 22z M644 96 q-4 -26 -34 -28 h-70 q-12 2 -14 22z" fill="#4a6771"/>
  <path d="M330 88 H610 C668 88 690 132 706 206 C722 282 722 350 684 356 C650 360 632 306 598 296 H342 C308 306 290 360 256 356 C218 350 218 282 234 206 C250 132 272 88 330 88Z" fill="#16323d" stroke="#b9d3d6" stroke-width="2.5"/>
  ${stick(342, 168)}${stick(548, 250)}
  <path d="M382 218 h20 v20 h20 v20 h-20 v20 h-20 v-20 h-20 v-20 h20z" fill="#2a444e" stroke="#b9d3d6" stroke-width="2.5"/>
  <rect x="422" y="160" width="28" height="16" rx="8" fill="#b9d3d6"/><rect x="490" y="160" width="28" height="16" rx="8" fill="#b9d3d6"/>
  ${face(618, 132, '#ffd34d', 'Y')}${face(654, 168, '#ff6b5e', 'B')}${face(582, 168, '#58b4ff', 'X')}${face(618, 204, '#69e06a', 'A')}
  <g fill="none" stroke="#ff5d14" stroke-width="2.5">${LEFT.map((l) => `<path d="M212 ${l[2]} ${l[3]}"/>`).join('')}${RIGHT.map((l) => `<path d="M728 ${l[2]} ${l[3]}"/>`).join('')}</g>
  ${LEFT.map((l) => text(l, 202, true)).join('')}${RIGHT.map((l) => text(l, 738, false)).join('')}
</svg>`;
