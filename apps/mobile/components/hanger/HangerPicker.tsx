import { useState } from 'react';
import { View, Pressable } from 'react-native';
import { Image } from 'expo-image';
import { useColors } from '@/lib/theme';
import { imageUrl } from '@/lib/images';
import { showAlert } from '@/lib/alert';
import { selectHanger, type HangerCandidate } from '@/lib/hanger';
import { Button, Txt } from '@/components/ui';
import { AiTag } from './AiTag';

/** 兩張候選並排挑選，下方放原圖對照。 */
export function HangerPicker({
  imageId,
  candidates,
  referencePath,
  selectedPath,
}: {
  imageId: string;
  candidates: HangerCandidate[];
  referencePath: string | null;
  selectedPath?: string | null;
}) {
  const c = useColors();
  const [busy, setBusy] = useState<number | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);

  const pick = async (index: number) => {
    setBusy(index);
    try {
      await selectHanger(imageId, index);
    } catch (e: any) {
      showAlert('選擇失敗', e.message);
    } finally {
      setBusy(null);
    }
  };

  const frame = (path: string, label: string, ai: boolean) => (
    <Pressable
      onPress={() => setZoom(zoom === path ? null : path)}
      accessibilityRole="button"
      accessibilityLabel={`${label}，點一下放大`}
      style={{ borderWidth: 1, borderColor: c.ink, backgroundColor: c.tile, aspectRatio: 4 / 5 }}
    >
      <Image source={{ uri: imageUrl(path) }} style={{ width: '100%', height: '100%' }} contentFit="contain" />
      {ai ? <AiTag style={{ position: 'absolute', left: 6, top: 6 }} /> : null}
    </Pressable>
  );

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {candidates.map((cand, i) => (
          <View key={cand.path} style={{ flex: 1, gap: 6 }}>
            {frame(cand.path, `候選 ${i + 1}`, true)}
            <Button
              label={selectedPath === cand.path ? '目前使用' : `選第 ${i + 1} 張`}
              variant={selectedPath === cand.path ? 'primary' : 'outline'}
              height={44}
              loading={busy === i}
              disabled={busy !== null && busy !== i}
              onPress={() => pick(i)}
            />
          </View>
        ))}
      </View>
      {referencePath ? (
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}>{frame(referencePath, '原圖', false)}</View>
          <View style={{ flex: 1 }}>
            <Txt size={12} style={{ fontWeight: '500' }}>原圖（對照）</Txt>
            <Txt size={11} tone="mute" style={{ lineHeight: 17, marginTop: 2 }}>
              AI 示意圖可能改變顏色、版型與細節，請對照後再選。點圖可放大。
            </Txt>
          </View>
        </View>
      ) : null}
      {zoom ? (
        <Pressable onPress={() => setZoom(null)} accessibilityRole="button" accessibilityLabel="關閉放大">
          <View style={{ borderWidth: 1, borderColor: c.ink, backgroundColor: c.tile, aspectRatio: 4 / 5 }}>
            <Image source={{ uri: imageUrl(zoom) }} style={{ width: '100%', height: '100%' }} contentFit="contain" />
            {zoom !== referencePath ? <AiTag style={{ position: 'absolute', left: 6, top: 6 }} /> : null}
          </View>
          <Txt size={11} tone="mute" style={{ marginTop: 4 }}>點圖收合</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}
