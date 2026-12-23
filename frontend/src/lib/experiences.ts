import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import {
  ApiError,
  api,
  toExperienceSummary,
  type ExperienceDraft,
  type ExperienceSummary,
  type ExperienceUpdateInput,
} from './api';
import type { BlockConfig, BlockType } from './blocks';

export const experiencesQueryKey = ['experiences', 'list'] as const;

export function experienceDetailKey(id: string) {
  return ['experiences', 'detail', id] as const;
}

export function useExperiences() {
  return useQuery<ExperienceSummary[]>({
    queryKey: experiencesQueryKey,
    queryFn: async () => (await api.listExperiences()).experiences,
  });
}

export function useExperience(id: string | undefined) {
  return useQuery<ExperienceDraft>({
    queryKey: experienceDetailKey(id ?? ''),
    queryFn: () => api.getExperience(id ?? ''),
    enabled: Boolean(id),
  });
}

function replaceSummary(
  old: ExperienceSummary[] | undefined,
  draft: ExperienceDraft,
): ExperienceSummary[] | undefined {
  if (!old) {
    return old;
  }
  return old.map((item) => (item.id === draft.id ? toExperienceSummary(draft) : item));
}

function syncDraft(queryClient: QueryClient, updated: ExperienceDraft): void {
  queryClient.setQueryData<ExperienceDraft>(experienceDetailKey(updated.id), updated);
  queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) =>
    replaceSummary(old, updated),
  );
  void queryClient.invalidateQueries({ queryKey: experiencesQueryKey, exact: true });
}

function isStaleDraftError(error: unknown): error is ApiError & {
  details: { current?: ExperienceDraft };
} {
  return error instanceof ApiError && error.code === 'stale_draft';
}

function refreshAfterStaleDraft(queryClient: QueryClient, error: unknown): void {
  if (!isStaleDraftError(error)) {
    return;
  }
  const current = error.details.current;
  if (current && typeof current.id === 'string') {
    queryClient.setQueryData<ExperienceDraft>(experienceDetailKey(current.id), current);
    queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) =>
      replaceSummary(old, current),
    );
    void queryClient.invalidateQueries({ queryKey: experiencesQueryKey, exact: true });
  }
}

export function useCreateExperience() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string }) => api.createExperience(input),
    onSuccess: (created) => {
      queryClient.setQueryData<ExperienceDraft>(experienceDetailKey(created.id), created);
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey, exact: true });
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
      syncDraft(queryClient, updated);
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
      queryClient.setQueryData<ExperienceDraft>(experienceDetailKey(copy.id), copy);
      queryClient.setQueryData<ExperienceSummary[]>(experiencesQueryKey, (old) => [
        summary,
        ...(old ?? []).filter((item) => item.id !== summary.id),
      ]);
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey, exact: true });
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
      queryClient.removeQueries({ queryKey: experienceDetailKey(id) });
      void queryClient.invalidateQueries({ queryKey: experiencesQueryKey, exact: true });
    },
  });
}

export interface AddBlockVariables {
  draftVersion: number;
  type: BlockType;
  config: BlockConfig;
}

export function useAddBlock(experienceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ draftVersion, type, config }: AddBlockVariables) =>
      api.addBlock(experienceId, draftVersion, { type, config }),
    onSuccess: (updated) => {
      syncDraft(queryClient, updated);
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export interface UpdateBlockVariables {
  blockId: string;
  draftVersion: number;
  config: BlockConfig;
}

export function useUpdateBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ blockId, draftVersion, config }: UpdateBlockVariables) =>
      api.updateBlock(blockId, draftVersion, config),
    onSuccess: (updated) => {
      syncDraft(queryClient, updated);
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export interface DeleteBlockVariables {
  blockId: string;
  draftVersion: number;
}

export function useDeleteBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ blockId, draftVersion }: DeleteBlockVariables) =>
      api.deleteBlock(blockId, draftVersion),
    onSuccess: (updated) => {
      syncDraft(queryClient, updated);
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export interface ReorderBlocksVariables {
  draftVersion: number;
  blockIds: string[];
}

export function useReorderBlocks(experienceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ draftVersion, blockIds }: ReorderBlocksVariables) =>
      api.reorderBlocks(experienceId, draftVersion, blockIds),
    onSuccess: (updated) => {
      syncDraft(queryClient, updated);
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export function usePublishExperience(experienceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (draftVersion: number) => api.publishExperience(experienceId, draftVersion),
    onSuccess: (updated) => {
      syncDraft(queryClient, updated);
    },
    onError: (error) => {
      refreshAfterStaleDraft(queryClient, error);
    },
  });
}

export { isStaleDraftError };
