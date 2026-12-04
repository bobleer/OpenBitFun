import { effect, lifecycle, reduceMotion, signal, View } from "nsh";
import { OpenBitFunMark } from "./brand";
import { sizeToken, space, TextLabel, token, useAppearance } from "./appearance";

const densityStyles = {
  regular: { mark: 56, heading: "type.heading.welcome" },
  compact: { mark: 48, heading: "type.heading.display" },
  tiny: { mark: 36, heading: "type.flow.title" },
} as const;

/** The wordmark stays put while the adjacent phrase is typed and erased. */
export function WelcomeGreeting(props: {
  brand: string;
  phrases: readonly string[];
  stillPhrase: string;
  density: keyof typeof densityStyles;
}) {
  const appearance = useAppearance();
  const animatedPhrase = signal("");
  const cursorVisible = signal(true);
  const metric = () => densityStyles[props.density];
  const fontSize = () => {
    const base = sizeToken(`${metric().heading}.fontSize`);
    return appearance.scaleText?.(base) ?? base;
  };
  const leading = () => fontSize() * sizeToken(`${metric().heading}.lineHeight`);

  effect(() => {
    if (reduceMotion() || lifecycle() === "background") return;
    const phrases = props.phrases.map(phrase => Array.from(phrase)).filter(phrase => phrase.length);
    if (phrases.length === 0) return;
    let index = 0;
    let length = 0;
    let deleting = false;
    animatedPhrase.set("");
    cursorVisible.set(true);
    const blink = setInterval(() => cursorVisible.update(visible => !visible), 500);
    const tick = () => {
      const phrase = phrases[index];
      length += deleting ? -1 : 1;
      animatedPhrase.set(phrase.slice(0, length).join(""));
      if (!deleting && length === phrase.length) {
        deleting = true;
        timer = setTimeout(tick, 2200);
      } else if (deleting && length === 0) {
        deleting = false;
        index = (index + 1) % phrases.length;
        timer = setTimeout(tick, 450);
      } else {
        timer = setTimeout(tick, deleting ? 55 : 100);
      }
    };
    let timer = setTimeout(tick, 100);
    return () => { clearTimeout(timer); clearInterval(blink); };
  });

  const cell = { gridColumnStart: 1, gridRowStart: 1 } as const;
  return <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center",
    maxWidth: "100%", minWidth: 0, overflow: "hidden" }}>
    <OpenBitFunMark size={metric().mark} />
    <TextLabel heading={1} size={fontSize()} lineHeight={leading()} weight="600"
      style={{ marginLeft: space(2), numberOfLines: 1 }}>{props.brand}</TextLabel>
    <View accessibilityLabel={props.stillPhrase}
      style={{ display: "grid", minWidth: 0, flexShrink: 1 }}>
      <Each of={props.phrases}>
        {phrase => <View accessibilityElementsHidden style={{ ...cell, opacity: 0, paddingRight: fontSize() * 0.14 }}>
          <TextLabel size={fontSize()} lineHeight={leading()} style={{ numberOfLines: 1 }}>{phrase()}</TextLabel>
        </View>}
      </Each>
      <View accessibilityElementsHidden style={{ ...cell, flexDirection: "row", alignItems: "center" }}>
        <TextLabel size={fontSize()} lineHeight={leading()} style={{ numberOfLines: 1 }}>
          {reduceMotion() ? props.stillPhrase : animatedPhrase()}
        </TextLabel>
        <If when={!reduceMotion()}>
          <View style={{ width: fontSize() * 0.06, height: fontSize() * 0.85,
            marginLeft: fontSize() * 0.08, backgroundColor: token("color.content.primary"),
            opacity: cursorVisible() ? 1 : 0 }} />
        </If>
      </View>
    </View>
  </View>;
}
