import {
  listUsers,
  createUser,
  updateUser,
  deleteUser,
  revokeUserTokens,
  getUserIcon,
} from '@/services/user';

global.fetch = vi.fn();

describe('User Service', () => {
  beforeEach(() => {
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
  });

  it('returns user icon', () => {
    expect(getUserIcon()).toBe('mdi-account-group');
  });

  describe('listUsers', () => {
    it('fetches users list successfully', async () => {
      const mockUsers = [
        { id: '1', username: 'admin', role: 'admin', provider: 'local' },
        { id: '2', username: 'john', role: 'rw', provider: 'oidc' },
      ];
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: async () => mockUsers,
      });

      const users = await listUsers();
      expect(global.fetch).toHaveBeenCalledWith('/api/users', { credentials: 'include' });
      expect(users).toEqual(mockUsers);
    });

    it('throws error when request fails', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        statusText: 'Forbidden',
      });

      await expect(listUsers()).rejects.toThrow('Failed to load users: Forbidden');
    });
  });

  describe('createUser', () => {
    it('creates a new user', async () => {
      const newUser = { id: '3', username: 'alice', role: 'ro', provider: 'local' };
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: async () => newUser,
      });

      const result = await createUser({ username: 'alice', password: 'password123', role: 'ro' });
      expect(global.fetch).toHaveBeenCalledWith('/api/users', expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }));
      expect(result).toEqual(newUser);
    });

    it('throws server error message if creation fails', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'User already exists' }),
      });

      await expect(
        createUser({ username: 'alice', password: 'password123', role: 'ro' }),
      ).rejects.toThrow('User already exists');
    });
  });

  describe('updateUser', () => {
    it('updates user role', async () => {
      const updatedUser = { id: '2', username: 'john', role: 'admin', provider: 'oidc' };
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: async () => updatedUser,
      });

      const result = await updateUser('2', { role: 'admin' });
      expect(global.fetch).toHaveBeenCalledWith('/api/users/2', expect.objectContaining({
        method: 'PUT',
      }));
      expect(result).toEqual(updatedUser);
    });

    it('sends revokeTokens flag when resetting password', async () => {
      const updatedUser = { id: '2', username: 'john', role: 'rw', provider: 'local' };
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: async () => updatedUser,
      });

      await updateUser('2', { role: 'rw', password: 'newPassword123', revokeTokens: true });
      expect(global.fetch).toHaveBeenCalledWith('/api/users/2', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role: 'rw', password: 'newPassword123', revokeTokens: true }),
      }));
    });
  });

  describe('revokeUserTokens', () => {
    it('revokes all API tokens for a user', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: 'API tokens revoked successfully', revokedCount: 3 }),
      });

      const res = await revokeUserTokens('2');
      expect(global.fetch).toHaveBeenCalledWith('/api/users/2/tokens', {
        method: 'DELETE',
        credentials: 'include',
      });
      expect(res.revokedCount).toBe(3);
    });

    it('throws server error on token revocation failure', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'User not found' }),
      });

      await expect(revokeUserTokens('missing')).rejects.toThrow('User not found');
    });
  });

  describe('deleteUser', () => {
    it('deletes user successfully', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: true,
      });

      await deleteUser('2');
      expect(global.fetch).toHaveBeenCalledWith('/api/users/2', {
        method: 'DELETE',
        credentials: 'include',
      });
    });

    it('throws server error on deletion failure', async () => {
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'Cannot delete last admin' }),
      });

      await expect(deleteUser('1')).rejects.toThrow('Cannot delete last admin');
    });
  });
});
