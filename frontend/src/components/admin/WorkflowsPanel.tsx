import { useEffect, useRef, useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchAdminWorkflows } from "../../api";
import type { Workflow, WorkflowBy, WorkflowEval, WorkflowLive, WorkflowState, WorkflowStep } from "../../types";
import { count, czk, fullDay, percent } from "./numbers";
import { Choice, QueryState, Section, StatCard, StatRow } from "./parts";
import { by as BY_COLOUR, cardStyle, colors } from "./theme";

const REPO = "https://github.com/fatheus97/mealbot";
const PERIODS = [
  ["7", "7 days", "Last 7 days"], ["30", "30 days", "Last 30 days"], ["90", "90 days", "Last 90 days"],
  ["3650", "Since the start", "Since the start"],
] as const;
type Period = (typeof PERIODS)[number][0];

/** Who does a step, in the order the legend has them. */
const WHO: readonly (readonly [WorkflowBy, string])[] = [
  ["person", "A person"], ["rule", "Our rule"], ["ai", "AI"], ["job", "Runs by itself"], ["outside", "Another service"],
];
const WHO_NAME = Object.fromEntries(WHO) as Record<WorkflowBy, string>;
const STATE_NAME: Record<WorkflowState, string> = { live: "Live", ready: "Built, not in use yet", planned: "Not built" };
/** So many results of a step are in sight, the older ones one tap away. */
const IN_SIGHT = 2;

const stepsOf = (flow: Workflow) => flow.stages.flat();
const liveOf = (steps: WorkflowStep[]) => steps.filter((s) => s.state === "live").length;

const small: CSSProperties = { fontSize: 12, color: colors.textMuted };
const list: CSSProperties = { listStyle: "none", margin: 0, padding: 0 };

/** Filled when it runs, only an outline when it does not. */
function Mark({ step }: { step: Pick<WorkflowStep, "by" | "state"> }) {
  const colour = BY_COLOUR[step.by];
  return (
    <span
      aria-hidden="true"
      style={{
        width: 10, height: 10, flex: "none", borderRadius: 2, boxSizing: "border-box",
        border: `2px solid ${colour}`, background: step.state === "live" ? colour : colors.card,
      }}
    />
  );
}

function Legend({ steps }: { steps: WorkflowStep[] }) {
  return (
    <ul aria-label="Who does a step" style={{ ...list, display: "flex", flexWrap: "wrap", gap: "0.4rem 1.1rem", margin: "1rem 0 0", fontSize: 13, color: colors.textBody }}>
      {WHO.map(([who, name]) => (
        <li key={who} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Mark step={{ by: who, state: "live" }} />
          {name}: {count(steps.filter((s) => s.by === who).length)}
        </li>
      ))}
      <li style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Mark step={{ by: "rule", state: "planned" }} />
        An empty square is not live yet
      </li>
    </ul>
  );
}

function FlowCard({ flow, open }: { flow: Workflow; open: () => void }) {
  const steps = stepsOf(flow);
  const results = steps.reduce((sum, s) => sum + s.measured.length, 0);
  return (
    <button
      type="button"
      data-flow={flow.id}
      onClick={open}
      style={{ ...cardStyle, display: "flex", flexDirection: "column", alignItems: "flex-start", width: "100%", height: "100%", textAlign: "left", cursor: "pointer", font: "inherit", color: colors.textBody }}
    >
      <span style={{ display: "block", fontWeight: 600, fontSize: 15, color: colors.text }}>{flow.name}</span>
      <span style={{ display: "block", fontSize: 13, margin: "4px 0 10px" }}>{flow.why}</span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 8 }}>
        {steps.map((step) => <Mark key={step.id} step={step} />)}
      </span>
      <span style={small}>
        {liveOf(steps)} of {steps.length} steps live{results > 0 && ` · measured ${results} ${results === 1 ? "time" : "times"}`}
      </span>
    </button>
  );
}

function LiveNumber({ live }: { live: WorkflowLive }) {
  const share = live.of ? Math.min(1, live.value / live.of) : null;
  return (
    <li style={{ marginTop: 6 }}>
      <span style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
        <span>{live.label}{live.ever && <span style={small}> (as of today)</span>}</span>
        <span style={{ fontWeight: 600, color: colors.text, whiteSpace: "nowrap" }}>
          {live.of === 0 ? "none yet" : live.unit === "czk" ? czk(live.value) : live.unit === "seconds" ? `${live.value.toFixed(1)} s` : count(live.value)}
          {!!live.of && ` of ${count(live.of)}`}
          {share !== null && <span style={{ ...small, fontWeight: 400 }}> · {percent(live.value, live.of!)}</span>}
        </span>
      </span>
      {share !== null && (
        <span aria-hidden="true" style={{ display: "block", height: 4, marginTop: 3, borderRadius: 2, background: colors.border }}>
          <span style={{ display: "block", height: 4, borderRadius: 2, width: `${share * 100}%`, background: colors.accent }} />
        </span>
      )}
    </li>
  );
}

function Result({ result }: { result: WorkflowEval }) {
  return (
    <li style={{ marginTop: 8, fontSize: 13 }}>
      <span style={{ display: "block" }}>{result.what}</span>
      <span style={{ display: "block", fontWeight: 600, color: colors.text }}>
        {result.before !== null && <><span style={{ fontWeight: 400 }}>{result.before}</span> → </>}{result.after}
      </span>
      <span style={{ ...small, display: "block" }}>
        {result.how} · {fullDay(result.day)}
        {result.pr !== null && <> · <a href={`${REPO}/pull/${result.pr}`} target="_blank" rel="noreferrer" style={{ color: colors.accent }}>#{result.pr}</a></>}
      </span>
    </li>
  );
}

const part: CSSProperties = { ...small, fontWeight: 600, marginTop: 10, paddingTop: 8, borderTop: `1px solid ${colors.border}` };

function StepCard({ step, period }: { step: WorkflowStep; period: string }) {
  const older = step.measured.slice(IN_SIGHT);
  return (
    <div style={{
      ...cardStyle, height: "100%", boxSizing: "border-box", color: colors.textBody,
      borderStyle: step.state === "live" ? "solid" : "dashed", borderTop: `4px ${step.state === "live" ? "solid" : "dashed"} ${BY_COLOUR[step.by]}`,
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, ...small }}>
        <Mark step={step} />
        {WHO_NAME[step.by]}{step.state !== "live" && ` · ${STATE_NAME[step.state]}`}
      </div>
      <h4 style={{ margin: "4px 0 2px", fontSize: 14, color: colors.text }}>{step.name}</h4>
      {step.what && <p style={{ margin: 0, fontSize: 13 }}>{step.what}</p>}
      {step.back && <p style={{ margin: "6px 0 0", fontSize: 13 }}><span aria-hidden="true">↩ </span>{step.back}.</p>}
      {step.live.length > 0 && (
        <>
          <div style={part}>{period}</div>
          <ul style={list}>{step.live.map((live) => <LiveNumber key={live.label} live={live} />)}</ul>
        </>
      )}
      {step.measured.length > 0 && (
        <>
          <div style={part}>Measured</div>
          <ul style={list}>{step.measured.slice(0, IN_SIGHT).map((r) => <Result key={r.what + r.day} result={r} />)}</ul>
          {older.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary style={{ fontSize: 13, color: colors.accent, cursor: "pointer" }}>{older.length} more</summary>
              <ul style={list}>{older.map((r) => <Result key={r.what + r.day} result={r} />)}</ul>
            </details>
          )}
        </>
      )}
      {step.path && (
        <a href={`${REPO}/blob/main/${step.path}`} target="_blank" rel="noreferrer" style={{ ...small, display: "block", marginTop: 10, overflowWrap: "anywhere" }}>
          {step.path.split("/").pop()}{step.function && ` · ${step.function}`}
        </a>
      )}
    </div>
  );
}

function Arrow() {
  return (
    <svg aria-hidden="true" width="16" height="26" viewBox="0 0 16 26" style={{ display: "block", margin: "2px auto" }}>
      <path d="M8 0v23M2 17l6 7 6-7" fill="none" stroke={colors.textMuted} strokeWidth="2" />
    </svg>
  );
}

/** The steps from the top down. Those next to each other happen at once, or instead of each other. */
function Diagram({ flow, period, back }: { flow: Workflow; period: string; back: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  // The card that was tapped is gone, and the diagram starts here.
  useEffect(() => {
    title.current?.focus();
    title.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <section aria-labelledby="workflow-title" style={{ marginTop: "1.25rem" }}>
      <button type="button" onClick={back} style={{ border: "none", background: "none", padding: "0.4rem 0", fontSize: 14, color: colors.accent, cursor: "pointer" }}>
        ← All workflows
      </button>
      <h3 id="workflow-title" ref={title} tabIndex={-1} style={{ margin: "0.25rem 0", fontSize: 20, color: colors.text, outline: "none" }}>{flow.name}</h3>
      <p style={{ margin: "0 0 1rem", fontSize: 14, color: colors.textBody }}>{flow.why}</p>
      <ol style={list}>
        {flow.stages.map((stage, n) => (
          <li key={stage[0].id}>
            {n > 0 && <Arrow />}
            <ul style={{ ...list, display: "grid", gap: "0.75rem", gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, 240px), ${stage.length === 1 ? "560px" : "1fr"}))`, justifyContent: "center" }}>
              {stage.map((step) => <li key={step.id}><StepCard step={step} period={period} /></li>)}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** What the app does not do yet, or not for anybody. */
function NotLive({ flows, open }: { flows: Workflow[]; open: (id: string) => void }) {
  const waiting = flows.flatMap((flow) => stepsOf(flow).filter((s) => s.state !== "live").map((step) => ({ flow, step })));
  return (
    <Section title="Not live yet">
      <ul style={{ ...list, ...cardStyle, fontSize: 13, color: colors.textBody }}>
        {waiting.map(({ flow, step }) => (
          <li key={step.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 8px", padding: "4px 0" }}>
            <Mark step={step} />
            <button type="button" onClick={() => open(flow.id)} style={{ border: "none", background: "none", padding: 0, font: "inherit", color: colors.accent, cursor: "pointer", textAlign: "left" }}>
              {step.name}
            </button>
            <span style={small}>{STATE_NAME[step.state]} · {flow.name}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Every workflow of the app, step by step: who does it, whether it runs, what it
 *  did lately and what was measured about it (backend core/workflows.py). */
export function WorkflowsPanel() {
  const [period, setPeriod] = useState<Period>("30");
  const [chosen, setChosen] = useState<string | null>(null);
  const map = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<string | null>(null);
  const { data, isLoading, error, isPlaceholderData } = useQuery({
    queryKey: ["admin", "workflows", period],
    queryFn: () => fetchAdminWorkflows(Number(period)),
    placeholderData: keepPreviousData,
  });
  const flows = data?.flows ?? [];
  const flow = flows.find((f) => f.id === chosen);
  const steps = flows.flatMap(stepsOf);
  const groups = [...new Set(flows.map((f) => f.group))];
  const results = steps.reduce((sum, s) => sum + s.measured.length, 0);

  // Back on the map, the reader is where they left it.
  useEffect(() => {
    if (chosen !== null || cameFrom.current === null) return;
    map.current?.querySelector<HTMLElement>(`[data-flow="${cameFrom.current}"]`)?.focus();
    cameFrom.current = null;
  }, [chosen]);
  const back = () => {
    cameFrom.current = chosen;
    setChosen(null);
  };

  return (
    <>
      <Choice label="Numbers of the last" options={PERIODS.map(([days, name]) => [days, name] as const)} value={period} onChange={setPeriod} />
      <p style={{ ...small, margin: "0.5rem 0 0" }}>Everybody counts, us too. Only new accounts and “Pay now” leave out us and the people we let in for free.</p>
      <QueryState isLoading={isLoading} error={error}>
      <div style={{ opacity: isPlaceholderData ? 0.5 : 1 }}>
      {flow ? <Diagram key={flow.id} flow={flow} period={PERIODS.find(([days]) => days === period)![2]} back={back} /> : (
        <div ref={map} style={{ marginTop: "1.25rem" }}>
          <StatRow>
            <StatCard label="Steps live" value={count(liveOf(steps))} sub={`of ${count(steps.length)} in ${flows.length} workflows`} />
            <StatCard label="Done by AI" value={count(steps.filter((s) => s.by === "ai").length)} sub={`${count(steps.filter((s) => s.by === "rule").length)} by our own rules`} />
            <StatCard label="Measurements" value={count(results)} sub={`of ${count(steps.filter((s) => s.measured.length > 0).length)} steps`} />
          </StatRow>
          <Legend steps={steps} />
          {groups.map((group) => (
            <Section key={group} title={group}>
              <div style={{ display: "grid", gap: "0.75rem", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))" }}>
                {flows.filter((f) => f.group === group).map((f) => <FlowCard key={f.id} flow={f} open={() => setChosen(f.id)} />)}
              </div>
            </Section>
          ))}
          <NotLive flows={flows} open={setChosen} />
        </div>
      )}
      </div>
      </QueryState>
    </>
  );
}
