// SPDX-License-Identifier: AGPL-3.0-or-later

export type Attributes = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;
export type Content = Child | Child[];

// Only create elements, never interpret collection content as markup.
export function node<T extends keyof HTMLElementTagNameMap>(
  tag: T,
  attrs: Attributes,
  ...parts: Content[]
): HTMLElementTagNameMap[T] {
  const item = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null && v !== false) item.setAttribute(k, v === true ? '' : String(v));
  }
  for (const part of parts.flat()) {
    if (part != null && part !== false) item.append(part);
  }
  return item;
}

export const span = (cls: string, ...parts: Content[]) => node('span', { class: cls }, ...parts);
export const button = (cls: string, attrs: Attributes, ...parts: Content[]) =>
  node('button', { type: 'button', class: cls, ...attrs }, ...parts);
