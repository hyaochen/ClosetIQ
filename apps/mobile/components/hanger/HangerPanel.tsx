import { useState } from 'react';
import { View, ActivityIndicator, Pressable } from 'react-native';
import { useColors } from '@/lib/theme';
import { showAlert, showConfirm } from '@/lib/alert';
import { fullImage, type ImageLike } from '@/lib/images';
import { useHanger, useHangerStatus, generateHanger, discardHanger, rejectHangerCandidates, HANGER_CATEGORIES } from '@/lib/hanger';
import { Button, Txt, SectionHeader } from '@/components/ui';
import { HangerPicker } from './HangerPicker';

/** 衣物詳細頁的衣架圖區塊（針對目前看的那張照片）。 */
export function HangerPanel({ image, category }: { image: ImageLike & { id: string }; category: string }) {
  const c = useColors();
  const status = useHangerStatus();
  const hanger = useHanger(image.id);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);

  const h = hanger.data?.image;
  const enabled = !!status.data?.enabled && HANGER_CATEGORIES.includes(category);
  if (!h || (!enabled && !h.hangerPath && !h.hangerCandidates.length)) return null;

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
  const generate = () => {
    setChoosing(false);
    act(() => generateHanger(image.id), '無法產生衣架圖');
  };
  const discard = async () => {
    if (!(await showConfirm('移除衣架圖', '要移除這張照片的衣架圖與候選圖嗎？原本的照片不受影響。'))) return;
    setChoosing(false);
    act(() => discardHanger(image.id), '移除失敗');
  };

  const pending = h.hangerStatus === 'PENDING';
  const showPicker = !pending && h.hangerCandidates.length > 0 && (h.hangerStatus === 'READY' || choosing || (h.hangerStatus === 'FAILED' && !h.hangerPath));
  const link = (label: string, onPress: () => void) => (
    <Pressable onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityLabel={label} style={{ minHeight: 44, justifyContent: 'center', opacity: busy ? 0.5 : 1 }}>
      <Txt size={12} style={{ textDecorationLine: 'underline' }}>{label}</Txt>
    </Pressable>
  );

  return (
    <View style={{ marginTop: 18 }}>
      <SectionHeader title="衣架圖" />
      {pending ? (
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 56 }} accessibilityLiveRegion="polite">
          <ActivityIndicator color={c.ink} />
          <Txt size={13} style={{ flex: 1, lineHeight: 20 }}>產生中，約需一分鐘。可以先離開這一頁。</Txt>
        </View>
      ) : null}
      {h.hangerStatus === 'FAILED' && h.hangerError ? (
        <Txt size={13} tone="accent" style={{ marginTop: 8, lineHeight: 20 }}>{h.hangerError}</Txt>
      ) : null}

      {showPicker ? (
        <View style={{ marginTop: 10 }}>
          <HangerPicker imageId={image.id} candidates={h.hangerCandidates} referencePath={fullImage(image).path} selectedPath={h.hangerPath} />
        </View>
      ) : null}

      {!pending && !h.hangerPath && !h.hangerCandidates.length ? (
        <View style={{ marginTop: 10, gap: 6 }}>
          {enabled ? <Button label={h.hangerStatus === 'FAILED' ? '再試一次' : '產生衣架圖'} icon="sparkles-outline" variant="outline" loading={busy} onPress={generate} /> : null}
          <Txt size={11} tone="mute" style={{ lineHeight: 17 }}>用 AI 把這件衣服畫成掛在衣架上的示意圖，一次產生兩張讓你挑。試穿仍使用原本的去背圖。</Txt>
        </View>
      ) : null}

      {!pending && (h.hangerPath || h.hangerCandidates.length > 0) ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 18, marginTop: 4 }}>
          {h.hangerStatus === 'DONE' && h.hangerCandidates.length > 0 ? link(choosing ? '收起候選圖' : '換另一張', () => setChoosing(!choosing)) : null}
          {h.hangerPath && h.hangerStatus === 'READY' ? link('兩張都不要', () => act(() => rejectHangerCandidates(image.id), '移除失敗')) : null}
          {enabled ? link('重新產生', generate) : null}
          {link(h.hangerPath ? '移除衣架圖' : '都不要', discard)}
        </View>
      ) : null}
    </View>
  );
}
