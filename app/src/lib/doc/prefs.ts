/** Saved library prefs from older versions, brought up to date. */
export function migratePrefs(raw: Record<string, unknown>): Record<string, unknown> {
  const { penEraser, ...rest } = raw;
  // Anyone with saved prefs already uses Strata: onboarding is for new installs only.
  if (Object.keys(raw).length > 0 && rest.welcomed === undefined) rest.welcomed = true;
  if (penEraser === undefined || rest.penButton !== undefined) return rest;
  return { ...rest, penButton: penEraser === "stroke" ? "erase-whole" : "erase-cut" };
}
