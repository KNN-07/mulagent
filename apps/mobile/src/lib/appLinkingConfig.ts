import Constants from "expo-constants";

const extra = Constants.expoConfig?.extra;
export const hostedAppUrl = typeof extra?.hostedAppUrl === "string" ? extra.hostedAppUrl : null;

const scheme = Constants.expoConfig?.scheme;
export const appScheme = (Array.isArray(scheme) ? scheme[0] : scheme) ?? "mulagent";
