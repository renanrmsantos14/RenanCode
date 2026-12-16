import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import type { HomeTab } from "../../persistence/mobile-preferences";

export function HomeTabSwitch(props: {
  readonly selected: HomeTab;
  readonly onSelect: (tab: HomeTab) => void;
  readonly className: string;
}) {
  const gt = useGT();
  return (
    <View className={props.className}>
      <SegmentedControl
        size="compact"
        role="tab"
        options={[
          { value: "chat", label: gt({ context: "home tab, lightweight conversations" })`Chat` },
          { value: "code", label: gt({ context: "home tab, coding threads" })`Code` },
        ]}
        selected={props.selected}
        onSelect={props.onSelect}
      />
    </View>
  );
}
