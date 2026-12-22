import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  ApiError,
  api,
  toExperienceSummary,
  type ExperienceDraft,
  type ExperienceSummary,
  type ExperienceUpdateInput,
} from './api';

export const experiencesQueryKey = ['experiences'] as const;

export function useExperiences() {
  return useQuery<ExperienceSummary[]>({
    queryKey: experiencesQueryKey,
    queryFn: async () => (await api.listExperiences()).experiences,
  });
}

function refreshAfterStaleDraft(
  queryClient: ReturnType<typeof useQueryClient>,
  error: unknown,
): void {
  if (error instanceof ApiError && error.code === 'stale_draft') {
    const current = error.details.current as ExperienceDraft | undefined;
    if (current && typeof current.id === 'string') {
      queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) =>
        old?.map((item) => (item.id === current.id ? toExperienceSummary(current) : item)),
      );
    }
    void queryClient.invalidateQueries({ queryKey: experiencesQueryKey });
  }
}

export function useCreateExperience() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string }) => api.createExperience(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey });
    },
  });
}

export interface UpdateExperienceVariables {
  id: string;
  draftVersion: number;
  changes: ExperienceUpdateInput;
}

export function useUpdateExperience() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, draftVersion, changes }: UpdateExperienceVariables) =>
      api.updateExperience(id, draftVersion, changes),
    onSuccess: (updated) => {
      queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) =>
        old?.map((item) => (item.id === updated.id ? toExperienceSummary(updated) : item)),
      );
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey });
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export function useDuplicateExperience() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.duplicateExperience(id),
    onSuccess: (copy) => {
      const summary = toExperienceSummary(copy);
      queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) => [
        summary,
        ...(old ?? []).filter((item) => item.id !== summary.id),
      ]);
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey });
    },
  });
}

export function useDeleteExperience() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteExperience(id),
    onSuccess: (_result, id) => {
      queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) =>
        old?.filter((item) => item.id !== id),
      );
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey });
    },
  });
}
