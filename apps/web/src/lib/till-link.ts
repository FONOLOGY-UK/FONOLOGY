/**
 * Opening the till (/pos) from the Admin Panel.
 *
 * The till marks that visit with `from=admin` so it can show a "Back to Admin Panel" button.
 * Only the Admin Panel adds it: the same job screens are also used inside the till itself
 * (/pos/jobs), where it must not be added. The till still checks that the signed-in person
 * is an admin before it shows the button (`PosShell`).
 */
export const FROM_ADMIN_PARAM = 'from=admin';

export function tillHref(pathname: string | null, query: string): string {
  const fromAdmin = pathname?.startsWith('/admin') === true;
  return `/pos?${query}${fromAdmin ? `&${FROM_ADMIN_PARAM}` : ''}`;
}
