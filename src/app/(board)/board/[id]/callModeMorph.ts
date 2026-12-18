import styles from './board.module.css';

type Rect = { left: number; top: number; width: number; height: number };
type Paint = Record<string, string>;
type Part = { rect: Rect; paint: Paint; clone: HTMLElement | SVGElement; opacity: string; fontSize: number; color: string; textShadow: string };
export interface CourtSnapshot {
  id: string;
  rect: Rect;
  paint: Paint;
  surfaces: Paint[];
  before: Paint | null;
  after: Paint | null;
  number: Part;
  numberBox: Part | null;
  divider: Paint | null;
  icon: Part | null;
  small: Part | null;
  content: Part[];
  opacity: string;
}
export type AnimateCallPart = (element: Element, frames: Keyframe[], duration: number) => void;
const paintProperties = ['backgroundColor', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat', 'backgroundOrigin', 'backgroundClip', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'] as const;
const rect = (element: Element): Rect => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
};
const px = (value: number) => `${value}${'px'}`;
const box = (value: Rect) => Object.fromEntries(Object.entries(value).map(([key, value]) => [key, px(value)]));
function paint(element: Element, pseudo?: string): Paint {
  const style = getComputedStyle(element, pseudo);
  return Object.fromEntries(paintProperties.map((key) => [key, style[key]]));
}
function pseudo(element: Element, which: string): Paint | null {
  const style = getComputedStyle(element, which);
  if (!style.content || style.content === 'none' || style.content === 'normal') return null;
  return { ...paint(element, which), left: style.left, right: style.right, top: style.top, bottom: style.bottom, width: style.left !== 'auto' && style.right !== 'auto' ? 'auto' : style.width, height: style.top !== 'auto' && style.bottom !== 'auto' ? 'auto' : style.height, zIndex: style.zIndex };
}

/** Freeze resolved styles before React replaces a layout; descendants keep their layout. */
export function freezeCallElement(element: Element): HTMLElement | SVGElement {
  const clone = element.cloneNode(false) as HTMLElement | SVGElement;
  const computed = getComputedStyle(element);
  clone.removeAttribute('class');
  clone.removeAttribute('id');
  clone.removeAttribute('data-court');
  clone.removeAttribute('tabindex');
  for (let index = 0; index < computed.length; index++) {
    const property = computed[index];
    clone.style.setProperty(property, computed.getPropertyValue(property));
  }
  clone.style.animation = 'none';
  clone.style.transition = 'none';
  for (const node of element.childNodes) clone.append(node instanceof Element ? freezeCallElement(node) : node.cloneNode());
  return clone;
}
function part(element: Element | null): Part | null {
  if (!element) return null;
  const style = getComputedStyle(element);
  return { rect: rect(element), paint: paint(element), clone: freezeCallElement(element), opacity: style.opacity, fontSize: parseFloat(style.fontSize), color: style.color, textShadow: style.textShadow };
}
export function captureCallCourts(root: HTMLElement, squares: boolean): CourtSnapshot[] {
  return [...root.querySelectorAll(squares ? `.${styles.courtSquare}` : `.${styles.court}`)].map((element) => {
    const number = part(element.querySelector(squares ? ':scope > b' : `.${styles.courtNumber} b`))!;
    const small = element.querySelector('small');
    return {
      id: element.getAttribute('data-court')!, rect: rect(element), paint: paint(element), opacity: getComputedStyle(element).opacity,
      surfaces: [...element.querySelectorAll(`:scope > .${styles.courtPaint}`)].map((surface) => ({ ...paint(surface), clipPath: getComputedStyle(surface).clipPath })),
      before: pseudo(element, '::before'), after: pseudo(element, '::after'), number,
      numberBox: part(element.querySelector(`.${styles.courtNumber}`)),
      divider: squares ? null : pseudo(element.querySelector(`.${styles.courtNumber}`)!, '::after'),
      icon: part(element.querySelector(squares ? `.${styles.squareIcon}` : `.${styles.stateIcon}`)),
      small: squares && small && getComputedStyle(small).display !== 'none' ? part(small) : null,
      content: [...element.querySelectorAll(`.${styles.courtInner} > :not(.${styles.courtNumber})`)].map((element) => part(element)!),
    };
  });
}
function node(parent: Element, css: Record<string, string> = {}) {
  const element = document.createElement('span');
  Object.assign(element.style, { position: 'absolute', display: 'block', boxSizing: 'border-box', pointerEvents: 'none', margin: '0', ...css });
  parent.append(element);
  return element;
}
function positioned(parent: Element, part: Part) {
  const clone = part.clone;
  Object.assign(clone.style, { position: 'absolute', ...box(part.rect), margin: '0', transform: 'none', transformOrigin: '0 0', pointerEvents: 'none' });
  parent.append(clone);
  return clone;
}
function layer(parent: Element, snapshot: CourtSnapshot) {
  const element = node(parent, { inset: '0', ...snapshot.paint });
  for (const surface of snapshot.surfaces) node(element, { inset: '0', ...surface });
  if (snapshot.before) node(element, snapshot.before);
  return element;
}

/** The number, state icon and surface move between the measured card and tile. */
export function morphCallCourts(parent: HTMLElement, rows: CourtSnapshot[], squares: CourtSnapshot[], entering: boolean, duration: number, animate: AnimateCallPart) {
  for (const row of rows) {
    const square = squares.find((item) => item.id === row.id);
    if (!square) continue;
    const from = entering ? row : square, to = entering ? square : row;
    const frame = node(parent, { ...box(from.rect), overflow: 'hidden', borderRadius: from.paint.borderTopLeftRadius });
    const rowPaint = layer(frame, row), squarePaint = layer(frame, square);
    // Put the destination paint on top, exactly matching the real endpoint.
    frame.append(entering ? squarePaint : rowPaint);
    animate(frame, [{ ...box(from.rect), borderRadius: from.paint.borderTopLeftRadius, opacity: from.opacity }, { ...box(to.rect), borderRadius: to.paint.borderTopLeftRadius, opacity: to.opacity }], duration);
    animate(entering ? squarePaint : rowPaint, [{ opacity: 0 }, { opacity: 1 }], duration);

    // The row's number separator shrinks away without moving the row's text.
    if (row.numberBox) {
      const numberBox = node(parent, { ...row.numberBox.paint, ...box(row.numberBox.rect) });
      // The divider is a pseudo-element in the real row, materialized here.
      if (row.divider) node(numberBox, row.divider);
      const inner = { left: square.rect.left + row.numberBox.rect.left - row.rect.left, top: square.rect.top + 6, width: row.numberBox.rect.width, height: Math.max(0, square.rect.height - 12) };
      const frames = [{ ...box(row.numberBox.rect), opacity: 1 }, { ...box(inner), opacity: 0 }];
      animate(numberBox, entering ? frames : [...frames].reverse(), duration);
    }
    const glyphs = node(parent, { inset: '0' });
    const number = positioned(glyphs, row.number);
    const scale = square.number.fontSize / row.number.fontSize;
    const numberFrames = [
      { transform: 'translate(0, 0) scale(1)', color: row.number.color, textShadow: row.number.textShadow },
      { transform: `translate(${px(square.number.rect.left - row.number.rect.left)}, ${px(square.number.rect.top - row.number.rect.top)}) scale(${scale})`, color: square.number.color, textShadow: 'none' },
    ];
    animate(number, entering ? numberFrames : [...numberFrames].reverse(), duration);

    const a = row.icon ?? square.icon, b = square.icon ?? row.icon;
    if (a && b) {
      const travel = `translate(${px(b.rect.left - a.rect.left)}, ${px(b.rect.top - a.rect.top)}) scale(${b.rect.width / (a.rect.width || 1)})`;
      for (const [index, source] of [row.icon, square.icon].entries()) {
        if (!source) continue;
        const icon = positioned(glyphs, source);
        Object.assign(icon.style, box(a.rect));
        const frames = [{ transform: 'translate(0, 0) scale(1)', opacity: index === 0 ? Number(source.opacity) : 0 }, { transform: travel, opacity: index === 1 ? Number(source.opacity) : 0 }];
        animate(icon, entering ? frames : [...frames].reverse(), duration);
      }
    }
    glyphs.append(number);
    if (square.small) {
      const small = positioned(glyphs, square.small);
      animate(small, [{ opacity: entering ? 0 : 1 }, { opacity: entering ? 1 : 0 }], duration);
    }
    animate(glyphs, [{ opacity: from.opacity }, { opacity: to.opacity }], duration);
    if (square.after) {
      const inset = -(parseFloat(square.after.left) || 0) - (parseFloat(square.paint.borderLeftWidth) || 0);
      const grow = (r: Rect) => box({ left: r.left - inset, top: r.top - inset, width: r.width + inset * 2, height: r.height + inset * 2 });
      const dim = node(parent, { ...square.after, ...grow(from.rect) });
      animate(dim, [{ ...grow(from.rect), opacity: entering ? 0 : 1 }, { ...grow(to.rect), opacity: entering ? 1 : 0 }], duration);
    }
    for (const content of row.content) {
      const clone = positioned(frame, content);
      clone.style.left = px(content.rect.left - row.rect.left);
      clone.style.top = px(content.rect.top - row.rect.top);
      const opacity = Number(content.opacity);
      const frames = entering
        ? [{ opacity }, { opacity: 0, offset: .6 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 0, offset: .4 }, { opacity }];
      animate(clone, frames, duration);
    }
  }
}

export function callOverlay(root: HTMLElement) {
  const overlay = document.createElement('div');
  overlay.className = styles.callMorph;
  overlay.setAttribute('aria-hidden', 'true');
  overlay.inert = true;
  root.append(overlay);
  return overlay;
}
