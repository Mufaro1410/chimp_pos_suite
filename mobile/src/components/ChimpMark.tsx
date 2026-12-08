/** The ChimpPOS chimp (same drawing as brand/mark.svg). */
import Svg, { Circle, Ellipse, G, Path } from 'react-native-svg';

const FUR = '#4a2c1d', FACE = '#f2cfa5', EAR = '#e3b487', BROW = '#dca777', INK = '#2b1a10';

export function ChimpMark({ size = 96, eyesOpen = 1 }: { size?: number; /** 1 open … 0.1 shut, for blinking */ eyesOpen?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 512 512" accessibilityLabel="ChimpPOS">
      <Circle cx={100} cy={262} r={64} fill={FUR} />
      <Circle cx={412} cy={262} r={64} fill={FUR} />
      <Circle cx={108} cy={264} r={32} fill={EAR} />
      <Circle cx={404} cy={264} r={32} fill={EAR} />
      <Ellipse cx={256} cy={262} rx={160} ry={168} fill={FUR} />
      <Path d="M226 104 q30 -34 60 0 q-14 -8 -30 4 q-14 -12 -30 -4z" fill={FUR} />
      <G fill={FACE}>
        <Circle cx={204} cy={236} r={66} />
        <Circle cx={308} cy={236} r={66} />
        <Ellipse cx={256} cy={336} rx={120} ry={86} />
      </G>
      <Path d="M156 214 q48 -40 100 -4 q52 -36 100 4" fill="none" stroke={BROW} strokeWidth={18} strokeLinecap="round" />
      <G fill={INK}>
        <Ellipse cx={210} cy={246} rx={19} ry={19 * eyesOpen} />
        <Ellipse cx={302} cy={246} rx={19} ry={19 * eyesOpen} />
        <Ellipse cx={240} cy={312} rx={9} ry={7} />
        <Ellipse cx={272} cy={312} rx={9} ry={7} />
      </G>
      {eyesOpen > 0.6 && (
        <G fill="#fff">
          <Circle cx={216} cy={239} r={6} />
          <Circle cx={308} cy={239} r={6} />
        </G>
      )}
      <Path d="M196 352 q60 48 120 0" fill="none" stroke={INK} strokeWidth={11} strokeLinecap="round" />
    </Svg>
  );
}
