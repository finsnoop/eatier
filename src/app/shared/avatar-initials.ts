/** Keep fallback initials local when a member has no profile photo. */
export function avatarInitials(name: string): string {
  const initials = (name || '').match(/(?:^|\s)[\p{L}\p{N}]/gu)
    ?.slice(0, 2).join('').trim().replace(/\s/g, '').toUpperCase() || 'I';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">' +
    '<circle cx="24" cy="24" r="24" fill="#405f77"/>' +
    '<text x="24" y="31" text-anchor="middle" fill="#fffdf9" font-family="sans-serif" font-size="18">' +
    initials + '</text></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
