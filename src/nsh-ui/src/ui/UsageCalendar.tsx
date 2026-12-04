import { computed, Scroll, signal, Text, View } from "nsh";
import { Cell, Plot } from "nsh/base/plot";
import { monthShortLabel, weekdayShortLabels } from "../format";
import { palette, radii, space, textStyle } from "../theme";
import type { UsageActivityCell, UsageActivityView } from "../usageActivity";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const cellSize = space.lg;
const rowPitch = space.xl + space.xs;
const chartHeight = (weekdays.length - 1) * rowPitch + cellSize;

export function usageCalendarColors(): string[] {
  const p = palette();
  return [p.border, p.accentSoft, p.accentBorder, p.accentHover, p.accent];
}

/** Displays the host's activity cells in their original rows and week columns. */
export function UsageCalendar(props: {
  activity: UsageActivityView;
  label: string;
  onHoverDay?: (day: UsageActivityCell | null) => void;
}) {
  const width = signal(0);
  const weekCount = () => Math.max(1, props.activity.weekCount);
  const weekPitch = () => {
    const viewport = width();
    return viewport ? Math.min(rowPitch, Math.max(space.lg, viewport / weekCount())) : rowPitch;
  };
  const cellWidth = () => Math.min(cellSize, weekPitch() - space.hair);
  const chartWidth = () => (weekCount() - 1) * weekPitch() + cellWidth();
  const dayAxis = () => weekdayShortLabels(true, true).map((day, index) => index % 2 ? "" : day);
  const weekAxis = computed(() => Array.from({ length: weekCount() }, (_, index) => String(index)));
  const cells = computed(() => props.activity.days.flatMap((day, index) => day.inRange ? [{
    day,
    x: String(Math.floor(index / weekdays.length)),
    y: weekdays[index % weekdays.length]!,
    level: String(day.level),
  }] : []));

  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
    <View style={{ width: 28, height: chartHeight, marginTop: space.xl, flexShrink: 0, justifyContent: "space-between" }}>
      <Each of={dayAxis()} key="index">{label =>
        <View style={{ flex: 1, justifyContent: "center" }}><Text style={textStyle("micro")}>{label()}</Text></View>
      }</Each>
    </View>
    <Scroll smoothWheel horizontal onLayout={event => width.set(event.bounds.size.width)} style={{ flex: 1, minWidth: 0 }}>
      <View style={{ width: chartWidth() }}>
        <View style={{ height: space.xl, position: "relative" }}>
          <Each of={props.activity.monthHeaders} key={month => month.monthIndex}>{month =>
            <Text style={{ ...textStyle("micro"), position: "absolute", left: month().weekIndex * weekPitch(), top: 0, numberOfLines: 1 }}>
              {monthShortLabel(month().monthIndex)}
            </Text>
          }</Each>
        </View>
        <Plot data={cells()} accessibilityLabel={props.label} style={{ width: chartWidth(), height: chartHeight }}
          xScale={{ type: "band", domain: weekAxis(), paddingInner: 1 - cellWidth() / weekPitch(), paddingOuter: 0 }}
          yScale={{ type: "band", domain: [...weekdays], paddingInner: 1 - cellSize / rowPitch, paddingOuter: 0 }}
          colorScale={{ type: "ordinal", domain: ["0", "1", "2", "3", "4"], range: usageCalendarColors() }}
          onHoverChange={event => props.onHoverDay?.(event.index === null ? null : cells()[event.index]?.day ?? null)}>
          <Cell x="x" y="y" color="level" cornerRadii={radii.pill}
            hoverCellStyle={{ borderWidth: 1.5, borderColor: palette().text, borderRadius: radii.xs }} />
        </Plot>
      </View>
    </Scroll>
  </View>;
}
