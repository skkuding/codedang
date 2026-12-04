export function isManagementNavItemActive(
  pathname: string,
  itemPath: string
): boolean {
  if (itemPath === '/admin') {
    return pathname === itemPath
  }

  return pathname.startsWith(itemPath)
}
