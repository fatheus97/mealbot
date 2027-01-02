import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../contexts/AuthContext";
import { useIsMobile } from "../../hooks/useIsMobile";
import { InfoHint } from "../InfoHint";
import { RevenuePanel } from "./RevenuePanel";
import { UserManagementPanel } from "./UserManagementPanel";
import { InvitePanel } from "./InvitePanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { FoodNamesPanel } from "./FoodNamesPanel";
import { NoticePanel } from "./NoticePanel";
import { FunnelPanel } from "./FunnelPanel";
import { AdMoneyPanel } from "./AdMoneyPanel";
import { CostsPanel } from "./CostsPanel";
import { UsagePanel } from "./UsagePanel";
import { WorkflowsPanel } from "./WorkflowsPanel";
import { FeatureUsePanel } from "./FeatureUsePanel";
import { PageStepsPanel } from "./PageStepsPanel";
import { QueryState, Section, StatCard } from "./parts";
import { ShareBars } from "./ShareBars";
import { Tabs } from "./Tabs";
import { FEATURES } from "./usageNames";
import { tabButtonId, tabPanelId, type TabDef } from "./tabIds";
import { captionStyle, colors } from "./theme";
import {
  fetchAdminFunnel,
  fetchAdminAds,
  fetchAdminFeatures,
  fetchAdminSteps,
  fetchAdminOverview,
  fetchAdminRevenue,
} from "../../api";

type TabId = "overview" | "revenue" | "costs" | "usage" | "workflows" | "users" | "invites" | "feedback" | "names" | "notices";

const ADMIN_TABS: TabDef[] = [
  { id: "overview", label: "Overview" },
  { id: "revenue", label: "Revenue" },
  { id: "costs", label: "Costs" },
  { id: "usage", label: "Usage" },
  { id: "workflows", label: "How it works" },
  { id: "users", label: "User Management" },
  { id: "invites", label: "Invites" },
  { id: "feedback", label: "Feedback" },
  { id: "names", label: "Food names" },
  { id: "notices", label: "Notices" },
];

const ID_BASE = "admin";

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
  const features = useQuery({
    queryKey: ["admin", "features"],
    queryFn: fetchAdminFeatures,
    enabled: isAdmin,
  });
  const ads = useQuery({
    queryKey: ["admin", "ads"],
    queryFn: fetchAdminAds,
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
                        sub={`${overview.data.prompt_tokens.toLocaleString()} in · ${(overview.data.total_tokens - overview.data.prompt_tokens).toLocaleString()} out`}
                        hint={
                          <InfoHint
                            label="About the LLM call and token counts"
                            text="A lower bound on AI spend. Feedback triage and requests cut off halfway aren't counted, and a deleted account takes its usage along. Out includes the model's thinking."
                          />
                        }
                      />
                    </div>
                    <div style={{ marginTop: "1.25rem" }}>
                      <div style={captionStyle}>What people had made, since the start</div>
                      <ShareBars
                        rows={overview.data.generations_by_surface.map((s) => ({
                          label: FEATURES[s.surface] ?? s.surface,
                          value: s.count,
                        }))}
                      />
                    </div>
                  </>
                )}
              </QueryState>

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
                title="Buttons people use, last 30 days"
                hint={
                  <InfoHint
                    label="About the buttons"
                    text="Taps, not people: one person can tap ten times. Days are UTC days. Ours are the admin and the accounts we let in for free, invited testers among them. Some buttons show only now and then, like the one that finishes a plan, so few taps need not mean that nobody wants it."
                  />
                }
              >
                <QueryState isLoading={features.isLoading} error={features.error}>
                  {features.data && <FeatureUsePanel stats={features.data} />}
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

        <TabPanel id="costs" active={tab === "costs"}>
          <CostsPanel />
        </TabPanel>

        <TabPanel id="usage" active={tab === "usage"}>
          <UsagePanel />
        </TabPanel>

        <TabPanel id="workflows" active={tab === "workflows"}>
          <WorkflowsPanel />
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
