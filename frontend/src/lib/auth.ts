import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError, api, type LoginInput, type SignupInput, type User } from './api';

export const authQueryKey = ['auth', 'me'] as const;

export function useMe() {
  return useQuery<User | null>({
    queryKey: authQueryKey,
    queryFn: async () => {
      try {
        return await api.me();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return null;
        }
        throw error;
      }
    },
    staleTime: 30_000,
  });
}

export function useSignup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SignupInput) => api.signup(input),
    onSuccess: (user) => {
      queryClient.removeQueries({ queryKey: ['experiences'] });
      queryClient.setQueryData<User | null>(authQueryKey, user);
    },
  });
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => api.login(input),
    onSuccess: (user) => {
      queryClient.removeQueries({ queryKey: ['experiences'] });
      queryClient.setQueryData<User | null>(authQueryKey, user);
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ['experiences'] });
      queryClient.setQueryData<User | null>(authQueryKey, null);
    },
  });
}
