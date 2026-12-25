import type { AuthClientPresentationMetadata } from "@t3tools/contracts/auth";
import * as Device from "expo-device";
import { Platform } from "react-native";

export function authClientMetadata(appVersion?: string): AuthClientPresentationMetadata {
  const osMajorVersion = Number.parseInt(Device.osVersion?.split(".")[0] ?? "", 10);
  const deviceModel = Device.modelName?.trim();
  // iOS 16+ reports only "iPhone"/"iPad" here without a special entitlement; the model says more.
  const deviceName = Device.deviceName?.trim();
  const namedDevice =
    deviceName && deviceName !== "iPhone" && deviceName !== "iPad" ? deviceName : undefined;

  return {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
    label: "RenanCode Mobile",
    deviceType:
      Device.deviceType === Device.DeviceType.TABLET
        ? "tablet"
        : Device.deviceType === Device.DeviceType.PHONE
          ? "mobile"
          : "unknown",
    ...(Platform.OS === "ios" ? { os: "iOS" } : Platform.OS === "android" ? { os: "Android" } : {}),
    ...(Number.isFinite(osMajorVersion) && osMajorVersion > 0 ? { osMajorVersion } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    ...(namedDevice ? { deviceName: namedDevice } : {}),
    surface: "mobile",
    ...(appVersion ? { appVersion } : {}),
  };
}
