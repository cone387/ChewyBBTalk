import { apiClient } from './apiClient';
import type { User } from '../../types';

export const userApi = {
  async changePassword(old_password: string, new_password: string): Promise<{ message: string }> {
    return apiClient.post('/api/v1/bbtalk/user/change-password', { old_password, new_password });
  },
  async updateProfile(data: { display_name?: string; bio?: string; avatar?: string }): Promise<User> {
    return apiClient.patch<User>('/api/v1/bbtalk/user/me', data);
  },
  async sendChangeEmailCode(new_email: string, password: string): Promise<{ message: string; cooldown_seconds?: number }> {
    return apiClient.post<{ message: string; cooldown_seconds?: number }>('/api/v1/bbtalk/user/email/send-code', {
      new_email,
      password,
    });
  },
  async confirmChangeEmail(data: { new_email: string; code?: string; password?: string }): Promise<User> {
    return apiClient.post<User>('/api/v1/bbtalk/user/email/confirm', data);
  },
  async deleteAccount(password: string): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>('/api/v1/bbtalk/user/delete-account', { password });
  },
};
