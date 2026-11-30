/**
 * The one password rule for a new login, used by the Staff form and by /api/staff/create, so the
 * form never asks for less than the server accepts. Keep this file free of imports: the server
 * function (and the local staging launcher) loads it on its own.
 */
export const MIN_PASSWORD_LENGTH = 8;

export const PASSWORD_HINT = `At least ${MIN_PASSWORD_LENGTH} characters`;

/** What is wrong with the password, or null when it can be used. */
export function passwordProblem(password: string): string | null {
  return password.length < MIN_PASSWORD_LENGTH ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` : null;
}
