import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  htmlRenderFitHeight,
  htmlVariantLetter,
  type HtmlVariantChoice,
  type HtmlVariantReference,
} from "@t3tools/shared/htmlRender";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import {
  Modal,
  ScrollView,
  type ScrollViewInstance,
  useWindowDimensions,
  View,
  type ColorValue,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { htmlVariantChoiceText } from "../../lib/htmlVariantChoice";
import { ThreadHtmlRender } from "./HtmlRenderWebView";
import { HtmlVariantSelector } from "./HtmlVariantSelector";

/** A page sized in viewport units grows with its frame, so following it has to end. */
const MAX_PAGE_GROWTHS = 3;
const SELECTOR_GUTTER = 16;

function GalleryPage(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly variant: HtmlVariantReference;
  readonly width: number;
  readonly minHeight: number;
  readonly interactive: boolean;
  readonly iconColor: ColorValue;
}) {
  const [content, setContent] = useState({ height: 0, growths: 0 });
  const height = Math.max(
    props.minHeight,
    content.height || htmlRenderFitHeight(props.variant, props.width),
  );
  return (
    <ScrollView style={{ width: props.width }} nestedScrollEnabled>
      <ThreadHtmlRender
        citeItemId={undefined}
        environmentId={props.environmentId}
        threadId={props.threadId}
        render={props.variant}
        frameWidth={props.width}
        height={height}
        iconColor={props.iconColor}
        galleryPage={{
          interactive: props.interactive,
          onOverflowHeight: (next) =>
            setContent((current) =>
              next <= height || current.growths >= MAX_PAGE_GROWTHS
                ? current
                : {
                    height: htmlRenderFitHeight(props.variant, props.width, next),
                    growths: current.growths + 1,
                  },
            ),
        }}
      />
    </ScrollView>
  );
}

/**
 * Full-screen mockup variants, one per page. Android's WebView keeps every horizontal drag, so the
 * pages take no touches and the pager swipes, until Interact hands the touches to the page.
 */
export function HtmlVariantsGallery(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly variants: ReadonlyArray<HtmlVariantReference>;
  readonly initialIndex: number;
  readonly iconColor: ColorValue;
  readonly onChoose?: ((choice: HtmlVariantChoice) => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const pager = useRef<ScrollViewInstance>(null);
  // The page a tapped letter is still scrolling to. The pages passed on the way are not selections.
  const target = useRef<number | null>(null);
  const [active, setActive] = useState(props.initialIndex);
  // Where the pager mounts. It stays put while swiping: a new offset would move the pager mid-drag.
  const [origin, setOrigin] = useState({ width, index: props.initialIndex });
  if (origin.width !== width) setOrigin({ width, index: active });
  const [interactive, setInteractive] = useState(false);
  const [pageHeight, setPageHeight] = useState(0);
  const variant = props.variants[active];
  if (variant === undefined) return null;
  const letter = htmlVariantLetter(active);
  return (
    <Modal
      animationType="slide"
      onRequestClose={props.onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View
        className="flex-1 bg-screen"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <SheetHeader
          presentation="inline"
          title={`${letter} · ${variant.label}`}
          onClose={props.onClose}
        />
        <View className="pb-3" style={{ paddingHorizontal: SELECTOR_GUTTER }}>
          <HtmlVariantSelector
            variants={props.variants}
            active={active}
            width={width - 2 * SELECTOR_GUTTER}
            onSelect={(index) => {
              void Haptics.selectionAsync().catch(() => undefined);
              target.current = index;
              setActive(index);
              pager.current?.scrollTo({
                x: index * width,
                animated: Math.abs(index - active) === 1,
              });
            }}
          />
        </View>
        <View
          className="flex-1"
          onLayout={(event) => setPageHeight(event.nativeEvent.layout.height)}
        >
          {pageHeight === 0 ? null : (
            <ScrollView
              // A rotation changes the page width, which would leave the pager between two pages.
              key={width}
              ref={pager}
              horizontal
              pagingEnabled
              scrollEnabled={!interactive}
              showsHorizontalScrollIndicator={false}
              contentOffset={{ x: origin.index * width, y: 0 }}
              scrollEventThrottle={16}
              onScrollBeginDrag={() => {
                target.current = null;
              }}
              onScroll={(event) => {
                const index = Math.round(event.nativeEvent.contentOffset.x / width);
                if (target.current !== null && index !== target.current) return;
                target.current = null;
                if (index === active || props.variants[index] === undefined) return;
                void Haptics.selectionAsync().catch(() => undefined);
                setActive(index);
              }}
            >
              {props.variants.map((entry, index) =>
                Math.abs(index - active) <= 1 ? (
                  <GalleryPage
                    key={entry.attachmentId}
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                    variant={entry}
                    width={width}
                    minHeight={pageHeight}
                    interactive={interactive}
                    iconColor={props.iconColor}
                  />
                ) : (
                  <View key={entry.attachmentId} style={{ width }} />
                ),
              )}
            </ScrollView>
          )}
        </View>
        <View className="flex-row gap-3 border-t border-border-subtle px-4 py-3">
          <View className="min-w-0 flex-1">
            <Button
              fullWidth
              label={
                interactive
                  ? gt({ context: "button, back to swiping between mockups" })`Swipe`
                  : gt({ context: "button, lets taps reach the mockup" })`Interact`
              }
              onPress={() => setInteractive(!interactive)}
            />
          </View>
          {props.onChoose ? (
            <View className="min-w-0 flex-1">
              <Button
                fullWidth
                tone="primary"
                label={gt`Choose ${{ letter }}`}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => undefined);
                  props.onClose();
                  props.onChoose?.({
                    index: active,
                    label: variant.label,
                    text: htmlVariantChoiceText(active, variant.label, m),
                  });
                }}
              />
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}
