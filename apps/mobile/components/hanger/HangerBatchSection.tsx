import { useEffect, useRef, useState } from 'react';
import { View, Pressable } from 'react-native';
import { router } from 'expo-router';
import { useColors } from '@/lib/theme';
import { showAlert } from '@/lib/alert';
import { invalidateWardrobe } from '@/lib/queries';
import { useHangerBatch, startHangerBatch, cancelHangerBatch, rejectHangerCandidates } from '@/lib/hanger';
import { Button, Txt, Serif, Numeral, BarMeter, SectionHeader } from '@/components/ui';
import { HangerPicker } from './HangerPicker';

const BATCH = 200;
const SHOWN = 5;

/** 整理舊照片頁的衣架圖區塊：批次只產生候選，逐件由使用者挑。 */
export function HangerBatchSection() {
  const c = useColors();
  const { data } = useHangerBatch();
  const [busy, setBusy] = useState(false);
  const job = data?.job ?? null;
  const running = !!job?.running;

  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) invalidateWardrobe(); // 批次中可能順便做了去背
    wasRunning.current = running;
  }, [running]);

  if (!data || (!data.enabled && !data.reviewTotal && !running)) return null;

  const act = async (fn: () => Promise<void>, failTitle: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      showAlert(failTitle, e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ marginTop: 34 }}>
      <SectionHeader title="批次產生衣架圖" />
      <Txt size={13} tone="mute" style={{ lineHeight: 21, marginTop: 8 }}>
        用 AI 幫衣櫃裡的上衣、外套、下身、洋裝畫出掛在衣架上的示意圖。批次只產生候選，每一件都由你挑選後衣櫃才會換成衣架圖。批次會先替還沒去背的衣服去背，所以衣櫃小圖會先變成去背圖。
      </Txt>

      <View style={{ marginTop: 14, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.ink, paddingVertical: 10, flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <Numeral size={44}>{String(data.remaining)}</Numeral>
        <Txt size={13} tone="mute">件還沒有衣架圖</Txt>
      </View>

      {running && job ? (
        <View style={{ marginTop: 14 }} accessibilityLiveRegion="polite">
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
            <Txt size={13}>{job.cancelled ? '正在停止（做完目前這件）' : '產生中'}</Txt>
            <Numeral size={18}>{`${job.done} / ${job.total}`}</Numeral>
          </View>
          <BarMeter ratio={job.total ? job.done / job.total : 0} height={8} />
          <Txt size={12} tone="mute" style={{ marginTop: 8 }}>每件約一分鐘。可以離開這一頁，伺服器會繼續做。</Txt>
        </View>
      ) : job ? (
        <Txt size={13} style={{ marginTop: 14, lineHeight: 21 }}>
          {job.stopped ? `已中止：${job.stopped}。` : job.cancelled ? '已停止。' : '這一輪完成。'}
          {` 處理 ${job.done} 件`}
          {job.failed > 0 ? `，其中 ${job.failed} 件失敗` : ''}
          {'。'}
        </Txt>
      ) : null}

      {data.enabled || running ? (
        <View style={{ marginTop: 16 }}>
          {running ? (
            <Button label="取消產生" variant="outline" loading={busy} disabled={!!job?.cancelled} onPress={() => act(cancelHangerBatch, '取消失敗')} />
          ) : (
            <Button label="批次產生候選圖" icon="sparkles-outline" loading={busy} disabled={data.remaining === 0} onPress={() => act(() => startHangerBatch(BATCH), '無法開始')} />
          )}
        </View>
      ) : null}

      {data.reviewTotal > 0 ? (
        <View style={{ marginTop: 26 }}>
          <Serif size={18}>{`等你挑選 ${data.reviewTotal} 件`}</Serif>
          {data.review.slice(0, SHOWN).map((r) => (
            <View key={r.id} style={{ marginTop: 16, borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 8 }}>
              <Pressable onPress={() => router.push(`/item/${r.itemId}`)} accessibilityRole="button" style={{ minHeight: 32, justifyContent: 'center' }}>
                <Serif size={15} medium numberOfLines={1}>{r.name}</Serif>
              </Pressable>
              <HangerPicker imageId={r.id} candidates={r.hangerCandidates} referencePath={r.referencePath} selectedPath={r.hangerPath} />
              <Pressable onPress={() => act(() => rejectHangerCandidates(r.id), '移除失敗')} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
                <Txt size={12} style={{ textDecorationLine: 'underline' }}>{r.hangerPath ? '兩張都不要（保留目前的衣架圖）' : '兩張都不要'}</Txt>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
