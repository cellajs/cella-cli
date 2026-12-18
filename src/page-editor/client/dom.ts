// review:unreviewed

/** Marks what the editor draws: a click on it opens no text. */
export const uiAttribute = 'data-page-editor-ui';

/** An element with a class and children; a string child is text. */
export function h<TTag extends keyof HTMLElementTagNameMap>(
  tag: TTag,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[TTag] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children);
  return element;
}

export function button(className: string, label: Node | string, onClick: () => void): HTMLButtonElement {
  const element = h('button', className, label);
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

/** A 16 px stroke icon from the `d` of its paths. */
export function icon(...paths: string[]): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const attributes = { viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'aria-hidden': 'true' };
  for (const [name, value] of Object.entries({ ...attributes, 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
    svg.setAttribute(name, value);
  }
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
