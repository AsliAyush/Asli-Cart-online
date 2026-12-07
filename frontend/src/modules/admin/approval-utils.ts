export function validateRejectionReason(
  rawReason: string
): { valid: true; trimmed: string } | { valid: false; error: string } {
  const trimmed = rawReason.trim();
  if (!trimmed) {
    return { valid: false, error: "Rejection reason is required" };
  }
  if (trimmed.length > 500) {
    return { valid: false, error: "Rejection reason cannot exceed 500 characters" };
  }
  return { valid: true, trimmed };
}
