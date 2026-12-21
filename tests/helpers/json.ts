/**
 * Tool outputs are validated at runtime by each tool's Zod output schema before a test sees them, then navigated dynamically here.
 * This single, deliberate alias keeps the tests readable without scattering `any` (and without pretending the shapes are statically known).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;
