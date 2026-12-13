import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";

/** The radio or checkbox drawn inside an option row. */
export function ChoiceMark(props: { readonly multi: boolean; readonly selected: boolean }) {
  return (
    <View
      className={cn(
        "h-5 w-5 items-center justify-center border",
        props.multi ? "rounded-md" : "rounded-full",
        props.selected ? "border-primary bg-primary" : "border-border",
      )}
    >
      {props.selected ? (
        props.multi ? (
          <SymbolView
            name="checkmark"
            size={11}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        ) : (
          <View className="h-2 w-2 rounded-full bg-primary-foreground" />
        )
      ) : null}
    </View>
  );
}
