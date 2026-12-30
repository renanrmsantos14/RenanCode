import {
  HTML_RENDER_CITE_HEIGHT,
  htmlRenderCitation,
  htmlRenderCiteTop,
} from "@t3tools/client-runtime/html-render-citation";
import { insertComposerCitation, useComposerQuoteLocked } from "./Composer.tsx";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  HTML_RENDER_NATIVE_SELECTION_SCRIPT,
  readHtmlRenderSelection,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  type HtmlRenderReference,
  type HtmlRenderTheme,
} from "@t3tools/shared/htmlRender";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, useRootContext, View, type ViewRef } from "nitro-ui-renderer";

import { currentFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { refreshAssetUrl, useAssetUrlState, useNewSession } from "../../state/assets.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useUnadjustedBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { useTimelineEmbedWidth } from "./embedWidth.ts";
import { useHtmlRenderTheme } from "./htmlRenderTheme.ts";

const ROW_BOTTOM_MARGIN = 8;
const ACTION_ROW_HEIGHT = 32;
const FULL_SCREEN_GUTTER = 16;

const OVERFLOW_MESSAGE_TYPE = "t3-html-render-overflow";

// apps/mobile's HtmlRenderWebView: an inline frame reports whether its page overflows, and only
// then takes scroll gestures from the timeline.
const OVERFLOW_SCRIPT = `(function(){var last;function report(){var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,y=Math.max(d.scrollHeight,b?b.scrollHeight:0)>window.innerHeight+1,o=x+","+y;if(o===last)return;last=o;window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y}));}report();if(window.ResizeObserver){var r=new ResizeObserver(report);r.observe(document.documentElement);if(document.body)r.observe(document.body);}window.addEventListener("resize",report);})();true;`;

type Overflow = { readonly x: boolean; readonly y: boolean };

const NO_OVERFLOW: Overflow = { x: false, y: false };

function parseMessage(data: string): unknown {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  return message;
}

function readOverflowMessage(message: unknown): Overflow | null {
  return typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === OVERFLOW_MESSAGE_TYPE &&
    "x" in message &&
    typeof message.x === "boolean" &&
    "y" in message &&
    typeof message.y === "boolean"
    ? { x: message.x, y: message.y }
    : null;
}

function htmlRenderResource(attachmentId: string, title: string) {
  return {
    _tag: "attachment",
    attachmentId,
    fileName: htmlRenderFileName(title),
    mimeType: "text/html",
    disposition: "inline",
  } as const;
}

/**
 * An agent's HTML render: only its own document may load in the top frame, and links it opens go
 * to Safari. Theme changes reach the loaded page as host-context messages.
 */
function HtmlRenderFrame(props: {
  readonly uri: string;
  readonly onCite?: ((text: string) => boolean) | undefined;
  readonly nested: boolean;
  readonly onLoad: () => void;
  readonly onLoadError?: () => void;
}) {
  const m = useMessages();
  const colors = useTheme();
  const [selected, setSelected] = useState("");
  const { top } = useSafeArea("top");
  const bottomInset = useUnadjustedBottomInset();
  const [citeTop, setCiteTop] = useState(8);
  const container = useRef<ViewRef>(null);
  const root = useRootContext();
  const theme = useHtmlRenderTheme();
  const [initialTheme] = useState(theme);
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  const crashes = useRef(0);
  const post = useRef<PostToPage | null>(null);
  const shownTheme = useRef<HtmlRenderTheme | null>(null);
  useEffect(() => {
    if (shownTheme.current === null || shownTheme.current === theme) return;
    shownTheme.current = theme;
    post.current?.(htmlRenderThemeMessage(theme));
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
  return (
    <View
      ref={container}
      layout={
        props.nested
          ? { flex: 1 }
          : {
              flex: 1,
              paddingLeft: FULL_SCREEN_GUTTER,
              paddingRight: FULL_SCREEN_GUTTER,
              paddingBottom: bottomInset,
            }
      }
      style={props.nested ? undefined : { background: theme.variables["--background"] }}
    >
      <WebView
        key={generation}
        source={{ url: props.uri + htmlRenderThemeFragment(initialTheme) }}
        layout={{ flex: 1 }}
        opensLinksExternally
        nested={props.nested}
        scrollEnabled={!props.nested || overflow.x || overflow.y}
        injectedScript={(props.nested ? OVERFLOW_SCRIPT : "") + HTML_RENDER_NATIVE_SELECTION_SCRIPT}
        onAttach={(send) => {
          post.current = send;
          return () => {
            if (post.current === send) post.current = null;
          };
        }}
        onLoadEnd={() => {
          setLoaded(true);
          props.onLoad();
          shownTheme.current = theme;
          if (theme !== initialTheme) post.current?.(htmlRenderThemeMessage(theme));
        }}
        onLoadError={() => props.onLoadError?.()}
        onTerminate={restart}
        onMessage={(data) => {
          const message = parseMessage(data);
          const selection = readHtmlRenderSelection(message);
          if (selection !== undefined) setSelected(selection?.text ?? "");
          if (selection && props.nested && container.current) {
            const frame = container.current.getFrameInWindow();
            const screen = root.view.getFrameInWindow();
            setCiteTop(
              htmlRenderCiteTop({
                selection,
                frame: { top: frame.y, height: frame.height },
                screen: { top: screen.y, height: screen.height },
              }),
            );
          }
          const next = props.nested ? readOverflowMessage(message) : null;
          if (next !== null) setOverflow(next);
        }}
      />
      {props.onCite && selected ? (
        <Pressable
          layout={{
            position: "absolute",
            top: props.nested ? citeTop : top + 8,
            right: 12,
            padding: 10,
            minHeight: HTML_RENDER_CITE_HEIGHT,
            justifyContent: "center",
          }}
          style={{ background: colors.card, cornerRadius: 10 }}
          onPress={() => {
            if (selected.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
              alert(
                m(msg("Quote is too long")),
                m(
                  msg`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString(currentFormattingLocale()) }} characters to cite.`,
                ),
              );
              return;
            }
            if (props.onCite?.(selected)) setSelected("");
          }}
        >
          <Text color={colors.foreground}>
            {m(msg({ context: "verb, quote selected text" })`Cite`)}
          </Text>
        </Pressable>
      ) : null}
      {loaded ? null : (
        <View
          layout={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ActivityIndicator />
        </View>
      )}
    </View>
  );
}

/** A page's URL while it can be shown. A failed load is tried once more by itself. */
function useHtmlRenderPage(environmentId: EnvironmentId, resource: AssetResource) {
  const asset = useAssetUrlState(environmentId, resource);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const loaded = useRef(false);
  const handleLoadError = () => {
    if (retried.current) {
      setFailed(true);
      return;
    }
    retried.current = true;
    void refreshAssetUrl(environmentId, resource).then((next) => {
      loaded.current = false;
      setFailed(next === null);
      if (next === null) return;
      if (next !== uri) setUri(next);
      else setAttempt((value) => value + 1);
    });
  };
  const reload = () => {
    retried.current = false;
    setFailed(false);
    if (uri === null) {
      void refreshAssetUrl(environmentId, resource).then((next) => next !== null && setUri(next));
    }
  };
  return {
    uri: failed ? null : uri,
    key: `${uri}:${attempt}`,
    failed: failed || (uri === null && asset._tag === "Failure"),
    handleLoad: () => {
      loaded.current = true;
    },
    handleLoadError,
    /** Loads a page again that failed or has not finished. */
    handleNewSession: () => {
      if (uri === null || (loaded.current && !failed)) return;
      retried.current = false;
      handleLoadError();
    },
    reload,
  };
}

/** Mounted only for a page that failed: a thread can show many that need not follow the connection. */
function NewSessionListener(props: {
  readonly environmentId: EnvironmentId;
  readonly onSession: () => void;
}) {
  useNewSession(props.environmentId, props.onSession);
  return null;
}

function PageUnavailable(props: { readonly onReload: () => void }) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Pressable
      onPress={props.onReload}
      layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}
    >
      <Text fontSize={14} color={theme.muted}>
        {m(msg("Page unavailable"))}
      </Text>
    </Pressable>
  );
}

/** apps/mobile's ThreadHtmlRender: the page at its measured height, with a full-screen button. */
export function TimelineHtmlRender(props: {
  readonly citeItemId: TurnItemId | undefined;
  readonly canQuote: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly render: HtmlRenderReference;
}) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const width = useTimelineEmbedWidth();
  const { attachmentId, title } = props.render;
  const height = htmlRenderFrameHeight(props.render, width);
  const resource = htmlRenderResource(attachmentId, title);
  const page = useHtmlRenderPage(props.environmentId, resource);
  const openInBrowser = () => {
    void refreshAssetUrl(props.environmentId, resource).then((next) => {
      if (next !== null) void t3Platform().openURL(next);
    });
  };
  const openFullScreen = () =>
    navigation.navigate("HtmlRender", {
      environmentId: props.environmentId,
      threadId: props.threadId,
      ...(props.citeItemId ? { citeItemId: props.citeItemId } : {}),
      attachmentId,
      title,
    });
  return (
    <View layout={{ paddingLeft: 16, paddingRight: 16, marginBottom: ROW_BOTTOM_MARGIN }}>
      <View
        layout={{ height, borderWidth: 1, overflow: "hidden" }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 12 }}
      >
        {page.uri !== null ? (
          <HtmlRenderFrame
            key={page.key}
            uri={page.uri}
            onCite={
              props.citeItemId && props.canQuote
                ? (text) =>
                    insertComposerCitation(
                      props,
                      htmlRenderCitation(props, props.citeItemId!, text),
                    )
                : undefined
            }
            nested
            onLoad={page.handleLoad}
            onLoadError={page.handleLoadError}
          />
        ) : page.failed ? (
          <View
            layout={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
              gap: 6,
            }}
          >
            <NewSessionListener
              environmentId={props.environmentId}
              onSession={page.handleNewSession}
            />
            <Icon name="exclamationmark.triangle" size={18} color={theme.muted} />
            <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
              {m(msg`Unable to load ${{ title }}`)}
            </Text>
            <Text fontSize={12} color={theme.muted}>
              {m(msg("The link may have expired or the environment is offline."))}
            </Text>
            <Pressable
              onPress={page.reload}
              layout={{
                marginTop: 6,
                height: 28,
                paddingLeft: 10,
                paddingRight: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                borderWidth: 1,
              }}
              style={{ borderColor: theme.border, cornerRadius: 8 }}
            >
              <Icon name="arrow.clockwise" size={12} color={theme.foreground} />
              <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                {m(msg("Try again"))}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View layout={{ flex: 1, padding: 16, gap: 10 }}>
            <View
              layout={{ height: 12, width: "40%" }}
              style={{ background: theme.subtle, cornerRadius: 4 }}
            />
            <View
              layout={{ height: 8, width: "70%" }}
              style={{ background: theme.subtle, cornerRadius: 4 }}
            />
            <View
              layout={{ flex: 1, marginTop: 6 }}
              style={{ background: theme.subtle, cornerRadius: 8 }}
            />
          </View>
        )}
      </View>
      <View
        layout={{ height: ACTION_ROW_HEIGHT, flexDirection: "row", alignItems: "center", gap: 6 }}
      >
        <Icon name="chevron.left.forwardslash.chevron.right" size={12} color={theme.muted} />
        <Text fontSize={12} color={theme.muted} numberOfLines={1} layout={{ flex: 1 }}>
          {title}
        </Text>
        {page.uri !== null ? (
          <>
            <CaptionAction
              icon="arrow.up.right"
              label={m(msg("New tab"))}
              onPress={openInBrowser}
            />
            <CaptionAction
              icon="arrow.up.left.and.arrow.down.right"
              label={m(msg("Full screen"))}
              onPress={openFullScreen}
            />
          </>
        ) : null}
      </View>
    </View>
  );
}

function CaptionAction(props: {
  readonly icon: string;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityTitle={props.label}
      layout={{
        height: 28,
        paddingLeft: 8,
        paddingRight: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
      }}
      style={{ cornerRadius: 6 }}
    >
      <Icon name={props.icon} size={12} color={theme.muted} />
      <Text fontSize={12} fontWeight="medium" color={theme.muted}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** A render full screen, as apps/mobile's attachment screen shows one. */
export function HtmlRenderScreen() {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const theme = useTheme();
  const params = useRoute().params as DetailRoutes["HtmlRender"];
  const locked = useComposerQuoteLocked(params);
  const resource = htmlRenderResource(params.attachmentId, params.title);
  const page = useHtmlRenderPage(params.environmentId, resource);
  // Android sets no time limit, so a load over a connection that went silent never fails.
  useNewSession(params.environmentId, page.handleNewSession);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {page.uri !== null ? (
        <HtmlRenderFrame
          key={page.key}
          uri={page.uri}
          onCite={
            params.citeItemId && !locked
              ? (text) => {
                  const inserted = insertComposerCitation(
                    params,
                    htmlRenderCitation(params, params.citeItemId!, text),
                  );
                  if (inserted) navigation.goBack();
                  return inserted;
                }
              : undefined
          }
          nested={false}
          onLoad={page.handleLoad}
          onLoadError={page.handleLoadError}
        />
      ) : page.failed ? (
        <PageUnavailable onReload={page.reload} />
      ) : (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator />
        </View>
      )}
    </View>
  );
}
