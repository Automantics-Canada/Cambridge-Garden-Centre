/**
 * Spruce codes are not all compact: some carry a space or an ampersand
 * (`EXAMPLE C`, `EXAMPLES&G`). The importer stores them trimmed and
 * upper-cased with inner spaces kept, so the mapping must accept the same
 * characters or those lines can never be linked.
 */
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9 &._-]{0,31}$/;

/** The code as Spruce prints it, or null when it cannot be a vendor code. */
export function normaliseVendorCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}
