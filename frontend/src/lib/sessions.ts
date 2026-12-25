import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  api,
  type HostSessionState,
  type JoinInput,
  type ParticipantSessionResponse,
  type PresentInfo,
  type SessionAction,
  type SubmitResponseInput,
} from './api';

export const sessionsQueryKey = ['sessions', 'list'] as const;
export const participantMeKey = ['participant', 'me'] as const;

export function sessionDetailKey(id: string) {
  return ['sessions', 'detail', id] as const;
}

export function useSessions() {
  return useQuery({
    queryKey: sessionsQueryKey,
    queryFn: async () => (await api.listSessions()).sessions,
  });
}

export function useSession(id: string | undefined) {
  return useQuery<HostSessionState>({
    queryKey: sessionDetailKey(id ?? ''),
    queryFn: () => api.getSession(id ?? ''),
    enabled: Boolean(id),
  });
}

export function usePresent(id: string | undefined) {
  return useQuery<PresentInfo>({
    queryKey: ['sessions', 'present', id ?? ''] as const,
    queryFn: () => api.getPresent(id ?? ''),
    enabled: Boolean(id),
  });
}

export function useCreateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (experienceId: string) => api.createSession(experienceId),
    onSuccess: (session) => {
      queryClient.setQueryData<HostSessionState>(sessionDetailKey(session.session_id), session);
      void queryClient.invalidateQueries({ queryKey: sessionsQueryKey, exact: true });
    },
  });
}

export function useControlSession(sessionId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: SessionAction) => api.controlSession(sessionId ?? '', action),
    onSuccess: (session) => {
      queryClient.setQueryData<HostSessionState>(sessionDetailKey(session.session_id), session);
      void queryClient.invalidateQueries({ queryKey: sessionsQueryKey, exact: true });
    },
  });
}

export function useParticipantMe() {
  return useQuery<ParticipantSessionResponse>({
    queryKey: participantMeKey,
    queryFn: () => api.participantMe(),
    retry: false,
  });
}

export function useJoinSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: JoinInput) => api.join(input),
    onSuccess: (data) => {
      queryClient.setQueryData<ParticipantSessionResponse>(participantMeKey, data);
    },
  });
}

export function useSubmitResponse() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SubmitResponseInput) => api.submitResponse(input),
    onSuccess: (result) => {
      queryClient.setQueryData<ParticipantSessionResponse>(participantMeKey, (previous) => {
        if (!previous || previous.state.current_block_id !== result.block_id) {
          return previous;
        }
        return {
          ...previous,
          state: {
            ...previous.state,
            own_submission: {
              id: result.id,
              block_id: result.block_id,
              answer: result.answer,
              created_at: result.created_at,
            },
          },
        };
      });
      // The accepted vote unlocks live results for this participant.
      void queryClient.invalidateQueries({ queryKey: participantMeKey, exact: true });
    },
  });
}
