import { useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../contexts/AuthContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { InfoHint } from "../InfoHint";
import { BarChart, type Bar } from "./BarChart";
import { RevenuePanel } from "./RevenuePanel";
import { UserManagementPanel } from "./UserManagementPanel";
import { InvitePanel } from "./InvitePanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { FoodNamesPanel } from "./FoodNamesPanel";
import { NoticePanel } from "./NoticePanel";
import { FunnelPanel } from "./FunnelPanel";
import { AdMoneyPanel } from "./AdMoneyPanel";
import { AiCostPanel } from "./AiCostPanel";
import { PageStepsPanel } from "./PageStepsPanel";
import { Tabs } from "./Tabs";
import { tabButtonId, tabPanelId, type TabDef } from "./tabIds";
import {
  captionStyle,
  cardStyle,
  chart,
  colors,
  sectionTitleStyle,
} from "./theme";
import {
  fetchAdminActivity,
  fetchAdminFunnel,
  fetchAdminAds,
  fetchAdminAiCost,
  fetchAdminSteps,
  fetchAdminOverview,
  fetchAdminRevenue,
  fetchAdminUsage,
  fetchAdminUsageByUser,
} from "../../api";

const MONTHS = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDay(iso: string): string {
  // "2026-07-12" -> "Jul 12"
  const parts = iso.split("-");
  if (parts.length < 3) return iso;
  return `${MONTHS[Number(parts[1])] ?? parts[1]} ${Number(parts[2])}`;
}

type TabId = "overview" | "revenue" | "generation" | "users" | "invites" | "feedback" | "names" | "notices";

const ADMIN_TABS: TabDef[] = [
  { id: "overview", label: "Overview" },
  { id: "revenue", label: "Revenue" },
  { id: "generation", label: "Generation" },
  { id: "users", label: "User Management" },
  { id: "invites", label: "Invites" },
  { id: "feedback", label: "Feedback" },
  { id: "names", label: "Food names" },
  { id: "notices", label: "Notices" },
];

const ID_BASE = "admin";

// The hint sits BESIDE the title/label, never inside it: inside the uppercase
// label the bubble would inherit textTransform, and inside the <h3> its button
// label would join the heading's accessible name.
const hintedTitleRow: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };

function StatCard({
  label,
  value,
  sub,
  hint,
}: {
  label: string;
  value: string;
  sub?: string;
  hint?: ReactNode;
}) {
  return (
    <div style={cardStyle}>
      {/* Height pinned to the label's own line box (12px at line-height 18px) so a
          taller hint icon (24px on touch) overflows into the padding instead of
          growing the row and pushing this card's value below its neighbours'. */}
      <div style={{ ...hintedTitleRow, height: 18, lineHeight: "18px" }}>
        <div style={{ fontSize: 12, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.4 }}>
          {label}
        </div>
        {hint}
      </div>
      <div style={{ fontSize: 26, fontWeight: 700, color: colors.text, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section style={{ marginTop: "1.75rem" }}>
      <div style={{ ...hintedTitleRow, marginBottom: "0.75rem" }}>
        <h3 style={{ ...sectionTitleStyle, margin: 0 }}>{title}</h3>
        {hint}
      </div>
      {children}
    </section>
  );
}

function QueryState({
  isLoading,
  error,
  children,
}: {
  isLoading: boolean;
  error: unknown;
  children: ReactNode;
}) {
  if (isLoading) return <div style={{ color: colors.textMuted, fontSize: 13 }}>Loading…</div>;
  if (error)
    return (
      <div style={{ color: colors.danger, fontSize: 13 }}>
        Failed to load. {error instanceof Error ? error.message : ""}
      </div>
    );
  return <>{children}</>;
}

/**
 * One tab's panel. All three panels always render (each with a stable id) so
 * every tab button's `aria-controls` resolves to a real element — a lone
 * id-swapping panel would leave the inactive tabs pointing at a non-existent id
 * (axe `aria-valid-attr-value`). Inactive panels are `hidden` and get no
 * children, so content stays lazy and only the active subtree mounts.
 */
function TabPanel({ id, active, children }: { id: string; active: boolean; children: ReactNode }) {
  return (
    <div
      role="tabpanel"
      id={tabPanelId(ID_BASE, id)}
      aria-labelledby={tabButtonId(ID_BASE, id)}
      hidden={!active}
    >
      {active && children}
    </div>
  );
}

export function AdminDashboard({ onExit }: { onExit: () => void }) {
  const { isAdmin } = useAuth();
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<TabId>("overview");

  const overview = useQuery({
    queryKey: ["admin", "overview"],
    queryFn: fetchAdminOverview,
    enabled: isAdmin,
  });
  const usage = useQuery({
    queryKey: ["admin", "usage", "day"],
    queryFn: () => fetchAdminUsage(undefined, undefined, "day"),
    enabled: isAdmin,
  });
  const byUser = useQuery({
    queryKey: ["admin", "byUser", 20],
    queryFn: () => fetchAdminUsageByUser(20),
    enabled: isAdmin,
  });
  const activity = useQuery({
    queryKey: ["admin", "activity", "day"],
    queryFn: () => fetchAdminActivity(undefined, undefined, "day"),
    enabled: isAdmin,
  });
  const revenue = useQuery({
    queryKey: ["admin", "revenue"],
    queryFn: fetchAdminRevenue,
    enabled: isAdmin,
  });
  const funnel = useQuery({
    queryKey: ["admin", "funnel"],
    queryFn: fetchAdminFunnel,
    enabled: isAdmin,
  });
  const steps = useQuery({
    queryKey: ["admin", "steps"],
    queryFn: fetchAdminSteps,
    enabled: isAdmin,
  });
  const ads = useQuery({
    queryKey: ["admin", "ads"],
    queryFn: fetchAdminAds,
    enabled: isAdmin,
  });

  const aiCost = useQuery({
    queryKey: ["admin", "aiCost"],
    queryFn: fetchAdminAiCost,
    enabled: isAdmin,
  });

  const backButton = (
    <button
      onClick={onExit}
      style={{
        padding: "0.4rem 0.9rem",
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: 6,
        background: colors.card,
        color: colors.text,
        cursor: "pointer",
        fontSize: 14,
      }}
    >
      ← Back
    </button>
  );

  if (!isAdmin) {
    return (
      <div style={{ maxWidth: 600, margin: "3rem auto", padding: "0 1rem", textAlign: "center" }}>
        <p style={{ color: colors.textMuted }}>You don't have access to the admin dashboard.</p>
        {backButton}
      </div>
    );
  }

  const usageSeries: Bar[] =
    usage.data?.series.map((b) => ({ label: fmtDay(b.period), value: b.total_tokens })) ?? [];
  const activitySeries: Bar[] =
    activity.data?.series.map((b) => ({ label: fmtDay(b.period), value: b.generations })) ?? [];
  const surfaceBars: Bar[] =
    usage.data?.by_surface.map((s) => ({ label: s.surface, value: s.total_tokens })) ?? [];
  const providerBars: Bar[] =
    usage.data?.by_provider.map((p) => ({ label: p.provider, value: p.total_tokens })) ?? [];
  const genSurfaceBars: Bar[] =
    overview.data?.generations_by_surface.map((s) => ({ label: s.surface, value: s.count })) ??
    [];
  const activitySurfaceBars: Bar[] =
    activity.data?.by_surface.map((s) => ({ label: s.surface, value: s.count })) ?? [];

  return (
    // Self-contained light surface + explicit dark base text color, so the
    // dashboard reads correctly regardless of the OS/browser color scheme.
    // index.css is the Vite default (dark-by-default); the rest of the app leans
    // on the adaptive default text color, which these hardcoded colors don't —
    // pinning the surface here keeps every element legible in light AND dark mode.
    <div style={{ background: colors.surface, color: colors.baseText, minHeight: "100vh" }}>
      <div
        style={{
          maxWidth: 1100,
          margin: "0 auto",
          padding: isMobile ? "1rem 0.75rem 3rem" : "1.5rem 1rem 3rem",
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "1rem",
            borderBottom: `2px solid ${colors.rule}`,
            paddingBottom: "0.6rem",
            marginBottom: "1.25rem",
          }}
        >
          <h1 style={{ margin: 0, fontSize: isMobile ? 20 : 26 }}>🛠️ Admin Dashboard</h1>
          {backButton}
        </div>

        <Tabs
          tabs={ADMIN_TABS}
          active={tab}
          onChange={(id) => setTab(id as TabId)}
          ariaLabel="Admin sections"
          idBase={ID_BASE}
        />

        <TabPanel id="overview" active={tab === "overview"}>
          <>
              <QueryState isLoading={overview.isLoading} error={overview.error}>
                {overview.data && (
                  <>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: isMobile ? "1fr 1fr" : "repeat(4, 1fr)",
                        gap: "0.75rem",
                      }}
                    >
                      <StatCard
                        label="Users"
                        value={overview.data.total_users.toLocaleString()}
                        sub={`${overview.data.active_users_30d} active (30d)`}
                      />
                      <StatCard
                        label="Admins"
                        value={overview.data.admin_users.toLocaleString()}
                      />
                      <StatCard label="LLM calls" value={overview.data.llm_calls.toLocaleString()} />
                      {/* One hint for both usage cards, on the rightmost one so the
                          bubble (anchored at the icon, opening leftward) stays on screen. */}
                      <StatCard
                        label="Total tokens"
                        value={overview.data.total_tokens.toLocaleString()}
                        sub={`${overview.data.prompt_tokens.toLocaleString()} in · ${overview.data.completion_tokens.toLocaleString()} out`}
                        hint={
                          <InfoHint
                            label="About the LLM call and token counts"
                            text="A lower bound on AI spend. Feedback triage isn't counted, failed requests record nothing, and deleted accounts take their usage with them."
                          />
                        }
                      />
                    </div>
                    <div style={{ marginTop: "1.25rem" }}>
                      <div style={captionStyle}>Generations by feature (all-time)</div>
                      <BarChart data={genSurfaceBars} color={chart.generations} height={120} maxLabels={6} />
                    </div>
                  </>
                )}
              </QueryState>

              <Section
                title="AI costs"
                hint={
                  <InfoHint
                    label="About AI costs"
                    text="In crowns, months in UTC. The app is worked out from its own calls at list prices, so it is a little under the bill. Billed is what the provider's page says for all our keys, typed in by hand on the day under it. Our tests are the difference; a question mark means that nobody has typed the bill in yet."
                  />
                }
              >
                <QueryState isLoading={aiCost.isLoading} error={aiCost.error}>
                  {aiCost.data && <AiCostPanel rows={aiCost.data.rows} />}
                </QueryState>
              </Section>

              <Section
                title="Before sign-up, last 30 days"
                hint={
                  <InfoHint
                    label="About the steps before sign-up"
                    text="Openings, not people: a reload counts again, and so do our own visits and robots that run scripts. Days are Prague days. Registration sent counts every new account from a sign-up form, the app's own included, so it can be above Registration opened. Link tags are utm_source / utm_campaign / utm_content; one that is not a plain word or id, or comes after 50 different links in a day, shows as other."
                  />
                }
              >
                <QueryState isLoading={steps.isLoading} error={steps.error}>
                  {steps.data && <PageStepsPanel stats={steps.data} />}
                </QueryState>
              </Section>

              <Section
                title="Activation funnel"
                hint={
                  <InfoHint
                    label="About the activation funnel"
                    text="All-time, counting only users who face the paywall. Admin and comped accounts (invited testers by default) are left out."
                  />
                }
              >
                <QueryState isLoading={funnel.isLoading} error={funnel.error}>
                  {funnel.data && <FunnelPanel stats={funnel.data} />}
                </QueryState>
              </Section>

              <Section
                title="Money per ad"
                hint={
                  <InfoHint
                    label="About money per ad"
                    text="One row per ad tag (utm_content). Requests, signups and trials count everyone the ad brought. Paid, refunded, AI cost and net cover only signups older than 60 days (Judged) and the payments they made in their first 60 days, less any refund of those payments, so a new ad is never read as a loss. Euro payments only. AI cost is what we record, a slight undercount, since a failed call records nothing. Same users as the funnel. Divide by the ad's spend in Meta for money per euro."
                  />
                }
              >
                <QueryState isLoading={ads.isLoading} error={ads.error}>
                  {ads.data && <AdMoneyPanel stats={ads.data} />}
                </QueryState>
              </Section>
          </>
        </TabPanel>

        <TabPanel id="revenue" active={tab === "revenue"}>
          <Section title="Revenue & VAT">
              <QueryState isLoading={revenue.isLoading} error={revenue.error}>
                {revenue.data && <RevenuePanel stats={revenue.data} />}
              </QueryState>
            </Section>
        </TabPanel>

        <TabPanel id="generation" active={tab === "generation"}>
          <>
              <Section title="Token usage — last 30 days">
                <QueryState isLoading={usage.isLoading} error={usage.error}>
                  <BarChart data={usageSeries} color={chart.usage} />
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr",
                      gap: "1.25rem",
                      marginTop: "1.25rem",
                    }}
                  >
                    <div>
                      <div style={captionStyle}>By feature</div>
                      <BarChart data={surfaceBars} color={chart.usageBySurface} height={120} maxLabels={6} />
                    </div>
                    <div>
                      <div style={captionStyle}>By provider</div>
                      <BarChart data={providerBars} color={chart.usageByProvider} height={120} maxLabels={6} />
                    </div>
                  </div>
                </QueryState>
              </Section>

              <Section title="Generation activity — last 30 days">
                <QueryState isLoading={activity.isLoading} error={activity.error}>
                  <BarChart data={activitySeries} color={chart.activity} />
                  <div style={{ marginTop: "1.25rem" }}>
                    <div style={captionStyle}>By feature</div>
                    <BarChart data={activitySurfaceBars} color={chart.activityBySurface} height={120} maxLabels={6} />
                  </div>
                </QueryState>
              </Section>

              <Section title="Top users by tokens">
                <QueryState isLoading={byUser.isLoading} error={byUser.error}>
                  {byUser.data && (
                    <>
                      <div style={{ fontSize: 13, color: colors.textMuted, marginBottom: 8 }}>
                        {byUser.data.users_with_usage} users ·{" "}
                        {Math.round(byUser.data.avg_tokens_per_user).toLocaleString()} avg tokens/user
                      </div>
                      <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                          <thead>
                            <tr style={{ textAlign: "left", color: colors.textMuted, borderBottom: `1px solid ${colors.border}` }}>
                              <th style={{ padding: "6px 8px" }}>User</th>
                              <th style={{ padding: "6px 8px", textAlign: "right" }}>Calls</th>
                              <th style={{ padding: "6px 8px", textAlign: "right" }}>Total tokens</th>
                              <th style={{ padding: "6px 8px", textAlign: "right" }}>Avg/call</th>
                            </tr>
                          </thead>
                          <tbody>
                            {byUser.data.top_users.map((u) => (
                              <tr key={u.user_id} style={{ borderBottom: `1px solid ${colors.borderSubtle}` }}>
                                <td style={{ padding: "6px 8px" }}>{u.email}</td>
                                <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                  {u.calls.toLocaleString()}
                                </td>
                                <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                  {u.total_tokens.toLocaleString()}
                                </td>
                                <td style={{ padding: "6px 8px", textAlign: "right" }}>
                                  {Math.round(u.avg_tokens_per_call).toLocaleString()}
                                </td>
                              </tr>
                            ))}
                            {byUser.data.top_users.length === 0 && (
                              <tr>
                                <td colSpan={4} style={{ padding: "12px 8px", color: colors.textMuted }}>
                                  No usage recorded yet.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </QueryState>
              </Section>
            </>
        </TabPanel>

        <TabPanel id="users" active={tab === "users"}>
          <UserManagementPanel />
        </TabPanel>

        <TabPanel id="invites" active={tab === "invites"}>
          <InvitePanel />
        </TabPanel>

        <TabPanel id="feedback" active={tab === "feedback"}>
          <FeedbackPanel />
        </TabPanel>

        <TabPanel id="names" active={tab === "names"}>
          <FoodNamesPanel />
        </TabPanel>

        <TabPanel id="notices" active={tab === "notices"}>
          <NoticePanel />
        </TabPanel>
      </div>
    </div>
  );
}
