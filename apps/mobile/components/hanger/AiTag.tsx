import { View, type ViewStyle } from 'react-native';
import { useColors } from '@/lib/theme';
import { Txt } from '@/components/ui/Text';

/** 衣架圖一律標示「AI 示意」；很小的縮圖只放得下「AI」。 */
export function AiTag({ compact, style }: { compact?: boolean; style?: ViewStyle }) {
  const c = useColors();
  return (
    <View
      style={[{ alignSelf: 'flex-start', backgroundColor: c.paper, borderWidth: 1, borderColor: c.ink, paddingHorizontal: compact ? 3 : 6 }, style]}
      accessibilityLabel="AI 示意圖"
    >
      <Txt size={compact ? 9 : 10} letterSpacing={0.8} style={{ lineHeight: compact ? 13 : 16 }}>
        {compact ? 'AI' : 'AI 示意'}
      </Txt>
    </View>
  );
}
