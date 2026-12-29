import { htmlVariantLetter, type HtmlVariantReference } from "@t3tools/shared/htmlRender";
import { useEffect, useRef } from "react";
import { ScrollView, View, type ScrollViewInstance } from "react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";

const MIN_SEGMENT_WIDTH = 48;

/** One segment per mockup letter, filling `width`. More letters than fit scroll sideways. */
export function HtmlVariantSelector(props: {
  readonly variants: ReadonlyArray<HtmlVariantReference>;
  readonly active: number;
  readonly width: number;
  readonly onSelect: (index: number) => void;
}) {
  const { active, width } = props;
  const scroll = useRef<ScrollViewInstance>(null);
  const contentWidth = Math.max(width, props.variants.length * MIN_SEGMENT_WIDTH);
  const scrolls = contentWidth > width;
  const segmentWidth = contentWidth / props.variants.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- swiping the pager can select a letter outside the visible strip
  useEffect(() => {
    if (!scrolls) return;
    const centered = (active + 0.5) * segmentWidth - width / 2;
    scroll.current?.scrollTo({ x: Math.max(0, Math.min(centered, contentWidth - width)) });
  }, [active, contentWidth, scrolls, segmentWidth, width]);

  const control = (
    <SegmentedControl
      role="tab"
      options={props.variants.map((variant, index) => ({
        value: index,
        label: htmlVariantLetter(index),
        accessibilityLabel: `${htmlVariantLetter(index)} · ${variant.label}`,
      }))}
      selected={active}
      onSelect={(index) => {
        if (index !== active) props.onSelect(index);
      }}
    />
  );
  if (!scrolls) return <View style={{ width }}>{control}</View>;
  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ width, flexGrow: 0 }}
    >
      <View style={{ width: contentWidth }}>{control}</View>
    </ScrollView>
  );
}
