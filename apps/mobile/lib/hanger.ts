import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { queryClient } from '@/lib/query-client';
import { invalidateWardrobe } from '@/lib/queries';

/** AI 衣架圖：只用於展示。試穿與拼貼畫布一律用去背圖。 */
export const HANGER_CATEGORIES = ['TOP', 'OUTERWEAR', 'BOTTOM', 'DRESS'];
const POLL_MS = 2500;

export type HangerCandidate = { path: string; thumbPath: string; seed: number; corrected: boolean };
export type HangerView = {
  id: string;
  hangerStatus: 'NONE' | 'PENDING' | 'READY' | 'DONE' | 'FAILED';
  hangerError: string | null;
  hangerCandidates: HangerCandidate[];
  hangerPath: string | null;
  hangerThumbPath: string | null;
  hangerShow: boolean;
};

export type HangerBatchJob = {
  total: number;
  done: number;
  failed: number;
  cancelled: boolean;
  running: boolean;
  stopped: string | null;
  startedAt: string;
};
export type HangerReviewItem = HangerView & { name: string; itemId: string; referencePath: string };
export type HangerBatchState = {
  enabled: boolean;
  job: HangerBatchJob | null;
  remaining: number;
  reviewTotal: number;
  review: HangerReviewItem[];
};

/** 服務沒開或不在名單時為 false，產生相關的入口就不顯示。 */
export function useHangerStatus() {
  return useQuery<{ enabled: boolean }>({
    queryKey: ['hanger-status'],
    queryFn: () => api('/api/hanger/status'),
    staleTime: 60_000,
    retry: false,
  });
}

/** 一張照片的衣架圖狀態；產生中才輪詢，結束時刷新衣櫃。 */
export function useHanger(imageId: string | null) {
  const query = useQuery<{ image: HangerView }>({
    queryKey: ['hanger', imageId],
    queryFn: () => api(`/api/images/${imageId}/hanger`),
    enabled: !!imageId,
    refetchInterval: (q) => (q.state.data?.image?.hangerStatus === 'PENDING' ? POLL_MS : false),
    staleTime: 0,
  });
  const status = query.data?.image?.hangerStatus;
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (previous.current === 'PENDING' && status !== 'PENDING') invalidateWardrobe(); // 可能順便做了去背
    previous.current = status;
  }, [status]);
  return query;
}

async function changed(imageId: string) {
  await queryClient.invalidateQueries({ queryKey: ['hanger', imageId] });
  queryClient.invalidateQueries({ queryKey: ['hanger-batch'] });
  invalidateWardrobe();
}

export async function generateHanger(imageId: string) {
  await api(`/api/images/${imageId}/hanger`, { method: 'POST' });
  await changed(imageId);
}

export async function selectHanger(imageId: string, index: number) {
  await api(`/api/images/${imageId}/hanger/selection`, { method: 'PUT', body: JSON.stringify({ index }) });
  await changed(imageId);
}

export async function showHanger(imageId: string, show: boolean) {
  await api(`/api/images/${imageId}/hanger`, { method: 'PATCH', body: JSON.stringify({ show }) });
  await changed(imageId);
}

/** 兩張都不要：有先前選定的圖就保留它。 */
export async function rejectHangerCandidates(imageId: string) {
  await api(`/api/images/${imageId}/hanger/candidates`, { method: 'DELETE' });
  await changed(imageId);
}

export async function discardHanger(imageId: string) {
  await api(`/api/images/${imageId}/hanger`, { method: 'DELETE' });
  await changed(imageId);
}

export function useHangerBatch() {
  return useQuery<HangerBatchState>({
    queryKey: ['hanger-batch'],
    queryFn: () => api('/api/hanger/batch'),
    refetchInterval: (q) => (q.state.data?.job?.running ? POLL_MS : false),
    staleTime: 0,
  });
}

export async function startHangerBatch(limit: number) {
  await api('/api/hanger/batch', { method: 'POST', body: JSON.stringify({ limit }) });
  await queryClient.invalidateQueries({ queryKey: ['hanger-batch'] });
}

export async function cancelHangerBatch() {
  await api('/api/hanger/batch/cancel', { method: 'POST' });
  await queryClient.invalidateQueries({ queryKey: ['hanger-batch'] });
}
