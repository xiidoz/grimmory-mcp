/**
 * Grimmory MCP Server - Grimmory's permissions
 *
 * The permissions of an account, as GET /api/v1/users/me names them, with the labels Grimmory's user management
 * shows. Accounts with `admin` have every permission.
 */

export const PERMISSION_LABELS = {
  admin: 'Full Administrator Access',
  canUpload: 'Upload Books',
  canDownload: 'Download Books',
  canDeleteBook: 'Delete Books',
  canManageLibrary: 'Manage Library',
  canEmailBook: 'Email Books',
  canAccessBookdrop: 'Access Bookdrop',
  canAccessLibraryStats: 'View Library Statistics',
  canAccessUserStats: 'View User Reading Statistics',
  canManageMetadataConfig: 'Manage Metadata Configuration',
  canManageGlobalPreferences: 'Manage Application Preferences',
  canAccessTaskManager: 'Access Task Manager',
  canManageIcons: 'Manage Icons',
  canManageFonts: 'Manage Fonts',
  canEditMetadata: 'Edit Single Metadata',
  canBulkAutoFetchMetadata: 'Bulk Auto Fetch Metadata',
  canBulkCustomFetchMetadata: 'Bulk Custom Fetch Metadata',
  canBulkEditMetadata: 'Access Bulk Metadata Editor',
  canBulkRegenerateCover: 'Bulk Regenerate Cover',
  canMoveOrganizeFiles: 'Move/Organize Files',
  canBulkLockUnlockMetadata: 'Bulk Lock/Unlock Metadata',
  canSyncKoReader: 'KOReader Sync',
  canSyncKobo: 'Kobo Sync',
  canAccessOpds: 'OPDS Feed Access',
  canBulkResetBookloreReadProgress: 'Bulk Reset Grimmory Read Progress',
  canBulkResetKoReaderReadProgress: 'Bulk Reset KoReader Read Progress',
  canBulkResetBookReadStatus: 'Bulk Reset Book Read Status',
} as const;

/** A permission by Grimmory's name for it, such as canEditMetadata. */
export type Permission = keyof typeof PERMISSION_LABELS;

/** What an account may do, as Grimmory reports it after the sign-in. */
export interface Account {
  /** The permissions the account has, in the order of PERMISSION_LABELS; `admin` among them for admins. */
  permissions: Permission[];
  /** The libraries the account sees. Admins see every library, also those not listed. */
  libraries: { id: number; name: string }[];
}

/** Whether the account may use what needs `permission`. Admins may use everything. */
export function allows(account: Account, permission: Permission): boolean {
  return account.permissions.includes('admin') || account.permissions.includes(permission);
}

/** The permissions in an answer of GET /api/v1/users/me, or undefined when it holds none. */
export function readAccount(answer: unknown): Account | undefined {
  if (!answer || typeof answer !== 'object') return undefined;
  const { permissions, assignedLibraries } = answer as { permissions?: unknown; assignedLibraries?: unknown };
  if (!permissions || typeof permissions !== 'object') return undefined;
  const granted = (Object.keys(PERMISSION_LABELS) as Permission[]).filter(
    (name) => (permissions as Record<string, unknown>)[name] === true,
  );
  const libraries = (Array.isArray(assignedLibraries) ? (assignedLibraries as unknown[]) : [])
    .filter((library): library is { id: number; name: string } => {
      const { id, name } = (library ?? {}) as { id?: unknown; name?: unknown };
      return typeof id === 'number' && typeof name === 'string';
    })
    .map(({ id, name }) => ({ id, name }));
  return { permissions: granted, libraries };
}

/** Whether two accounts may do the same in the same libraries. */
export function sameAccess(a: Account | undefined, b: Account | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
