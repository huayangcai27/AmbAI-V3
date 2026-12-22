// 概览页的芯片插图。丝印取自当前项目，走线仅作装饰，不表示工程引脚连接。
export function ProjectBoard({ chip }: { chip?: string }) {
  const pins = Array.from({ length: 16 }, (_, i) => i * 7 - 52.5)
  return <svg className="cp-board" aria-hidden="true" viewBox="0 0 760 160" preserveAspectRatio="xMaxYMid slice"
    fill="none" strokeLinejoin="round" strokeLinecap="round">
    <defs>
      <linearGradient id="pcb-case" x2=".8" y2="1">
        <stop stopColor="#327268"/><stop offset=".45" stopColor="#154943"/><stop offset="1" stopColor="#0a2a2a"/>
      </linearGradient>
      <linearGradient id="pcb-pin" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#558c83"/><stop offset=".32" stopColor="#d7fff0"/>
        <stop offset=".68" stopColor="#4b9488"/><stop offset="1" stopColor="#bdeddb"/>
      </linearGradient>
      <pattern id="pcb-grid" width="28" height="28" patternUnits="userSpaceOnUse">
        <path d="M0 28V0H28" stroke="#76d4ba" strokeWidth=".65" opacity=".24"/>
        <circle r="1.5" fill="#8ae6ca" opacity=".5"/>
      </pattern>
      <g id="pcb-via"><circle r="4" fill="#10483e" stroke="#71cbb2" strokeWidth="1.8"/><circle r="1.5" fill="#092924"/></g>
      <g id="pcb-part">
        <rect x="-6" y="-12" width="14" height="27" rx="2" fill="#00241f" opacity=".65"/>
        <rect x="-6" y="-13" width="12" height="26" rx="2" fill="#93c6ac"/>
        <rect x="-6" y="-8" width="12" height="16" rx="1" fill="#306858" stroke="#0c4139"/>
      </g>
      <g id="pcb-traces" stroke="#74d9b2" strokeWidth="1.45">
        <path d="M-52.5 -76v-30l-97 -97v-138M-45.5 -76v-35l-92 -92v-130M-38.5 -76v-40l-87 -87v-90M-31.5 -76v-45l-64 -64"/>
        <path d="M-24.5 -76v-49l-42 -42v-65M-17.5 -76v-58l-15 -15v-130M-10.5 -76v-42M-3.5 -76v-100l-15 -15v-155"/>
        <path d="M3.5 -76v-70l25 -25v-125M10.5 -76v-58l72 -72v-123M17.5 -76v-53l98 -98M24.5 -76v-48l108 -108h156"/>
        <path d="M31.5 -76v-36l87 -87h140l80 -80M38.5 -76v-30l49 -49h92l31 31h153M45.5 -76v-25l46 -46h76M52.5 -76v-20l42 -42h51l37 37h180"/>
        <use href="#pcb-via" x="-95.5" y="-185"/><use href="#pcb-via" x="-10.5" y="-118"/>
        <use href="#pcb-via" x="115.5" y="-227"/><use href="#pcb-via" x="167.5" y="-147"/>
      </g>
      <g id="pcb-legs">
        {pins.map(x => <g key={x} transform={`translate(${x} 0)`}>
          <rect x="-2.6" y="-83" width="5.2" height="19" rx="1" fill="#76b79e"/>
          <path d="M-2 -80H2V-59H-2Z" fill="url(#pcb-pin)"/>
        </g>)}
      </g>
    </defs>
    <g transform="matrix(.91 .425 -.91 .425 471 84)">
      <rect x="-550" y="-420" width="1000" height="960" fill="url(#pcb-grid)"/>
      {[0,90,180,270].map(a => <use key={a} href="#pcb-traces" transform={`rotate(${a})`} opacity=".38"/>)}
      <path d="M-56 50H-120L-168 98H-257L-315 156H-498M42 57V105L90 153V270M74 -45H123L200 -122H384"
        stroke="#81ffcb" strokeWidth="2.2"/>
      <circle cx="-257" cy="98" r="3.5" fill="#b5ffe1"/><circle cx="123" cy="-45" r="3.5" fill="#b5ffe1"/>
      {[-221,-201,-181].map(x => <use key={x} href="#pcb-part" x={x} y="143"/>)}
      <use href="#pcb-part" x="96" y="-107"/><use href="#pcb-part" x="116" y="-107"/>
      <use href="#pcb-part" x="113" y="-10"/><use href="#pcb-part" x="-75" y="106"/>
      <rect x="-66" y="-66" width="135" height="135" rx="8" fill="#001d1c" opacity=".65"/>
      {[0,90,180,270].map(a => <use key={a} href="#pcb-legs" transform={`rotate(${a})`}/>)}
      <rect x="-62" y="-62" width="124" height="124" rx="6" fill="#031c1c" stroke="#347467"/>
      <g transform="translate(-9 -9)">
        <rect x="-62" y="-62" width="124" height="124" rx="6" stroke="#84c7b1" strokeWidth="1.5" fill="url(#pcb-case)"/>
        <rect x="-58" y="-58" width="116" height="116" rx="4" stroke="#71baa6" opacity=".4"/>
        <circle cx="-47" cy="-47" r="4" fill="#072e2c" stroke="#498c7c"/>
        <path d="M-19 8L-4 -21H4L-11 8ZM-1 3L7 -13L18 8H10L7 3Z" fill="#acefd4"/>
        {chip && chip.length <= 16 && <text y="30" textAnchor="middle" fill="#aedac9"
          fontFamily="Consolas, monospace" fontSize={chip.length > 12 ? 10 : 12}>{chip}</text>}
      </g>
    </g>
  </svg>
}
