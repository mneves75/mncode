import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const MNCODE_BRAND_MARK_SOURCE =
  appVariant === "development"
    ? require("../../assets/mncode/development.png")
    : appVariant === "preview"
      ? require("../../assets/mncode/preview.png")
      : require("../../assets/mncode/production.png");
