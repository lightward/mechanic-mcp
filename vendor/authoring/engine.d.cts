// Generated with the shared Mechanic builder runtime.
export interface Guide {
  name: string;
  version: string;
  sha256: string;
  guide: string;
  schema: unknown;
  example: unknown;
  families: string[];
  next: string;
}
export interface Validation {
  draft?: string;
  definition?: Record<string, unknown>;
  report: Record<string, unknown>;
}
export function formWritingGuide(family?: unknown): Guide;
export function functionWritingGuide(family?: unknown): Guide;
export function validateFormDraft(input: unknown, cases?: unknown): Validation;
export function reviewFunction(rule: object): string | undefined;
export function validateFunctionDraft(input: unknown): Validation;
