export interface PwaDeviceInfo {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
}

export function isIosPwaDevice(info: PwaDeviceInfo): boolean {
  return (
    /iPad|iPhone|iPod/.test(info.userAgent) ||
    (info.platform === "MacIntel" && info.maxTouchPoints > 1)
  );
}

export function isPwaStandalone(
  displayModeStandalone: boolean,
  navigatorStandalone: boolean
): boolean {
  return displayModeStandalone || navigatorStandalone;
}
