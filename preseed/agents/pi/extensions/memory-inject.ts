import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Keep the installed extension path inert on images that still load it.
// REQ-MEM-013: only explicit Graphify tools may retrieve graph context.
export default function memoryInject(_pi: ExtensionAPI): void {}
