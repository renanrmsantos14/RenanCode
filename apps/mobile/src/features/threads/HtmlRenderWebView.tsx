import * as Haptics from "expo-haptics";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  htmlVariantLetter,
  htmlVariantsFrameHeight,
  readHtmlRenderImageRequest,
  type HtmlRenderReference,
  type HtmlRenderTheme,
  type HtmlVariantChoice,
  type HtmlVariantReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Platform,
  Pressable,
  ScrollView,
  View,
  type ColorValue,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type ViewInstance,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useBarOverlap } from "../../components/ui/useBarInset";
import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { AppText as Text } from "../../components/ui/AppText";
import { PressScale } from "../../components/ui/PressScale";
import { htmlVariantChoiceText } from "../../lib/htmlVariantChoice";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { mobileHtmlRenderTheme } from "../../lib/htmlRenderTheme";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 32;
const FULL_SCREEN_GUTTER = 16;
const VARIANTS_HEADER_HEIGHT = 40;
const VARIANTS_COLLAPSED_HEIGHT = 56;

export function htmlRenderRowHeight(frameHeight: number) {
  return ACTION_ROW_HEIGHT + frameHeight + ROW_BOTTOM_MARGIN;
}

export function htmlVariantsRowHeight(frameHeight: number) {
  return htmlRenderRowHeight(frameHeight) + VARIANTS_HEADER_HEIGHT;
}

export function htmlVariantsCollapsedRowHeight() {
  return VARIANTS_COLLAPSED_HEIGHT + ROW_BOTTOM_MARGIN;
}

export function useHtmlRenderTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive } =
    useAppearancePreferences();
  return mobileHtmlRenderTheme({
    themeId,
    appearance: themeAppearance,
    variables: themeVariables,
    systemColors: systemColorsActive,
    platform: Platform.OS,
  });
}

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme) {
  view?.injectJavaScript(
    `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, "*"); true;`,
  );
}

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

const OVERFLOW_SCRIPT = `(function(){var last;function report(){var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,h=Math.max(d.scrollHeight,b?b.scrollHeight:0),y=h>window.innerHeight+1,o=x+","+(y&&h);if(o===last)return;last=o;window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y,height:h}));}report();if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);})();true;`;

type Overflow = { readonly x: boolean; readonly y: boolean };

const NO_OVERFLOW: Overflow = { x: false, y: false };

function readOverflowMessage(message: unknown): (Overflow & { readonly height: number }) | null {
  return typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === OVERFLOW_MESSAGE_TYPE &&
    "x" in message &&
    typeof message.x === "boolean" &&
    "y" in message &&
    typeof message.y === "boolean" &&
    "height" in message &&
    typeof message.height === "number"
    ? { x: message.x, y: message.y, height: message.height }
    : null;
}

function parseMessage(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function imagePreviewSource(message: unknown): FilePreviewSource | null {
  const request = readHtmlRenderImageRequest(message);
  if (request === undefined) return null;
  const gallery = request.images.map((image) => ({
    kind: "image" as const,
    uri: image.src,
    name: image.name,
  }));
  const selected = gallery[request.index];
  return selected ? { ...selected, gallery } : null;
}

const withoutFragment = (url: string) => url.split("#", 1)[0];

export function HtmlRenderWebView(props: {
  readonly uri: string;
  readonly title: string;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly nested: boolean;
  /** The page's full height, sent while a nested frame is too short for it. */
  readonly onOverflowHeight?: ((height: number) => void) | undefined;
  readonly onLoad?: () => void;
  readonly onLoadError?: () => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [selected, setSelected] = useState("");
  const barOverlap = useBarOverlap();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewInstance>(null);
  const theme = useHtmlRenderTheme();
  const openLink = useOpenPullRequest();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const webView = useRef<WebView<object>>(null);
  const crashes = useRef(0);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  const source = { uri: props.uri + htmlRenderThemeFragment(initialTheme) };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts theme changes into the already loaded WebView
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    postTheme(webView.current, theme);
  }, [theme]);
  const restart = () => {
    crashes.current += 1;
    if (crashes.current > 1) {
      props.onLoadError?.();
      return;
    }
    setSelected("");
    shownTheme.current = null;
    setLoaded(false);
    setOverflow(NO_OVERFLOW);
    setGeneration((value) => value + 1);
  };
  const cutLoad = useCutWebViewLoad(() => props.onLoadError?.());
  const scrollable = !props.nested || overflow.x || overflow.y;
  return (
    <View
      ref={container}
      collapsable={false}
      style={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              backgroundColor: theme.variables["--background"],
            }
      }
    >
      <WebView<object>
        key={generation}
        ref={webView}
        source={source}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        allowsInlineMediaPlayback
        contentInsetAdjustmentBehavior={props.nested ? "never" : "automatic"}
        bounces={!props.nested}
        showsVerticalScrollIndicator={!props.nested}
        showsHorizontalScrollIndicator={!props.nested}
        scrollEnabled={scrollable}
        decelerationRate={webViewDecelerationRate}
        // Android's patched WebView always keeps horizontal drags. Only pages
        // with vertical overflow hold vertical drags until they reach an edge.
        nestedScrollEnabled={props.nested && overflow.y}
        overScrollMode={props.nested ? "never" : "always"}
        // iOS asks about subframes too, and the default list cancels srcdoc iframes.
        originWhitelist={["http://*", "https://*", "about:srcdoc"]}
        onShouldStartLoadWithRequest={(request) =>
          request.isTopFrame === false ||
          withoutFragment(request.url) === withoutFragment(props.uri)
        }
        onOpenWindow={(event) => {
          const url = event.nativeEvent.targetUrl;
          if (/^https?:/i.test(url)) void openLink(url);
        }}
        onLoadStart={cutLoad.handleLoadStart}
        onLoadProgress={cutLoad.handleLoadProgress}
        onLoad={(event) => void (event.nativeEvent.loading || props.onLoad?.())}
        onLoadEnd={() => {
          cutLoad.handleLoadEnd();
          setLoaded(true);
          shownTheme.current = theme;
          if (theme !== initialTheme) postTheme(webView.current, theme);
        }}
        onError={props.onLoadError}
        onHttpError={props.onLoadError}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        injectedJavaScript={
          (props.nested ? OVERFLOW_SCRIPT : "") +
          HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT +
          HTML_RENDER_NATIVE_SELECTION_SCRIPT
        }
        onMessage={(event: WebViewMessageEvent) => {
          const message = parseMessage(event.nativeEvent.data);
          const image = imagePreviewSource(message);
          if (image !== null) {
            setPreview(image);
            return;
          }
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested) {
            container.current?.measureInWindow((_x, top, _width, height) =>
              setCiteTop(
                htmlRenderCiteTop({
                  selection,
                  frame: { top, height },
                  screen: { top: 0, height: Dimensions.get("window").height },
                }),
              ),
            );
          }
          const next = props.nested ? readOverflowMessage(message) : null;
          if (next === null) return;
          if (next.x !== overflow.x || next.y !== overflow.y) setOverflow({ x: next.x, y: next.y });
          if (next.y) props.onOverflowHeight?.(next.height);
        }}
      />
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
      {props.onCite && selected ? (
        <Pressable
          accessibilityRole="button"
          className="absolute right-3 justify-center rounded-lg bg-card px-4 py-2"
          style={{
            top: props.nested ? citeTop : barOverlap + 8,
            minHeight: HTML_RENDER_CITE_HEIGHT,
          }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              Dialog.alert(
                gt`Quote is too long`,
                gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(locale) }} characters to cite.`,
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, quote selected text",
          })`Cite`}</Text>
        </Pressable>
      ) : null}
      {loaded ? null : (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

export function ThreadHtmlRender(props: {
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly citeItemId: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
  readonly frameWidth: number;
  readonly height?: number;
  readonly iconColor: ColorValue;
  /** Makes the frame a preview: a tap anywhere on it runs this, and the page takes no touches. */
  readonly onPress?: () => void;
  /** Drops the border and caption for a gallery page, which takes touches only when interactive. */
  readonly galleryPage?: {
    readonly interactive: boolean;
    readonly onOverflowHeight: (height: number) => void;
  };
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { attachmentId, title } = props.render;
  const height = props.height ?? htmlRenderFrameHeight(props.render, props.frameWidth);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  const refresh = () => refreshAssetUrl(props.environmentId, resource).catch(() => null);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refresh().then((next) => {
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) void refresh().then((next) => next !== null && setUri(next));
  };

  const ready = uri !== null && !failed;
  const openFullScreen = () => {
    if (props.onPress) {
      props.onPress();
      return;
    }
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      attachmentId,
      name: fileName,
      mimeType: "text/html",
      sizeBytes: "0",
      htmlRender: "1",
      ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
    });
  };
  // The page's URL is signed and expires, so the browser gets a fresh one.
  const openInBrowser = () =>
    void refresh().then((next) =>
      next === null ? false : tryOpenExternalUrl(next, "file-preview"),
    );
  const { galleryPage } = props;
  const takesTouches = galleryPage ? galleryPage.interactive : props.onPress === undefined;
  return (
    <View style={{ marginBottom: galleryPage ? 0 : ROW_BOTTOM_MARGIN }}>
      <View
        style={{ height }}
        className={
          galleryPage
            ? "overflow-hidden"
            : "overflow-hidden rounded-xl border border-border/70 bg-card"
        }
      >
        {ready ? (
          <>
            <View className="flex-1" pointerEvents={takesTouches ? "auto" : "none"}>
              <HtmlRenderWebView
                key={`${uri}:${attempt}`}
                uri={uri}
                title={title}
                onCite={props.onCite}
                nested
                onOverflowHeight={galleryPage?.onOverflowHeight}
                onLoadError={handleLoadError}
              />
            </View>
            {props.onPress ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Open ${{ title }}`}
                className="absolute inset-0"
                onPress={props.onPress}
              />
            ) : null}
          </>
        ) : failed || asset._tag === "Failure" ? (
          <View className="flex-1 items-center justify-center gap-2 px-6">
            {failed ? (
              <NewSessionListener
                environmentId={props.environmentId}
                onSession={() => {
                  retried.current = false;
                  handleLoadError();
                }}
              />
            ) : null}
            <SymbolView
              name="exclamationmark.triangle"
              size={18}
              tintColor={props.iconColor}
              type="monochrome"
            />
            <Text className="text-center text-sm font-medium text-foreground">
              <T>
                Unable to load <Var>{title}</Var>
              </T>
            </Text>
            <Text className="text-center text-xs text-foreground-muted">
              <T>The link may have expired or the environment is offline.</T>
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reload ${{ title }}`}
              hitSlop={8}
              className="mt-1 flex-row items-center gap-1.5 rounded-lg border border-border px-3 py-1.5"
              onPress={reload}
            >
              <SymbolView
                name="arrow.clockwise"
                size={12}
                tintColor={props.iconColor}
                type="monochrome"
              />
              <Text className="text-xs font-medium text-foreground">
                <T>Try again</T>
              </Text>
            </Pressable>
          </View>
        ) : (
          // Static on purpose: a spinner or pulse repaints every frame while the page loads.
          <View accessibilityLabel={gt`Loading ${{ title }}`} className="flex-1 gap-3 p-4">
            <View className="h-3 w-1/3 rounded-full bg-subtle" />
            <View className="h-2 w-2/3 rounded-full bg-subtle" />
            <View className="flex-1 flex-row gap-3">
              <View className="flex-1 rounded-lg bg-subtle" />
              <View className="flex-1 rounded-lg bg-subtle" />
            </View>
          </View>
        )}
      </View>
      {galleryPage ? null : (
        <View style={{ height: ACTION_ROW_HEIGHT }} className="flex-row items-center gap-1.5 pl-1">
          <SymbolView
            name="chevron.left.forwardslash.chevron.right"
            size={12}
            tintColor={props.iconColor}
            type="monochrome"
          />
          <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
            {title}
          </Text>
          {ready ? (
            <>
              <CaptionButton
                accessibilityLabel={gt`Open ${{ title }} in the browser`}
                icon="arrow.up.right"
                iconColor={props.iconColor}
                onPress={openInBrowser}
              >
                <T>New tab</T>
              </CaptionButton>
              <CaptionButton
                accessibilityLabel={gt`Open ${{ title }}`}
                icon="arrow.up.left.and.arrow.down.right"
                iconColor={props.iconColor}
                onPress={openFullScreen}
              >
                <T>Full screen</T>
              </CaptionButton>
            </>
          ) : null}
        </View>
      )}
    </View>
  );
}

function CaptionButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly iconColor: ColorValue;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      hitSlop={6}
      className="flex-row items-center gap-1 rounded-md px-2 py-1"
      onPress={props.onPress}
    >
      <SymbolView name={props.icon} size={12} tintColor={props.iconColor} type="monochrome" />
      <Text className="text-xs text-foreground-muted">{props.children}</Text>
    </Pressable>
  );
}

function VariantStepButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly iconColor: ColorValue;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
      className={`h-8 w-8 items-center justify-center active:opacity-60 ${props.disabled ? "opacity-30" : ""}`}
      onPress={props.onPress}
    >
      <SymbolView name={props.icon} size={14} tintColor={props.iconColor} type="monochrome" />
    </Pressable>
  );
}

export function ThreadHtmlVariants(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly variants: ReadonlyArray<HtmlVariantReference>;
  readonly frameWidth: number;
  readonly iconColor: ColorValue;
  readonly choice: { readonly index: number; readonly note: string } | null;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onFollow?: (choice: HtmlVariantChoice) => void;
  readonly onOpen: (index: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const scroll = useRef<ScrollViewInstance>(null);
  const [active, setActive] = useState(0);
  const height = htmlVariantsFrameHeight(props.variants, props.frameWidth);
  const activeVariant = props.variants[active];
  const summarized = props.choice === null ? undefined : props.variants[props.choice.index];
  const show = (index: number) => {
    void Haptics.selectionAsync().catch(() => undefined);
    setActive(index);
    scroll.current?.scrollTo({ x: index * props.frameWidth, animated: true });
  };
  const handleScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setActive(Math.round(event.nativeEvent.contentOffset.x / props.frameWidth));
  };

  if (props.choice !== null && summarized !== undefined && !props.expanded) {
    return (
      <View
        className="flex-row items-center gap-3 rounded-lg border border-border/60 bg-card px-3"
        style={{
          height: VARIANTS_COLLAPSED_HEIGHT,
          marginBottom: ROW_BOTTOM_MARGIN,
          width: props.frameWidth,
        }}
      >
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-sm font-medium text-foreground">
            <T>
              You chose <Var>{htmlVariantLetter(props.choice.index)}</Var> ·{" "}
              <Var>{summarized.label}</Var>
            </T>
          </Text>
          {props.choice.note === "" ? null : (
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {props.choice.note}
            </Text>
          )}
        </View>
        <PressScale
          accessibilityRole="button"
          hitSlop={8}
          className="rounded-full border border-border/60 px-3 py-1"
          onPress={props.onToggleExpanded}
        >
          <Text className="text-xs font-medium text-foreground">
            <T>Show all</T>
          </Text>
        </PressScale>
      </View>
    );
  }

  return (
    <View>
      <View
        className="flex-row items-center gap-2"
        style={{ height: VARIANTS_HEADER_HEIGHT, width: props.frameWidth }}
      >
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="min-w-0 flex-1 text-sm font-medium text-foreground"
        >
          {activeVariant ? `${htmlVariantLetter(active)} · ${activeVariant.label}` : null}
        </Text>
        <VariantStepButton
          accessibilityLabel={gt`Previous option`}
          icon="chevron.left"
          iconColor={props.iconColor}
          disabled={active === 0}
          onPress={() => show(active - 1)}
        />
        <Text className="text-xs tabular-nums text-foreground-muted">
          {`${active + 1}/${props.variants.length}`}
        </Text>
        <VariantStepButton
          accessibilityLabel={gt`Next option`}
          icon="chevron.right"
          iconColor={props.iconColor}
          disabled={active >= props.variants.length - 1}
          onPress={() => show(active + 1)}
        />
        {props.onFollow && activeVariant ? (
          <PressScale
            accessibilityRole="button"
            hitSlop={8}
            className="rounded-full bg-foreground px-3 py-1.5"
            onPress={() => {
              void Haptics.selectionAsync().catch(() => undefined);
              props.onFollow?.({
                index: active,
                label: activeVariant.label,
                text: htmlVariantChoiceText(active, activeVariant.label, m),
              });
            }}
          >
            <Text className="text-xs font-medium text-background">
              {gt`Choose ${{ letter: htmlVariantLetter(active) }}`}
            </Text>
          </PressScale>
        ) : null}
      </View>
      <ScrollView
        ref={scroll}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={handleScrollEnd}
        // A new width moves every page, so the pager has to follow the one the header names.
        onContentSizeChange={() =>
          scroll.current?.scrollTo({ x: active * props.frameWidth, animated: false })
        }
        style={{ width: props.frameWidth }}
      >
        {props.variants.map((variant, index) => (
          <View key={variant.attachmentId} style={{ width: props.frameWidth }}>
            <ThreadHtmlRender
              citeItemId={undefined}
              environmentId={props.environmentId}
              threadId={props.threadId}
              render={variant}
              frameWidth={props.frameWidth}
              height={height}
              iconColor={props.iconColor}
              onPress={() => props.onOpen(index)}
            />
          </View>
        ))}
      </ScrollView>
      {props.choice === null ? null : (
        <View className="mb-2 self-end">
          <PressScale
            accessibilityRole="button"
            hitSlop={8}
            className="rounded-full border border-border/60 px-3 py-1"
            onPress={props.onToggleExpanded}
          >
            <Text className="text-xs font-medium text-foreground">
              <T>Collapse</T>
            </Text>
          </PressScale>
        </View>
      )}
    </View>
  );
}
