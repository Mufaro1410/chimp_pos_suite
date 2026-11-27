/**
 * Full-screen camera barcode scanner. In "keep scanning" mode each code is handed to `onCode` and the
 * camera stays open, so a cashier can scan a basket item after item; an item held in view is added
 * once, and again only after it has been out of view for a moment. Codes can also be typed (damaged labels).
 */
import { CameraView, useCameraPermissions, type BarcodeType } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner, Button, C, Field, s } from '../ui';

export const PRODUCT_CODES: BarcodeType[] = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'code93', 'itf14', 'qr'];

export interface ScanFeedback {
  ok: boolean;
  message: string;
}

const SAME_CODE_PAUSE_MS = 1500;
const REPEAT_PAUSE_MS = 700;

export function Scanner({ title, hint, types = PRODUCT_CODES, keepScanning, repeatSameCode, onCode, onClose }: {
  title: string;
  hint: string;
  types?: BarcodeType[];
  /** stay open after a successful scan */
  keepScanning?: boolean;
  /** counting identical items one after another: accept the same code again after a shorter gap */
  repeatSameCode?: boolean;
  onCode: (code: string) => Promise<ScanFeedback>;
  onClose: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [typed, setTyped] = useState('');
  const [torch, setTorch] = useState(false);
  const busy = useRef(false);
  const last = useRef<{ code: string; at: number } | null>(null);

  async function handle(code: string) {
    const now = Date.now();
    // The same code seen again soon is the same item still in view: ignore it, and keep ignoring it
    // for as long as it stays in view. Scanning it again after it has been out of view adds another.
    if (last.current && last.current.code === code && now - last.current.at < (repeatSameCode ? REPEAT_PAUSE_MS : SAME_CODE_PAUSE_MS)) {
      last.current.at = now;
      return;
    }
    if (busy.current) return;
    busy.current = true;
    last.current = { code, at: now };
    try {
      const f = await onCode(code);
      setFeedback(f);
      if (Platform.OS !== 'web') {
        void Haptics.notificationAsync(f.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      }
      if (f.ok && !keepScanning) onClose();
    } finally {
      busy.current = false;
    }
  }

  const granted = permission?.granted;
  return (
    <SafeAreaView style={[s.screen, { backgroundColor: '#000' }]} edges={['top', 'bottom']}>
      <View style={st.top}>
        <Button small variant="secondary" title="Done" label="Close scanner" onPress={onClose} />
        <Text style={st.title} accessibilityRole="header">{title}</Text>
        {granted && Platform.OS !== 'web' ? <Button small title={torch ? 'Light off' : 'Light'} onPress={() => setTorch((t) => !t)} /> : <View style={{ width: 64 }} />}
      </View>

      <View style={st.cameraBox}>
        {!permission ? null : granted ? (
          <>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: types }}
              onBarcodeScanned={(r) => void handle(r.data)}
            />
            <View style={st.frame} pointerEvents="none" />
          </>
        ) : (
          <View style={[s.center, { gap: 12 }]}>
            <Text style={[s.text, { color: '#fff', textAlign: 'center' }]}>
              {permission.canAskAgain ? 'ChimpPOS needs the camera to scan barcodes.' : 'Camera access is off for ChimpPOS. Turn it on in the phone’s Settings, or type the code below.'}
            </Text>
            {permission.canAskAgain && <Button variant="primary" title="Allow camera" onPress={() => void requestPermission()} />}
          </View>
        )}
      </View>

      <View style={st.bottom}>
        {feedback ? <Banner tone={feedback.ok ? 'success' : 'danger'} testID="scan-feedback">{feedback.message}</Banner> : <Text style={[s.muted, { color: '#ccc' }]}>{hint}</Text>}
        <View style={s.row}>
          <View style={{ flex: 1 }}>
            <Field
              label="Or type the code"
              onDark
              value={typed}
              onChangeText={setTyped}
              autoCapitalize="none"
              keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
              returnKeyType="done"
              onSubmitEditing={() => { const c = typed.trim(); if (c) { last.current = null; setTyped(''); void handle(c); } }}
              style={{ backgroundColor: C.surface }}
            />
          </View>
          <Button title="Enter" label="Enter code" style={{ alignSelf: 'flex-end' }} disabled={!typed.trim()} onPress={() => { const c = typed.trim(); last.current = null; setTyped(''); void handle(c); }} />
        </View>
      </View>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12, gap: 8 },
  title: { color: '#fff', fontSize: 17, fontWeight: '700', flex: 1, textAlign: 'center' },
  cameraBox: { flex: 1, overflow: 'hidden', backgroundColor: '#111' },
  frame: { position: 'absolute', left: '12%', right: '12%', top: '30%', bottom: '30%', borderWidth: 3, borderColor: '#ffffffcc', borderRadius: 12 },
  bottom: { padding: 12, gap: 10, backgroundColor: '#000' },
});
