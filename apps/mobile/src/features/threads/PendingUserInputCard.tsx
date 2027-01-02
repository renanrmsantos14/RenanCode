import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { Button } from "../../components/ui/Button";
import { ChoiceMark } from "./ChoiceMark";
import { QuestionAttachments } from "./QuestionAttachments";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  markdownFieldsDirection,
  markdownProseDirection,
  textDirection,
  type TextDirection,
} from "@t3tools/shared/textDirection";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListSection } from "../../components/ui/ListSection";
import { PressScale } from "../../components/ui/PressScale";
import { cn } from "../../lib/cn";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { appAtomRegistry } from "../../state/atom-registry";
import { useLiveThreadLinkLabels } from "./useLiveThreadLinkLabels";
import { serverEnvironment } from "../../state/server";
import {
  derivePendingUserInputProgress,
  isPendingUserInputOptionSelected,
  resolvePendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { PendingUserInput } from "@t3tools/client-runtime/work-log/thread-feed";
import { deriveQuestionTextMaxHeight } from "./pendingUserInputLayout";

/** A request to show one question; each new object is a new request. */
export interface QuestionJump {
  readonly questionId: string;
}

interface PendingUserInputBodyProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  /** The most room the card around the questions may take. */
  readonly maxHeight: DerivedValue<number>;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly answers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  /** What to do about a question nobody can answer any more. */
  readonly staleNote?: string;
  /** False where a header above the questions already says whose they are. */
  readonly showHeaders?: boolean;
  /** Absent where a header above the questions already offers it. */
  readonly onDismiss?: () => Promise<unknown>;
}

export interface PendingUserInputCardProps extends PendingUserInputBodyProps {
  readonly jump: QuestionJump | null;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: () => void;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
}

const AUTO_ADVANCE_DELAY_MS = 180;
const QUESTION_SWITCH_DURATION_MS = 160;

function proseDirectionStyle(text: string, setDirection: TextDirection | undefined) {
  const direction = textDirection(text);
  return {
    ...(direction ? { direction, writingDirection: direction } : null),
    textAlign: (direction === "rtl") === (setDirection === "rtl") ? "left" : "right",
  } as const;
}

export function QuestionText(props: {
  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly setDirection: TextDirection | undefined;
  readonly preserveSoftBreaks?: boolean;
}) {
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.markdown, props.environmentId);
  const navigation = useNavigation();
  const openPullRequest = useOpenPullRequest();
  const openLink = (href: string) => {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") {
      void openPullRequest(href);
      return;
    }
    const path = resolveFileLinkPath(
      props.workspaceRoot,
      link.path,
      appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory,
    );
    if (path === null) return;
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(
        projectPanelPath(resolveWorkspaceRelativeFilePath(props.workspaceRoot, path) ?? path),
      ),
      ...(link.line ? { line: String(link.line) } : {}),
    });
  };
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={styles.nativeTextStyle}
      writingDirection={markdownProseDirection(markdown)}
      // Android's renderer aligns relative to each paragraph's direction.
      textAlign={
        Platform.OS === "android" ? undefined : props.setDirection === "rtl" ? "right" : "left"
      }
      onLinkPress={openLink}
      preserveSoftBreaks={props.preserveSoftBreaks}
    />
  );
}

function QuestionLayout(props: {
  readonly text: ReactNode;
  readonly cardMaxHeight: DerivedValue<number>;
  readonly footerHeight: SharedValue<number>;
  readonly hasNext: boolean;
  readonly children: ReactNode;
}) {
  const { cardMaxHeight, footerHeight, hasNext } = props;
  const answersHeight = useSharedValue(0);
  const textStyle = useAnimatedStyle(() => ({
    maxHeight: deriveQuestionTextMaxHeight({
      cardMaxHeight: cardMaxHeight.value,
      footerHeight: footerHeight.value,
      answersHeight: answersHeight.value,
      hasNext,
    }),
  }));
  return (
    <View className="gap-2 pt-1">
      <Animated.ScrollView
        bounces={false}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        style={[{ flexGrow: 0 }, textStyle]}
      >
        {props.text}
      </Animated.ScrollView>
      <View
        className="gap-2"
        onLayout={(event) => answersHeight.set(event.nativeEvent.layout.height)}
      >
        {props.children}
      </View>
    </View>
  );
}

/** Shows one question at a time; the bar above a collapsed card names the same one. */
function useQuestionPager(
  props: Pick<PendingUserInputBodyProps, "pendingUserInput" | "drafts">,
  jump: QuestionJump | null,
) {
  const questions = props.pendingUserInput.questions;
  const questionCount = questions.length;
  const [requestedIndex, setRequestedIndex] = useState(0);
  const [handledJump, setHandledJump] = useState(jump);
  if (jump !== handledJump) {
    setHandledJump(jump);
    const index = questions.findIndex((question) => question.id === jump?.questionId);
    if (index >= 0) setRequestedIndex(index);
  }
  const autoAdvanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearAutoAdvance = () => {
    if (autoAdvanceTimer.current !== null) {
      clearTimeout(autoAdvanceTimer.current);
      autoAdvanceTimer.current = null;
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending auto-advance timer on unmount
  useEffect(
    () => () => {
      if (autoAdvanceTimer.current !== null) clearTimeout(autoAdvanceTimer.current);
    },
    [],
  );
  const progress = derivePendingUserInputProgress(questions, props.drafts, requestedIndex);
  const activeQuestion = questions[progress.questionIndex];
  const questionIndex = progress.questionIndex;
  const goToQuestion = (index: number) => {
    clearAutoAdvance();
    setRequestedIndex(index);
  };
  const counter = questionCount > 1 ? `${questionIndex + 1}/${questionCount}` : null;
  const firstUnansweredIndex = questions.findIndex(
    (question) => resolvePendingUserInputAnswer(question, props.drafts[question.id]) === null,
  );
  return {
    questions,
    questionCount,
    progress,
    activeQuestion,
    questionIndex,
    counter,
    firstUnansweredIndex,
    goToQuestion,
    /** Lets the picked option show before the next question replaces it. */
    advanceSoon: () => {
      clearAutoAdvance();
      autoAdvanceTimer.current = setTimeout(() => {
        autoAdvanceTimer.current = null;
        setRequestedIndex(questionIndex + 1);
      }, AUTO_ADVANCE_DELAY_MS);
    },
  };
}

/** The questions with their options and answer boxes, and the buttons that send or dismiss them. */
export function PendingUserInputBody(props: PendingUserInputBodyProps) {
  return <QuestionPages {...props} pager={useQuestionPager(props, null)} />;
}

function QuestionPages(
  props: PendingUserInputBodyProps & {
    readonly pager: ReturnType<typeof useQuestionPager>;
    readonly leading?: ReactNode;
    readonly trailing?: ReactNode;
  },
) {
  const gt = useGT();
  const {
    questions,
    questionCount,
    progress,
    activeQuestion,
    questionIndex,
    counter,
    firstUnansweredIndex,
    goToQuestion,
  } = props.pager;
  const showHeader =
    props.showHeaders !== false &&
    activeQuestion !== undefined &&
    activeQuestion.header.trim() !== "" &&
    activeQuestion.header.trim() !== activeQuestion.question.trim();
  const footerHeight = useSharedValue(0);
  const canRespond = props.pendingUserInput.responseCapability !== "not_resumable";
  const isResponding = props.respondingUserInputId === props.pendingUserInput.requestId;
  const responseDisabled = !canRespond || isResponding;
  const setDirection = markdownFieldsDirection(
    questions.flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
    ]),
  );

  const handleSelectOption = (question: ThreadUserInputQuestion, value: string) => {
    void Haptics.selectionAsync().catch(() => undefined);
    props.onSelectOption(props.pendingUserInput.requestId, question, value);
    if (!question.multiSelect && !progress.isLastQuestion) {
      props.pager.advanceSoon();
    }
  };
  const submitButton = (
    <Button
      label={questionCount === 1 ? gt`Submit answer` : gt`Submit answers`}
      fullWidth
      tone={props.answers ? "primary" : "secondary"}
      disabled={!props.canOperateThread || responseDisabled || props.answers === null}
      onPress={() => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
          () => undefined,
        );
        void props.onSubmit();
      }}
    />
  );
  return (
    <>
      <ScrollView
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5 pb-1"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
      >
        {!canRespond ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted">
            {props.staleNote ??
              gt`The provider process for this request is no longer available. Interrupt or restart the run to continue.`}
          </Text>
        ) : null}
        {activeQuestion ? (
          <Animated.View
            key={activeQuestion.id}
            entering={FadeIn.duration(QUESTION_SWITCH_DURATION_MS)}
            className="gap-2 pt-1"
          >
            <QuestionLayout
              cardMaxHeight={props.maxHeight}
              footerHeight={footerHeight}
              hasNext={false}
              text={
                <QuestionText
                  markdown={activeQuestion.question}
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  workspaceRoot={props.workspaceRoot}
                  setDirection={setDirection}
                  preserveSoftBreaks
                />
              }
            >
              {showHeader || counter ? (
                <Text
                  textRole="footnote"
                  className="font-t3-medium text-foreground-secondary"
                  style={proseDirectionStyle(activeQuestion.header, setDirection)}
                >
                  {showHeader ? activeQuestion.header : null}
                  {showHeader && counter ? " · " : null}
                  {counter}
                </Text>
              ) : null}
              {activeQuestion.multiSelect ? (
                <Text textRole="footnote" className="text-foreground-secondary">
                  <T>Select all that apply</T>
                </Text>
              ) : null}
              <ListSection>
                {activeQuestion.options.map((option, index) => {
                  const optionValue = option.value ?? option.label.trim();
                  const selected = isPendingUserInputOptionSelected(
                    activeQuestion,
                    progress.activeDraft,
                    optionValue,
                  );
                  const description =
                    option.description !== option.label ? option.description : undefined;
                  return (
                    <View
                      key={optionValue}
                      className={index > 0 ? "border-t border-border-subtle" : undefined}
                    >
                      <PressScale
                        accessibilityRole={activeQuestion.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: responseDisabled }}
                        disabled={responseDisabled}
                        className={cn(
                          "min-h-14 flex-row items-center gap-3 px-4 py-3",
                          responseDisabled && "opacity-45",
                        )}
                        onPress={() => handleSelectOption(activeQuestion, optionValue)}
                      >
                        <ChoiceMark multi={activeQuestion.multiSelect} selected={selected} />
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            textRole="body"
                            style={proseDirectionStyle(option.label, setDirection)}
                          >
                            {option.label}
                          </Text>
                          {description ? (
                            <Text
                              textRole="footnote"
                              className="text-foreground-secondary"
                              style={proseDirectionStyle(description, setDirection)}
                            >
                              {description}
                            </Text>
                          ) : null}
                        </View>
                      </PressScale>
                      {option.preview ? (
                        <View className="px-4 pb-3">
                          <QuestionText
                            markdown={option.preview}
                            environmentId={props.environmentId}
                            threadId={props.threadId}
                            workspaceRoot={props.workspaceRoot}
                            setDirection={setDirection}
                            preserveSoftBreaks
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </ListSection>
              {activeQuestion.allowCustomAnswer !== false ? (
                <QuestionAttachments
                  key={`${props.pendingUserInput.requestId}:${activeQuestion.id}`}
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  requestId={props.pendingUserInput.requestId}
                  question={activeQuestion}
                  questions={questions}
                  disabled={responseDisabled}
                  value={progress.customAnswer}
                  onChangeText={(value) =>
                    props.onChangeCustomAnswer(
                      props.pendingUserInput.requestId,
                      activeQuestion.id,
                      value,
                    )
                  }
                  onInputFocusChange={props.onInputFocusChange}
                />
              ) : null}
            </QuestionLayout>
          </Animated.View>
        ) : null}
      </ScrollView>
      <View
        className="gap-2.5"
        onLayout={(event) => footerHeight.set(event.nativeEvent.layout.height)}
      >
        {questionCount > 1 && progress.isLastQuestion && props.answers === null ? (
          firstUnansweredIndex >= 0 && firstUnansweredIndex !== questionIndex ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => goToQuestion(firstUnansweredIndex)}
              className="active:opacity-70"
            >
              <Text className="font-sans text-xs text-foreground-muted">
                <T>
                  Answer question <Var>{firstUnansweredIndex + 1}</Var> to submit
                </T>
              </Text>
            </Pressable>
          ) : null
        ) : null}
        <View className="flex-row items-center gap-3">
          {props.leading}
          {questionCount > 1 ? (
            <View className="min-w-0 flex-1">
              <Button
                label={gt`Back`}
                fullWidth
                tone="text"
                disabled={questionIndex === 0}
                onPress={() => goToQuestion(questionIndex - 1)}
              />
            </View>
          ) : null}
          <View className="min-w-0 flex-1">
            {questionCount > 1 && !progress.isLastQuestion ? (
              <Button
                label={gt`Next`}
                fullWidth
                tone={progress.canAdvance ? "primary" : "secondary"}
                disabled={responseDisabled || !progress.canAdvance}
                onPress={() => goToQuestion(questionIndex + 1)}
              />
            ) : (
              submitButton
            )}
          </View>
          {props.trailing}
        </View>
        {props.pendingUserInput.dismissible && props.onDismiss ? (
          <Button
            label={gt`Dismiss without answering`}
            tone="text"
            disabled={isResponding}
            onPress={() => void props.onDismiss?.()}
          />
        ) : null}
        {!props.canOperateThread ? (
          <Text className="font-sans text-xs text-foreground-tertiary">
            <T>This connection cannot submit answers.</T>
          </Text>
        ) : null}
      </View>
    </>
  );
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const pager = useQuestionPager(props, props.jump);
  const { activeQuestion, counter, questionCount, questionIndex } = pager;
  const barTitle = activeQuestion?.header.trim() || gt`Question`;

  const { cardCoverage, cardProgress, maxHeight } = props;
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = Platform.OS === "android" ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value,
      opacity:
        Platform.OS === "android"
          ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
          : 1,
      transform: [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({ height: maxHeight.value }));

  const stopButton = (compact: boolean) =>
    props.onStopThread ? (
      <ControlPill
        accessibilityLabel={gt({ context: "verb, stops the thread" })`Stop`}
        icon="stop.fill"
        iconNode={
          compact ? (
            <SymbolView name="stop.fill" size={13} tintColorClassName="accent-danger-foreground" />
          ) : undefined
        }
        variant="danger"
        className={compact ? "bg-transparent" : undefined}
        disabled={!props.canOperateThread}
        onPress={props.onStopThread}
      />
    ) : null;
  const bar = (
    <View
      onLayout={handleBarLayout}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center justify-center gap-2"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          counter && activeQuestion
            ? gt`Expand question ${{ index: questionIndex + 1 }} of ${{ count: questionCount }}, ${{ header: activeQuestion.header }}`
            : activeQuestion
              ? gt`Expand question, ${{ header: activeQuestion.header }}`
              : gt`Expand question`
        }
        onPress={props.onToggleCollapsed}
        className="min-h-[44px] shrink justify-center active:opacity-70"
      >
        <Chip
          glass
          colorScheme={colorScheme}
          label={counter ? `${barTitle} · ${counter}` : barTitle}
          trailingIcon="chevron.up"
        />
      </Pressable>
      {stopButton(true)}
    </View>
  );
  const card = (
    <Animated.View
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className="overflow-hidden gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
      style={cardAnimatedStyle}
    >
      <QuestionPages
        {...props}
        pager={pager}
        leading={
          <ControlPill
            accessibilityLabel={gt`Collapse question`}
            icon="chevron.down"
            onPress={props.onToggleCollapsed}
          />
        }
        trailing={stopButton(false)}
      />
    </Animated.View>
  );
  return (
    <Animated.View
      className="relative"
      style={Platform.OS === "android" ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        className="absolute inset-x-0 bottom-0 justify-end overflow-hidden"
        style={overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}
