/** What the alerts code needs from the phone's notifications; implemented in push.native.ts and push.ts (web). */
export interface PushToken {
  token: string;
  platform: 'ios' | 'android';
  deviceName: string | null;
}

export interface PushPlatform {
  /** null when notifications can work here, else why not (in words for the shop) */
  unavailable(): string | null;
  /** asks permission and returns this phone's push token */
  token(): Promise<PushToken>;
  /** called with the notification's data when someone taps a notification (also one that opened the app) */
  onTap(cb: (data: Record<string, unknown>) => void): () => void;
}
