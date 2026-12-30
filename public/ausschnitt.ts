// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Coin } from './export.js';

// Außerhalb des Kreises dürfen keine Nachbarstücke ins Dokument gelangen.
export function ausschnitt(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  [x, y, d, a = 0]: Coin['vorn'],
) {
  const w = ctx.canvas.width;
  ctx.translate(w / 2, w / 2);
  ctx.rotate((a * Math.PI) / 180);
  ctx.scale(w / d, w / d);
  ctx.beginPath();
  ctx.arc(0, 0, d * 0.5, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(img, -x, -y);
}
