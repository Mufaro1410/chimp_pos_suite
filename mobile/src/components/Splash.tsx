/**
 * Start-up splash. The phone's native splash (app.config.js: chimp on blue) hands over to this one,
 * which draws the same chimp in the same place and animates it: a pop, a nod, a blink, the name,
 * then it fades away to show the app.
 */
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet, Text, View } from 'react-native';
import { ChimpMark } from './ChimpMark';

export const BRAND_BLUE = '#1d6fdc';
// splash-icon.png draws the chimp 600 wide in 1024, shown 200 wide by the native splash
const MARK = Math.round((200 * 600) / 1024) + 2;

let held = false;
/** Call once at start-up so the native splash stays until this one is on screen. */
export function holdNativeSplash() {
  if (held) return;
  held = true;
  SplashScreen.preventAutoHideAsync().catch(() => undefined);
}

const skipAnimation = () =>
  // browser tests run the web build: no splash to wait for
  Platform.OS === 'web' && typeof navigator !== 'undefined' && (navigator as Navigator & { webdriver?: boolean }).webdriver === true;

export function Splash({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const pop = useRef(new Animated.Value(0)).current;
  const nod = useRef(new Animated.Value(0)).current;
  const word = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const [eyes, setEyes] = useState(1);
  const [played, setPlayed] = useState(false);
  const quick = useRef(skipAnimation()).current;

  useEffect(() => {
    if (quick) { setPlayed(true); return; }
    let reduce = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((r) => { reduce = r; }).catch(() => undefined);
    const native = Platform.OS !== 'web';
    Animated.sequence([
      Animated.timing(pop, { toValue: 1, duration: 420, easing: Easing.out(Easing.back(2.2)), useNativeDriver: native }),
      Animated.parallel([
        Animated.timing(word, { toValue: 1, duration: 320, easing: Easing.out(Easing.quad), useNativeDriver: native }),
        Animated.sequence([
          Animated.timing(nod, { toValue: -1, duration: 220, easing: Easing.inOut(Easing.quad), useNativeDriver: native }),
          Animated.timing(nod, { toValue: 1, duration: 300, easing: Easing.inOut(Easing.quad), useNativeDriver: native }),
          Animated.timing(nod, { toValue: 0, duration: 220, easing: Easing.inOut(Easing.quad), useNativeDriver: native }),
        ]),
      ]),
    ]).start(() => setPlayed(true));
    const blink = setTimeout(() => { setEyes(0.1); setTimeout(() => setEyes(1), 140); }, 900);
    if (reduce) setPlayed(true);
    return () => clearTimeout(blink);
  }, [pop, nod, word, quick]);

  useEffect(() => {
    if (!played || !ready) return;
    if (quick) { onDone(); return; }
    Animated.timing(fade, { toValue: 0, duration: 320, useNativeDriver: Platform.OS !== 'web' }).start(() => onDone());
  }, [played, ready, fade, onDone, quick]);

  if (quick && played && ready) return null;
  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [1, 1.25] });
  const rotate = nod.interpolate({ inputRange: [-1, 1], outputRange: ['-7deg', '6deg'] });
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, st.wrap, { opacity: fade }]}
      pointerEvents={played && ready ? 'none' : 'auto'}
      onLayout={() => { SplashScreen.hideAsync().catch(() => undefined); }}
      testID="splash"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={{ transform: [{ scale }, { rotate }] }}>
        <ChimpMark size={MARK} eyesOpen={eyes} />
      </Animated.View>
      <Animated.View style={[st.under, { opacity: word, transform: [{ translateY: word.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
        <Text style={st.word}>ChimpPOS</Text>
      </Animated.View>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  wrap: { backgroundColor: BRAND_BLUE, alignItems: 'center', justifyContent: 'center', zIndex: 1000, elevation: 1000 },
  under: { position: 'absolute', top: '50%', marginTop: MARK * 0.85 },
  word: { color: '#fff', fontSize: 26, fontWeight: '700', letterSpacing: 0.3 },
});
