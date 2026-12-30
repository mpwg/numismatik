// SPDX-License-Identifier: AGPL-3.0-or-later
// Die Deklarationen von @office-open/ods 0.15.3 verwenden für Buffer den internen Modulnamen des Bundlers.
declare module '\0polyfill-node.buffer' {
  export { Buffer } from 'node:buffer';
}
