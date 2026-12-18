// 由 scripts/icons/build-glyphs.mjs 產生，勿手改

export type GlyphName =
  | 'back'
  | 'bell'
  | 'check'
  | 'chevron-down'
  | 'chevron-up'
  | 'close'
  | 'copy'
  | 'crown'
  | 'download'
  | 'eye-off'
  | 'finish-flag'
  | 'forward'
  | 'hash'
  | 'help'
  | 'home'
  | 'menu'
  | 'now-empty'
  | 'plus'
  | 'qr-code'
  | 'refresh'
  | 'schedule-empty'
  | 'search'
  | 'share'
  | 'star'
  | 'star-filled'
  | 'tab-bracket'
  | 'tab-info'
  | 'tab-now'
  | 'tab-schedule'
  | 'tab-standings';

type Glyph = {
  slant: boolean;
  elements: Array<{
    tag: 'path' | 'circle' | 'rect' | 'line' | 'polyline';
    attrs: Record<string, string | number>;
  }>;
};

export const GLYPH_SLANT_TRANSFORM = 'translate(12 12) skewX(-10) translate(-12 -12)';

export const glyphs: Record<GlyphName, Glyph> = {
  'back': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M15.5 4l-8 8 8 8"} },
    ],
  },
  'bell': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M6 17v-6a6 6 0 0 1 12 0v6"} },
      { tag: 'path', attrs: {"d":"M3.5 17h17"} },
      { tag: 'path', attrs: {"d":"M10 19.5a2 2 0 0 0 4 0"} },
    ],
  },
  'check': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4.5 12.5l5 5L19.5 7"} },
    ],
  },
  'chevron-down': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4.5 8.5l7.5 7.5 7.5-7.5"} },
    ],
  },
  'chevron-up': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4.5 15.5l7.5-7.5 7.5 7.5"} },
    ],
  },
  'close': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M5.5 5.5l13 13M18.5 5.5l-13 13"} },
    ],
  },
  'copy': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M9 9h12v12H9z"} },
      { tag: 'path', attrs: {"d":"M15 9V3H3v12h6"} },
    ],
  },
  'crown': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M2.5 7l5 4.5L12 4l4.5 7.5 5-4.5-2 11.5h-15z","fill":"currentColor","stroke":"none"} },
    ],
  },
  'download': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M12 3v12"} },
      { tag: 'path', attrs: {"d":"M7 10l5 5 5-5"} },
      { tag: 'path', attrs: {"d":"M3.5 15.5v5h17v-5"} },
    ],
  },
  'eye-off': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M2 12C4.5 7.5 8 5.5 12 5.5s7.5 2 10 6.5c-2.5 4.5-6 6.5-10 6.5S4.5 16.5 2 12z"} },
      { tag: 'circle', attrs: {"cx":"12","cy":"12","r":"3"} },
      { tag: 'path', attrs: {"d":"M3.5 3.5l17 17"} },
    ],
  },
  'finish-flag': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M5 21.5V3"} },
      { tag: 'path', attrs: {"d":"M5 4h14l-3.5 5 3.5 5H5"} },
    ],
  },
  'forward': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M8.5 4l8 8-8 8"} },
    ],
  },
  'hash': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4 9h16M4 15h16M9.5 3.5v17M14.5 3.5v17"} },
    ],
  },
  'help': {
    slant: false,
    elements: [
      { tag: 'circle', attrs: {"cx":"12","cy":"12","r":"9"} },
      { tag: 'path', attrs: {"d":"M9 9.5V7.5h6v4.5h-3v2.5"} },
      { tag: 'rect', attrs: {"x":"11","y":"16","width":"2","height":"2","fill":"currentColor","stroke":"none"} },
    ],
  },
  'home': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M3 10.5L12 3l9 7.5V21H3z"} },
      { tag: 'path', attrs: {"d":"M9.5 21v-6h5v6"} },
    ],
  },
  'menu': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4 6.5h16M4 12h16M4 17.5h16"} },
    ],
  },
  'now-empty': {
    slant: false,
    elements: [
      { tag: 'circle', attrs: {"cx":"12","cy":"12","r":"9"} },
      { tag: 'path', attrs: {"d":"M8.5 12h7"} },
    ],
  },
  'plus': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M12 4.5v15M4.5 12h15"} },
    ],
  },
  'qr-code': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M3.5 3.5h6v6h-6zM14.5 3.5h6v6h-6zM3.5 14.5h6v6h-6z"} },
      { tag: 'rect', attrs: {"x":"13.5","y":"13.5","width":"3","height":"3","fill":"currentColor","stroke":"none"} },
      { tag: 'rect', attrs: {"x":"17.5","y":"17.5","width":"3","height":"3","fill":"currentColor","stroke":"none"} },
      { tag: 'rect', attrs: {"x":"17.5","y":"13.5","width":"3","height":"2","fill":"currentColor","stroke":"none"} },
      { tag: 'rect', attrs: {"x":"13.5","y":"18.5","width":"2","height":"2","fill":"currentColor","stroke":"none"} },
    ],
  },
  'refresh': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M4 12A8 8 0 0 1 18.93 8"} },
      { tag: 'path', attrs: {"d":"M19 3.5V8h-4.5"} },
      { tag: 'path', attrs: {"d":"M20 12A8 8 0 0 1 5.07 16"} },
      { tag: 'path', attrs: {"d":"M5 20.5V16h4.5"} },
    ],
  },
  'schedule-empty': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M3 5h18v16H3z"} },
      { tag: 'path', attrs: {"d":"M8 2.5v5M16 2.5v5M3 10h18"} },
      { tag: 'path', attrs: {"d":"M9 15.5h6"} },
    ],
  },
  'search': {
    slant: false,
    elements: [
      { tag: 'circle', attrs: {"cx":"10.5","cy":"10.5","r":"6.5"} },
      { tag: 'path', attrs: {"d":"M15.5 15.5l5 5"} },
    ],
  },
  'share': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M12 15V3"} },
      { tag: 'path', attrs: {"d":"M8 7l4-4 4 4"} },
      { tag: 'path', attrs: {"d":"M8.5 10H4v11h16V10h-4.5"} },
    ],
  },
  'star': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M12 2.5l2.9 6.2 6.6.7-4.9 4.6 1.4 6.6L12 17.2l-6 3.4 1.4-6.6-4.9-4.6 6.6-.7z"} },
    ],
  },
  'star-filled': {
    slant: false,
    elements: [
      { tag: 'path', attrs: {"d":"M12 2.5l2.9 6.2 6.6.7-4.9 4.6 1.4 6.6L12 17.2l-6 3.4 1.4-6.6-4.9-4.6 6.6-.7z","fill":"currentColor"} },
    ],
  },
  'tab-bracket': {
    slant: true,
    elements: [
      { tag: 'path', attrs: {"d":"M3 5h6v14H3"} },
      { tag: 'path', attrs: {"d":"M9 12h5"} },
      { tag: 'path', attrs: {"d":"M14 8.5h7v7h-7z"} },
    ],
  },
  'tab-info': {
    slant: true,
    elements: [
      { tag: 'circle', attrs: {"cx":"12","cy":"12","r":"9"} },
      { tag: 'path', attrs: {"d":"M12 11v6"} },
      { tag: 'rect', attrs: {"x":"11","y":"6.5","width":"2","height":"2","fill":"currentColor","stroke":"none"} },
    ],
  },
  'tab-now': {
    slant: true,
    elements: [
      { tag: 'circle', attrs: {"cx":"12","cy":"12","r":"9"} },
      { tag: 'path', attrs: {"d":"M12 7.5v5h4"} },
    ],
  },
  'tab-schedule': {
    slant: true,
    elements: [
      { tag: 'path', attrs: {"d":"M3 5h18v16H3z"} },
      { tag: 'path', attrs: {"d":"M8 2.5v5M16 2.5v5M3 10h18M7 14h4M13 14h4M7 17.5h4"} },
    ],
  },
  'tab-standings': {
    slant: true,
    elements: [
      { tag: 'path', attrs: {"d":"M3.5 21v-8h6v8M9.5 21V5h5v16M14.5 21v-6h6v6"} },
      { tag: 'path', attrs: {"d":"M2 21h20"} },
    ],
  },
};
