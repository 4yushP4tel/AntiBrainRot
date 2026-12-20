// Global typing for test hooks. Only present in non-production builds (never in the prod bundle).
export {};

declare global {
  var __abrTest: Record<string, unknown> | undefined;
}
