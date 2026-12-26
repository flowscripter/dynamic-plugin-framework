/**
 * A WebAssembly module exporting `answer()`, which returns 42.
 */
export const ANSWER_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00,
  0x01, 0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x0a, 0x01, 0x06, 0x61, 0x6e, 0x73,
  0x77, 0x65, 0x72, 0x00, 0x00, 0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
]);

/**
 * @returns the source of a plugin bundle which loads `wasmPath` relative to its own URL, as
 * `bun build` output for a `.wasm` import does, and whose extension reports `answer()`.
 */
export function wasmPluginSource(wasmPath: string): string {
  return `const response = await fetch(new URL(${JSON.stringify(wasmPath)}, import.meta.url));
const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
export default {
  extensionDescriptors: [
    {
      extensionPoint: "ep1",
      factory: { create: () => Promise.resolve({ answer: instance.exports.answer() }) },
    },
  ],
};
`;
}
