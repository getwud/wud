import {
  DEMO_USERS,
  formatLocaleDate,
  formatRole,
  getRoleColor,
} from '@/utils/userDisplay';

describe('userDisplay utils', () => {
  describe('getRoleColor', () => {
    it('returns error for admin', () => {
      expect(getRoleColor('admin')).toBe('error');
    });

    it('returns primary for rw', () => {
      expect(getRoleColor('rw')).toBe('primary');
    });

    it('returns grey-darken-2 for ro, unknown, or undefined', () => {
      expect(getRoleColor('ro')).toBe('grey-darken-2');
      expect(getRoleColor('other')).toBe('grey-darken-2');
      expect(getRoleColor(undefined)).toBe('grey-darken-2');
    });
  });

  describe('formatRole', () => {
    it('formats admin, rw, ro, and unknown roles', () => {
      expect(formatRole('admin')).toBe('Admin');
      expect(formatRole('rw')).toBe('Read/Write');
      expect(formatRole('ro')).toBe('Read-Only');
      expect(formatRole('other')).toBe('Read-Only');
      expect(formatRole(undefined)).toBe('Read-Only');
    });
  });

  describe('formatLocaleDate', () => {
    it('returns N/A for empty, null, or undefined dates', () => {
      expect(formatLocaleDate()).toBe('N/A');
      expect(formatLocaleDate(null)).toBe('N/A');
      expect(formatLocaleDate('')).toBe('N/A');
    });

    it('formats valid ISO dates using toLocaleString', () => {
      const iso = '2026-01-15T12:00:00.000Z';
      expect(formatLocaleDate(iso)).toBe(new Date(iso).toLocaleString());
    });

    it('returns original string if Date.prototype.toLocaleString throws', () => {
      const spy = vi
        .spyOn(Date.prototype, 'toLocaleString')
        .mockImplementation(() => {
          throw new Error('locale failure');
        });
      expect(formatLocaleDate('2026-01-15')).toBe('2026-01-15');
      spy.mockRestore();
    });
  });

  describe('DEMO_USERS', () => {
    it('defines admin, rw, and ro demo users', () => {
      expect(DEMO_USERS).toHaveLength(3);
      expect(DEMO_USERS.map((u) => u.username)).toEqual([
        'homelab-admin',
        'developer',
        'viewer-oidc',
      ]);
      expect(DEMO_USERS.map((u) => u.role)).toEqual(['admin', 'rw', 'ro']);
    });
  });
});
